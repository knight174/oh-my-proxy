use keyring::Entry;

const SERVICE_NAME: &str = "com.miaoosi.proxy";

fn account(profile_id: &str, header_name: &str) -> String {
    format!(
        "profile:{profile_id}:header:{}",
        header_name.to_ascii_lowercase()
    )
}

fn entry(profile_id: &str, header_name: &str) -> Result<Entry, String> {
    Entry::new(SERVICE_NAME, &account(profile_id, header_name)).map_err(|error| error.to_string())
}

pub fn save(profile_id: &str, header_name: &str, value: &str) -> Result<(), String> {
    entry(profile_id, header_name)?
        .set_password(value)
        .map_err(|error| error.to_string())
}

pub fn load(profile_id: &str, header_name: &str) -> Result<Option<String>, String> {
    match entry(profile_id, header_name)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn remove(profile_id: &str, header_name: &str) -> Result<(), String> {
    match entry(profile_id, header_name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}
