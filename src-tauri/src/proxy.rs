use crate::model::ProxyConfig;
use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    response::Response,
    routing::any,
    Router,
};
use regex::Regex;
use reqwest::Client;
use std::{
    collections::BTreeMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use url::Url;

const MAX_REQUEST_BODY_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone)]
struct ProxyState {
    config: ProxyConfig,
    client: Client,
    app: tauri::AppHandle,
    profile_name: String,
}

fn log(state: &ProxyState, level: &str, message: String) {
    crate::emit_log(&state.app, level, message);
}

pub struct RunningProxy {
    shutdown: CancellationToken,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl RunningProxy {
    pub async fn stop(self) {
        self.shutdown.cancel();
        let mut task = self.task;
        if tokio::time::timeout(Duration::from_secs(1), &mut task)
            .await
            .is_err()
        {
            task.abort();
            let _ = task.await;
        }
    }
}

fn matches_path(pattern: &str, path: &str) -> bool {
    if let Some(prefix) = pattern.strip_suffix('*') {
        path.starts_with(prefix)
    } else {
        path == pattern
    }
}

fn rewritten_path(config: &ProxyConfig, original: &str) -> Result<String, String> {
    let mut rewritten = original.to_string();
    for (pattern, replacement) in &config.path_rewrite {
        let regex = Regex::new(pattern).map_err(|_| format!("路径重写正则无效: {pattern}"))?;
        rewritten = regex
            .replace_all(&rewritten, replacement.as_str())
            .to_string();
    }
    Ok(rewritten)
}

fn target_url(config: &ProxyConfig, path_and_query: &str) -> Result<Url, String> {
    let path = rewritten_path(config, path_and_query)?;
    Url::parse(&format!("{}{}", config.target.trim_end_matches('/'), path))
        .map_err(|_| "目标服务不是有效的 URL".into())
}

fn insert_header(headers: &mut BTreeMap<String, String>, name: &str, value: &str) {
    if let Some(existing) = headers
        .keys()
        .find(|header| header.eq_ignore_ascii_case(name))
        .cloned()
    {
        headers.remove(&existing);
    }
    headers.insert(name.into(), value.into());
}

fn response_headers(
    origin: Option<&str>,
    custom: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut headers = BTreeMap::new();
    insert_header(
        &mut headers,
        "Access-Control-Allow-Headers",
        "Origin, X-Requested-With, Content-Type, Accept, X-CSRF-Token",
    );
    insert_header(
        &mut headers,
        "Access-Control-Allow-Methods",
        "PUT,POST,GET,DELETE,OPTIONS,PATCH",
    );
    if let Some(origin) = origin {
        insert_header(&mut headers, "Access-Control-Allow-Origin", origin);
        insert_header(&mut headers, "Access-Control-Allow-Credentials", "true");
    }
    for (name, value) in custom {
        insert_header(&mut headers, name, value);
    }
    headers
}

fn append_vary_origin(value: Option<&str>) -> String {
    let mut entries = value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if !entries
        .iter()
        .any(|entry| entry.eq_ignore_ascii_case("origin"))
    {
        entries.push("Origin".into());
    }
    entries.join(", ")
}

pub fn validate_config(config: &ProxyConfig) -> Result<(), String> {
    if config.response_headers.keys().any(|name| {
        matches!(
            name.to_ascii_lowercase().as_str(),
            "access-control-allow-origin" | "access-control-allow-credentials"
        )
    }) {
        return Err("自定义响应头不能覆盖代理管理的 CORS 来源或凭据策略".into());
    }
    Ok(())
}

fn should_forward_response_header(name: &str, proxy_headers: &BTreeMap<String, String>) -> bool {
    if matches!(
        name.to_ascii_lowercase().as_str(),
        "connection" | "transfer-encoding" | "content-length"
    ) {
        return false;
    }

    // The proxy owns its CORS policy. Forwarding the upstream value and then
    // appending ours produces an invalid multi-value Access-Control-Allow-Origin.
    !proxy_headers
        .keys()
        .any(|header| header.eq_ignore_ascii_case(name))
}

async fn forward(State(state): State<Arc<ProxyState>>, request: Request) -> Response {
    let started = Instant::now();
    let (parts, body) = request.into_parts();
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/");
    log(
        &state,
        "info",
        format!(
            "[{}] {} {}",
            state.profile_name, parts.method, path_and_query
        ),
    );
    if !state
        .config
        .paths
        .iter()
        .any(|path| matches_path(path, parts.uri.path()))
    {
        return Response::builder()
            .status(404)
            .body(Body::from("Not Found"))
            .unwrap();
    }
    let origin = parts
        .headers
        .get("origin")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = match to_bytes(body, MAX_REQUEST_BODY_BYTES).await {
        Ok(body) => body,
        Err(error) => {
            log(
                &state,
                "error",
                format!(
                    "[{}] {} {} → 代理失败: {error}",
                    state.profile_name, parts.method, path_and_query
                ),
            );
            return Response::builder()
                .status(413)
                .body(Body::from("Request body too large"))
                .unwrap();
        }
    };
    let target = match target_url(&state.config, path_and_query) {
        Ok(target) => target,
        Err(message) => {
            return Response::builder()
                .status(502)
                .body(Body::from(message))
                .unwrap()
        }
    };
    let mut outbound = state
        .client
        .request(parts.method.clone(), target)
        .body(body);
    for (name, value) in &parts.headers {
        if name.as_str().eq_ignore_ascii_case("host") {
            continue;
        }
        outbound = outbound.header(name, value);
    }
    for (name, value) in &state.config.request_headers {
        outbound = outbound.header(name, value);
    }
    let upstream = match outbound.send().await {
        Ok(response) => response,
        Err(_) => {
            return Response::builder()
                .status(502)
                .header("content-type", "application/json; charset=utf-8")
                .body(Body::from(r#"{"error":"代理目标暂时不可用"}"#))
                .unwrap()
        }
    };
    let status = upstream.status();
    let mut builder = Response::builder().status(status);
    let mut proxy_headers = response_headers(origin.as_deref(), &state.config.response_headers);
    if origin.is_some() {
        let upstream_vary = upstream
            .headers()
            .get("vary")
            .and_then(|value| value.to_str().ok());
        insert_header(
            &mut proxy_headers,
            "Vary",
            &append_vary_origin(upstream_vary),
        );
    }
    for (name, value) in upstream.headers() {
        if should_forward_response_header(name.as_str(), &proxy_headers) {
            builder = builder.header(name, value);
        }
    }
    for (name, value) in proxy_headers {
        builder = builder.header(name, value);
    }
    let response_body = upstream.bytes().await.unwrap_or_default();
    log(
        &state,
        if status.is_client_error() || status.is_server_error() {
            "error"
        } else {
            "info"
        },
        format!(
            "[{}] {} {} → {} ({}ms)",
            state.profile_name,
            parts.method,
            path_and_query,
            status,
            started.elapsed().as_millis()
        ),
    );
    builder.body(Body::from(response_body)).unwrap()
}

pub async fn start(
    config: ProxyConfig,
    app: tauri::AppHandle,
    profile_name: String,
) -> Result<RunningProxy, String> {
    if config.host != "127.0.0.1" && config.host != "localhost" {
        return Err("为保证安全，服务仅允许监听本机地址".into());
    }
    validate_config(&config)?;
    let mut client = Client::builder();
    if !config.upstream_proxy.trim().is_empty() {
        client = client.proxy(
            reqwest::Proxy::all(&config.upstream_proxy).map_err(|_| "上游代理不是有效的 URL")?,
        );
    }
    let listener = TcpListener::bind((config.host.as_str(), config.port))
        .await
        .map_err(|error| error.to_string())?;
    let shutdown = CancellationToken::new();
    let app = Router::new()
        .fallback(any(forward))
        .with_state(Arc::new(ProxyState {
            config,
            client: client.build().map_err(|error| error.to_string())?,
            app,
            profile_name,
        }));
    let signal = shutdown.clone();
    let task = tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(signal.cancelled_owned())
            .await;
    });
    Ok(RunningProxy { shutdown, task })
}

#[cfg(test)]
mod tests {
    use super::{
        append_vary_origin, matches_path, response_headers, rewritten_path,
        should_forward_response_header, validate_config,
    };
    use crate::model::ProxyConfig;
    use std::collections::BTreeMap;

