use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub target: String,
    pub upstream_proxy: String,
    pub host: String,
    pub port: u16,
    pub paths: Vec<String>,
    pub path_rewrite: BTreeMap<String, String>,
    pub request_headers: BTreeMap<String, String>,
    pub response_headers: BTreeMap<String, String>,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            target: "https://api.example.com".into(),
            upstream_proxy: String::new(),
            host: "127.0.0.1".into(),
            port: 5003,
            paths: vec!["/api/*".into()],
            path_rewrite: BTreeMap::new(),
            request_headers: BTreeMap::new(),
            response_headers: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub config: ProxyConfig,
    #[serde(default)]
    pub secure_request_header_names: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentedStore {
    pub active_profile_id: String,
    pub profiles: Vec<Profile>,
    pub secure_storage_available: bool,
    pub running_profile_ids: Vec<String>,
}

impl Default for PresentedStore {
    fn default() -> Self {
        Self {
            active_profile_id: "default".into(),
            profiles: vec![Profile {
                id: "default".into(),
                name: "默认配置".into(),
                config: ProxyConfig::default(),
                secure_request_header_names: Vec::new(),
            }],
            secure_storage_available: true,
            running_profile_ids: Vec::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub running_profile_ids: Vec<String>,
}

#[derive(Serialize)]
pub struct Defaults {
    pub config: ProxyConfig,
    #[serde(rename = "responseHeaders")]
    pub response_headers: BTreeMap<String, String>,
}

pub fn default_response_headers() -> BTreeMap<String, String> {
    BTreeMap::from([
        (
            "Access-Control-Allow-Origin".into(),
            "当前请求的 Origin（动态）".into(),
        ),
        (
            "Access-Control-Allow-Headers".into(),
            "Origin, X-Requested-With, Content-Type, Accept, X-CSRF-Token".into(),
        ),
        (
            "Access-Control-Allow-Methods".into(),
            "PUT,POST,GET,DELETE,OPTIONS,PATCH".into(),
        ),
        ("Access-Control-Allow-Credentials".into(), "true".into()),
    ])
}
