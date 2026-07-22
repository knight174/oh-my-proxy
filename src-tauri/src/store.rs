use crate::model::{PresentedStore, Profile};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager};

const CONFIG_VERSION: u8 = 2;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PersistedStore {
    version: u8,
    active_profile_id: String,
    profiles: Vec<Profile>,
    running_profile_ids: Vec<String>,
}

impl From<&PresentedStore> for PersistedStore {
    fn from(store: &PresentedStore) -> Self {
        Self {
            version: CONFIG_VERSION,
            active_profile_id: store.active_profile_id.clone(),
            profiles: store.profiles.clone(),
            running_profile_ids: store.running_profile_ids.clone(),
        }
    }
}

impl From<PersistedStore> for PresentedStore {
    fn from(store: PersistedStore) -> Self {
        let mut presented = PresentedStore {
            active_profile_id: store.active_profile_id,
            profiles: store.profiles,
            secure_storage_available: true,
            running_profile_ids: store.running_profile_ids,
        };
        if presented.profiles.is_empty() {
            return PresentedStore::default();
        }
        if !presented
            .profiles
            .iter()
            .any(|profile| profile.id == presented.active_profile_id)
        {
            presented.active_profile_id = presented.profiles[0].id.clone();
        }
        presented
    }
}

fn current_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|path| path.join("config.json"))
        .map_err(|error| error.to_string())
}

fn read(path: &PathBuf) -> Result<PresentedStore, String> {
    let source = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let stored: PersistedStore =
        serde_json::from_str(&source).map_err(|error| error.to_string())?;
    if stored.version != CONFIG_VERSION {
        return Err("不支持的配置档案版本".into());
    }
    Ok(stored.into())
}

pub fn load(app: &AppHandle) -> Result<PresentedStore, String> {
    let current = current_config_path(app)?;
    if current.exists() {
        return read(&current);
    }
    Ok(PresentedStore::default())
}

pub fn save(app: &AppHandle, store: &PresentedStore) -> Result<(), String> {
    let path = current_config_path(app)?;
    let parent = path.parent().ok_or("配置目录不可用")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let json = serde_json::to_string_pretty(&PersistedStore::from(store))
        .map_err(|error| error.to_string())?;
    fs::write(path, format!("{json}\n")).map_err(|error| error.to_string())
}