    #[test]
    fn matches_exact_and_wildcard_paths() {
        assert!(matches_path("/health", "/health"));
        assert!(!matches_path("/health", "/health/extra"));
        assert!(matches_path("/api/*", "/api/users"));
        assert!(!matches_path("/api/*", "/v1/users"));
    }

    #[test]
    fn rewrites_paths_in_rule_order() {
        let mut config = ProxyConfig::default();
        config.path_rewrite.insert("^/endpoint".into(), "".into());
        assert_eq!(
            rewritten_path(&config, "/endpoint/v7/user?scope=all").unwrap(),
            "/v7/user?scope=all"
        );
    }

    #[test]
    fn proxy_cors_headers_override_upstream_headers() {
        let headers = BTreeMap::from([(
            "Access-Control-Allow-Origin".into(),
            "http://localhost:3001".into(),
        )]);
        assert!(!should_forward_response_header(
            "access-control-allow-origin",
            &headers
        ));
        assert!(should_forward_response_header("content-type", &headers));
    }

    #[test]
    fn custom_preflight_cors_headers_are_configurable() {
        let custom = BTreeMap::from([
            ("access-control-allow-methods".into(), "GET,PATCH".into()),
            (
                "Access-Control-Allow-Headers".into(),
                "Authorization".into(),
            ),
            ("Access-Control-Expose-Headers".into(), "X-Trace-Id".into()),
        ]);
        let headers = response_headers(Some("http://localhost:3000"), &custom);
        assert_eq!(headers["access-control-allow-methods"], "GET,PATCH");
        assert_eq!(
            headers
                .keys()
                .filter(|name| name.eq_ignore_ascii_case("access-control-allow-methods"))
                .count(),
            1
        );
        assert_eq!(headers["Access-Control-Allow-Headers"], "Authorization");
        assert_eq!(headers["Access-Control-Expose-Headers"], "X-Trace-Id");
    }

    #[test]
    fn proxy_managed_cors_headers_cannot_be_customized() {
        let mut config = ProxyConfig::default();
        config
            .response_headers
            .insert("access-control-allow-origin".into(), "*".into());
        assert!(validate_config(&config).is_err());
    }

    #[test]
    fn adds_origin_to_upstream_vary_header() {
        assert_eq!(
            append_vary_origin(Some("Accept-Encoding")),
            "Accept-Encoding, Origin"
        );
        assert_eq!(append_vary_origin(Some("origin")), "origin");
    }
}
