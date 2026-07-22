mod model;
mod proxy;
mod secret_store;
mod store;

use model::{
    default_response_headers, Defaults, PresentedStore, Profile, ProxyConfig, RuntimeStatus,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    Emitter, Manager, Runtime,
};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    store: Mutex<PresentedStore>,
    running: Mutex<HashMap<String, proxy::RunningProxy>>,
    import_drafts: Mutex<HashMap<String, ImportDraft>>,
    logs: Mutex<Vec<LogEntry>>,
}

struct ImportDraft {
    name: String,
    config: ProxyConfig,
    secure_request_header_names: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportRequest {
    token: String,
    name: String,
    port: u16,
}

#[derive(Deserialize, Serialize)]
struct ExportedProfile {
    version: u8,
    name: String,
    config: ProxyConfig,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportPreview {
    token: String,
    name: String,
    target: String,
    port: u16,
    conflicting_profile_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeInfo {
    runtime: &'static str,
    version: &'static str,
}

#[tauri::command]
fn app_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        runtime: "tauri",
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[derive(Serialize)]
struct Bootstrap {
    store: PresentedStore,
    status: RuntimeStatus,
    logs: Vec<LogEntry>,
    defaults: Defaults,
}

#[derive(Clone, Serialize)]
struct LogEntry {
    level: String,
    timestamp: String,
    message: String,
}

pub(crate) fn emit_log(app: &tauri::AppHandle, level: &str, message: impl Into<String>) {
    let entry = LogEntry {
        level: level.into(),
        timestamp: time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default(),
        message: message.into(),
    };
    if let Ok(mut logs) = app.state::<AppState>().logs.lock() {
        logs.push(entry.clone());
        if logs.len() > 500 {
            let overflow = logs.len() - 500;
            logs.drain(..overflow);
        }
    }
    let _ = app.emit("proxy:log", entry);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileOperation {
    store: PresentedStore,
    status: RuntimeStatus,
}

fn status_for(store: &PresentedStore) -> RuntimeStatus {
    RuntimeStatus {
        running_profile_ids: store.running_profile_ids.clone(),
    }
}

fn profile_index(store: &PresentedStore, id: &str) -> Result<usize, String> {
    store
        .profiles
        .iter()
        .position(|profile| profile.id == id)
        .ok_or_else(|| "配置档案不存在".to_string())
}

fn is_sensitive_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization" | "cookie" | "proxy-authorization"
    )
}

fn ensure_port_available(
    store: &PresentedStore,
    port: u16,
    excluding_id: Option<&str>,
) -> Result<(), String> {
    if let Some(profile) = store
        .profiles
        .iter()
        .find(|profile| profile.config.port == port && Some(profile.id.as_str()) != excluding_id)
    {
        return Err(format!(
            "端口 {port} 已由“{}”使用，请修改端口。",
            profile.name
        ));
    }
    Ok(())
}

fn persist_sensitive_headers(
    profile: &mut Profile,
    previous: Option<&Profile>,
) -> Result<(), String> {
    let requested = profile
        .secure_request_header_names
        .iter()
        .map(|name| name.to_ascii_lowercase())
        .collect::<Vec<_>>();
    if let Some(previous) = previous {
        for name in &previous.secure_request_header_names {
            if !requested
                .iter()
                .any(|requested_name| requested_name.eq_ignore_ascii_case(name))
            {
                secret_store::remove(&profile.id, name)?;
            }
        }
    }
    let mut stored_names = Vec::new();
    for name in &profile.secure_request_header_names {
        if let Some((actual_name, value)) = profile
            .config
            .request_headers
            .iter()
            .find(|(header, _)| header.eq_ignore_ascii_case(name))
            .map(|(header, value)| (header.clone(), value.clone()))
        {
            if !value.is_empty() {
                secret_store::save(&profile.id, &actual_name, &value)?;
            }
            profile.config.request_headers.remove(&actual_name);
        }
        stored_names.push(name.clone());
    }
    profile.secure_request_header_names = stored_names;
    Ok(())
}

#[tauri::command]
async fn profiles_export(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    let profile = {
        let store = state
            .store
            .lock()
            .map_err(|_| "配置档案状态不可用".to_string())?;
        store.profiles[profile_index(&store, &id)?].clone()
    };
    let mut config = profile.config.clone();
    for name in &profile.secure_request_header_names {
        config.request_headers.insert(name.clone(), String::new());
    }
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("Proxy 配置", &["json"])
        .set_file_name(format!("proxy-profile-{}.json", profile.name))
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    let json = serde_json::to_string_pretty(&ExportedProfile {
        version: 1,
        name: profile.name,
        config,
    })
    .map_err(|error| error.to_string())?;
    fs::write(path, format!("{json}\n")).map_err(|error| error.to_string())?;
    Ok(true)
}

#[tauri::command]
async fn profiles_import_prepare(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<ImportPreview>, String> {
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("Proxy 配置", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let source = fs::read_to_string(path.into_path().map_err(|error| error.to_string())?)
        .map_err(|error| format!("无法读取配置文件：{error}"))?;
    let mut parsed: ExportedProfile =
        serde_json::from_str(&source).map_err(|_| "不是受支持的 Proxy 配置文件".to_string())?;
    if parsed.version != 1 {
        return Err("不是受支持的 Proxy 配置文件".into());
    }
    let secure_request_header_names = parsed
        .config
        .request_headers
        .keys()
        .filter(|name| is_sensitive_header(name))
        .cloned()
        .collect::<Vec<_>>();
    for name in &secure_request_header_names {
        parsed
            .config
            .request_headers
            .insert(name.clone(), String::new());
    }
    let name: String = if parsed.name.trim().is_empty() {
        "导入的配置".into()
    } else {
        parsed.name.trim().into()
    };
    let token = format!(
        "import-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos()
    );
    let conflict = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?
        .profiles
        .iter()
        .find(|profile| profile.config.port == parsed.config.port)
        .map(|profile| profile.name.clone());
    state
        .import_drafts
        .lock()
        .map_err(|_| "导入状态不可用".to_string())?
        .insert(
            token.clone(),
            ImportDraft {
                name: name.clone(),
                config: parsed.config.clone(),
                secure_request_header_names,
            },
        );
    Ok(Some(ImportPreview {
        token,
        name,
        target: parsed.config.target,
        port: parsed.config.port,
        conflicting_profile_name: conflict,
    }))
}

#[tauri::command]
fn profiles_import_confirm(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    draft: ImportRequest,
) -> Result<ProfileOperation, String> {
    let imported = state
        .import_drafts
        .lock()
        .map_err(|_| "导入状态不可用".to_string())?
        .remove(&draft.token)
        .ok_or("导入预览已失效，请重新选择文件")?;
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    ensure_port_available(&store, draft.port, None)?;
    let id = (1..)
        .map(|number| format!("profile-{number}"))
        .find(|id| !store.profiles.iter().any(|profile| profile.id == *id))
        .expect("unbounded profile id iterator");
    let name = if draft.name.trim().is_empty() {
        imported.name
    } else {
        draft.name.trim().into()
    };
    store.profiles.push(Profile {
        id: id.clone(),
        name,
        config: ProxyConfig {
            port: draft.port,
            ..imported.config
        },
        secure_request_header_names: imported.secure_request_header_names,
    });
    store.active_profile_id = id;
    store::save(&app, &store)?;
    let result = ProfileOperation {
        store: store.clone(),
        status: status_for(&store),
    };
    drop(store);
    refresh_tray(&app, &state);
    Ok(result)
}

#[tauri::command]
fn app_bootstrap(state: tauri::State<'_, AppState>) -> Result<Bootstrap, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?
        .clone();
    let logs = state
        .logs
        .lock()
        .map_err(|_| "请求日志状态不可用".to_string())?
        .clone();
    Ok(Bootstrap {
        status: status_for(&store),
        store,
        logs,
        defaults: Defaults {
            config: ProxyConfig::default(),
            response_headers: default_response_headers(),
        },
    })
}

#[tauri::command]
fn profiles_create(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    name: String,
    port: u16,
) -> Result<ProfileOperation, String> {
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    ensure_port_available(&store, port, None)?;
    let id = (1..)
        .map(|number| format!("profile-{number}"))
        .find(|id| !store.profiles.iter().any(|profile| profile.id == *id))
        .expect("unbounded profile id iterator");
    store.profiles.push(Profile {
        id: id.clone(),
        name: if name.trim().is_empty() {
            "未命名配置".into()
        } else {
            name.trim().into()
        },
        config: ProxyConfig {
            port,
            ..ProxyConfig::default()
        },
        secure_request_header_names: Vec::new(),
    });
    store.active_profile_id = id;
    store::save(&app, &store)?;
    let result = ProfileOperation {
        store: store.clone(),
        status: status_for(&store),
    };
    drop(store);
    refresh_tray(&app, &state);
    Ok(result)
}

#[tauri::command]
fn profiles_select(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<ProfileOperation, String> {
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    profile_index(&store, &id)?;
    store.active_profile_id = id;
    store::save(&app, &store)?;
    Ok(ProfileOperation {
        store: store.clone(),
        status: status_for(&store),
    })
}

#[tauri::command]
fn profiles_save(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    mut profile: Profile,
) -> Result<PresentedStore, String> {
    proxy::validate_config(&profile.config)?;
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    let index = profile_index(&store, &profile.id)?;
    ensure_port_available(&store, profile.config.port, Some(profile.id.as_str()))?;
    persist_sensitive_headers(&mut profile, Some(&store.profiles[index]))?;
    store.profiles[index] = profile;
    store::save(&app, &store)?;
    Ok(store.clone())
}

#[tauri::command]
fn profiles_rename(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    name: String,
) -> Result<PresentedStore, String> {
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    let index = profile_index(&store, &id)?;
    if name.trim().is_empty() {
        return Err("配置档案名称不能为空".into());
    }
    store.profiles[index].name = name.trim().into();
    store::save(&app, &store)?;
    let result = store.clone();
    drop(store);
    refresh_tray(&app, &state);
    Ok(result)
}

#[tauri::command]
async fn profiles_delete(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<ProfileOperation, String> {
    let running = {
        let mut running = state
            .running
            .lock()
            .map_err(|_| "代理状态不可用".to_string())?;
        running.remove(&id)
    };
    if let Some(running) = running {
        running.stop().await;
    }
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    if store.profiles.len() == 1 {
        return Err("至少保留一个配置档案".into());
    }
    let index = profile_index(&store, &id)?;
    for name in &store.profiles[index].secure_request_header_names {
        secret_store::remove(&id, name)?;
    }
    store.profiles.remove(index);
    store
        .running_profile_ids
        .retain(|running_id| running_id != &id);
    if store.active_profile_id == id {
        store.active_profile_id = store.profiles[0].id.clone();
    }
    store::save(&app, &store)?;
    let result = ProfileOperation {
        store: store.clone(),
        status: status_for(&store),
    };
    drop(store);
    refresh_tray(&app, &state);
    Ok(result)
}

async fn start_profile(
    app: &tauri::AppHandle,
    state: &AppState,
    mut profile: Profile,
) -> Result<ProfileOperation, String> {
    proxy::validate_config(&profile.config)?;
    {
        let mut store = state
            .store
            .lock()
            .map_err(|_| "配置档案状态不可用".to_string())?;
        let index = profile_index(&store, &profile.id)?;
        ensure_port_available(&store, profile.config.port, Some(profile.id.as_str()))?;
        persist_sensitive_headers(&mut profile, Some(&store.profiles[index]))?;
        store.profiles[index] = profile.clone();
        store::save(app, &store)?;
    }
    let mut config = profile.config.clone();
    for name in &profile.secure_request_header_names {
        if let Some(value) = secret_store::load(&profile.id, name)? {
            config.request_headers.insert(name.clone(), value);
        }
    }
    let previous = {
        let mut running = state
            .running
            .lock()
            .map_err(|_| "代理状态不可用".to_string())?;
        running.remove(&profile.id)
    };
    if let Some(running) = previous {
        running.stop().await;
    }
    let running = proxy::start(config, app.clone(), profile.name.clone()).await?;
    state
        .running
        .lock()
        .map_err(|_| "代理状态不可用".to_string())?
        .insert(profile.id.clone(), running);
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    if !store.running_profile_ids.contains(&profile.id) {
        store.running_profile_ids.push(profile.id);
    }
    store::save(app, &store)?;
    let result = ProfileOperation {
        store: store.clone(),
        status: status_for(&store),
    };
    emit_log(
        app,
        "info",
        format!(
            "[{}] 已启动: http://{}:{} → {}",
            profile.name, profile.config.host, profile.config.port, profile.config.target
        ),
    );
    let _ = app.emit("proxy:status", &result.status);
    Ok(result)
}

async fn stop_profile(
    app: &tauri::AppHandle,
    state: &AppState,
    id: String,
) -> Result<ProfileOperation, String> {
    let running = {
        let mut running = state
            .running
            .lock()
            .map_err(|_| "代理状态不可用".to_string())?;
        running.remove(&id)
    };
    if let Some(running) = running {
        running.stop().await;
    }
    let mut store = state
        .store
        .lock()
        .map_err(|_| "配置档案状态不可用".to_string())?;
    store
        .running_profile_ids
        .retain(|running_id| running_id != &id);
    store::save(app, &store)?;
    let result = ProfileOperation {
        store: store.clone(),
        status: status_for(&store),
    };
    if let Some(profile) = store.profiles.iter().find(|profile| profile.id == id) {
        emit_log(app, "info", format!("[{}] 已停止", profile.name));
    }
    let _ = app.emit("proxy:status", &result.status);
    Ok(result)
}

fn profile_status_icon(is_running: bool) -> tauri::image::Image<'static> {
    const SIZE: usize = 16;
    let color = if is_running {
        [48, 209, 88, 255]
    } else {
        [154, 152, 152, 255]
    };
    let mut rgba = vec![0; SIZE * SIZE * 4];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let distance_squared = (x as i32 - 7).pow(2) + (y as i32 - 7).pow(2);
            if distance_squared <= 16 {
                let index = (y * SIZE + x) * 4;
                rgba[index..index + 4].copy_from_slice(&color);
            }
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE as u32, SIZE as u32)
}

fn tray_menu<R: Runtime, M: Manager<R>>(app: &M, state: &AppState) -> tauri::Result<Menu<R>> {
    let store = state.store.lock().expect("proxy store mutex poisoned");
    let running = &store.running_profile_ids;
    let mut profiles = SubmenuBuilder::new(app, "配置档案");
    for profile in &store.profiles {
        let is_running = running.contains(&profile.id);
        let toggle = MenuItemBuilder::with_id(
            format!("tray:toggle:{}", profile.id),
            if is_running {
                "停止代理"
            } else {
                "启动代理"
            },
        )
        .build(app)?;
        let open =
            MenuItemBuilder::with_id(format!("tray:open:{}", profile.id), "打开配置").build(app)?;
        let item =
            SubmenuBuilder::with_id(app, format!("tray:profile:{}", profile.id), &profile.name)
                .submenu_icon(profile_status_icon(is_running))
                .item(&toggle)
                .item(&open)
                .build()?;
        profiles = profiles.item(&item);
    }
    let show = MenuItemBuilder::with_id("show", "打开控制面板").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
    MenuBuilder::new(app)
        .item(&show)
        .item(&profiles.build()?)
        .separator()
        .item(&quit)
        .build()
}

fn refresh_tray<R: Runtime>(app: &tauri::AppHandle<R>, state: &AppState) {
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(menu) = tray_menu(app, state) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn toggle_profile_from_tray(app: &tauri::AppHandle, id: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let result = if state
            .running
            .lock()
            .map(|running| running.contains_key(&id))
            .unwrap_or(false)
        {
            stop_profile(&app, &state, id).await
        } else {
            let profile = state
                .store
                .lock()
                .map_err(|_| "配置档案状态不可用".to_string())
                .and_then(|store| Ok(store.profiles[profile_index(&store, &id)?].clone()));
            match profile {
                Ok(profile) => start_profile(&app, &state, profile).await,
                Err(error) => Err(error),
            }
        };
        match result {
            Ok(_) => refresh_tray(&app, &state),
            Err(error) => emit_log(&app, "error", format!("Tray 操作失败: {error}")),
        }
    });
}

fn open_profile_from_tray(app: &tauri::AppHandle, id: &str) {
    let result = (|| -> Result<(), String> {
        let state = app.state::<AppState>();
        let mut store = state
            .store
            .lock()
            .map_err(|_| "配置档案状态不可用".to_string())?;
        profile_index(&store, id)?;
        store.active_profile_id = id.into();
        store::save(app, &store)
    })();
    if let Err(error) = result {
        emit_log(app, "error", format!("无法打开配置: {error}"));
        return;
    }
    show_main_window(app);
    let _ = app.emit("proxy:tray-open-profile", id);
}

#[tauri::command]
async fn proxy_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    profile: Profile,
) -> Result<ProfileOperation, String> {
    let result = start_profile(&app, &state, profile).await?;
    refresh_tray(&app, &state);
    Ok(result)
}

#[tauri::command]
async fn proxy_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<ProfileOperation, String> {
    let result = stop_profile(&app, &state, id).await?;
    refresh_tray(&app, &state);
    Ok(result)
}

#[tauri::command]
async fn proxy_restart(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    profile: Profile,
) -> Result<ProfileOperation, String> {
    let result = start_profile(&app, &state, profile).await?;
    refresh_tray(&app, &state);
    Ok(result)
}

#[tauri::command]
async fn profiles_toggle(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<RuntimeStatus, String> {
    if state
        .running
        .lock()
        .map_err(|_| "代理状态不可用".to_string())?
        .contains_key(&id)
    {
        let result = stop_profile(&app, &state, id).await?;
        refresh_tray(&app, &state);
        return Ok(result.status);
    }
    let profile = {
        let store = state
            .store
            .lock()
            .map_err(|_| "配置档案状态不可用".to_string())?;
        store.profiles[profile_index(&store, &id)?].clone()
    };
    let result = start_profile(&app, &state, profile).await?;
    refresh_tray(&app, &state);
    Ok(result.status)
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            app_runtime_info,
            app_bootstrap,
            profiles_create,
            profiles_select,
            profiles_save,
            profiles_rename,
            profiles_delete,
            profiles_export,
            profiles_import_prepare,
            profiles_import_confirm,
            proxy_start,
            proxy_stop,
            proxy_restart,
            profiles_toggle,
        ])
        .setup(|app| {
            app.manage(AppState {
                store: Mutex::new(store::load(app.handle()).unwrap_or_else(|error| {
                    eprintln!("failed to load proxy configuration: {error}");
                    PresentedStore::default()
                })),
                running: Mutex::new(HashMap::new()),
                import_drafts: Mutex::new(HashMap::new()),
                logs: Mutex::new(Vec::new()),
            });
            let startup = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let profiles = {
                    let state = startup.state::<AppState>();
                    let store = state.store.lock().expect("proxy store mutex poisoned");
                    store
                        .profiles
                        .iter()
                        .filter(|profile| store.running_profile_ids.contains(&profile.id))
                        .cloned()
                        .collect::<Vec<_>>()
                };
                for profile in profiles {
                    let state = startup.state::<AppState>();
                    if let Err(error) = start_profile(&startup, &state, profile).await {
                        eprintln!("failed to restore proxy: {error}");
                    }
                }
            });
            let state = app.state::<AppState>();
            let menu = tray_menu(app, &state)?;

            tauri::tray::TrayIconBuilder::with_id("main")
                .icon(
                    app.default_window_icon()
                        .expect("application icon must be configured")
                        .clone(),
                )
                .tooltip("proxy")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "quit" => app.exit(0),
                    id if id.starts_with("tray:toggle:") => {
                        toggle_profile_from_tray(app, id.trim_start_matches("tray:toggle:").into())
                    }
                    id if id.starts_with("tray:open:") => {
                        open_profile_from_tray(app, id.trim_start_matches("tray:open:"));
                    }
                    _ => {}
                })
                .build(app)?;
            show_main_window(&app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running proxy Tauri application");
}
