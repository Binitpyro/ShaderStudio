use tauri::async_runtime::spawn_blocking;

/// OS keyring service identifier scoped strictly to ShaderStudio.
pub const SECRET_SERVICE_NAME: &str = "com.shaderstudio.app";

/// Strict allowlist of cloud/custom AI providers allowed to store secrets in the OS keychain.
pub const ALLOWED_SECRET_PROVIDERS: [&str; 4] = ["gemini", "anthropic", "openai", "custom"];

/// Upper bound on a stored secret payload (16 KiB) to prevent abuse.
pub const MAX_SECRET_BYTES: usize = 16 * 1024;

pub const INVALID_PROVIDER_ERROR: &str =
    "Unsupported secret provider; allowed providers are gemini, anthropic, openai, custom";

/// Validates that `provider` is strictly one of the allowlisted provider identifiers.
pub fn validate_secret_provider(provider: &str) -> Result<&'static str, String> {
    ALLOWED_SECRET_PROVIDERS
        .iter()
        .copied()
        .find(|allowed| *allowed == provider)
        .ok_or_else(|| INVALID_PROVIDER_ERROR.to_string())
}

/// Abstraction over secret persistence so unit tests do not mutate the host OS credential store.
pub trait SecretBackend: Send + Sync {
    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), String>;
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, String>;
    fn delete(&self, service: &str, account: &str) -> Result<(), String>;
}

/// OS keychain backend powered by `keyring` (Credential Manager / macOS Keychain / Secret Service).
pub struct OsKeyringBackend;

impl SecretBackend for OsKeyringBackend {
    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(service, account).map_err(|e| e.to_string())?;
        entry.set_password(value).map_err(|e| e.to_string())
    }

    fn get(&self, service: &str, account: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(service, account).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(service, account).map_err(|e| e.to_string())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

pub fn set_secret_with(backend: &dyn SecretBackend, provider: &str, value: &str) -> Result<(), String> {
    let account = validate_secret_provider(provider)?;
    if value.len() > MAX_SECRET_BYTES {
        return Err(format!(
            "Secret value exceeds maximum allowed size ({} bytes)",
            MAX_SECRET_BYTES
        ));
    }
    if value.is_empty() {
        return backend.delete(SECRET_SERVICE_NAME, account);
    }
    backend.set(SECRET_SERVICE_NAME, account, value)
}

pub fn get_secret_with(backend: &dyn SecretBackend, provider: &str) -> Result<Option<String>, String> {
    let account = validate_secret_provider(provider)?;
    backend.get(SECRET_SERVICE_NAME, account)
}

pub fn delete_secret_with(backend: &dyn SecretBackend, provider: &str) -> Result<(), String> {
    let account = validate_secret_provider(provider)?;
    backend.delete(SECRET_SERVICE_NAME, account)
}

#[tauri::command]
pub async fn set_secret_native(provider: String, value: String) -> Result<(), String> {
    spawn_blocking(move || set_secret_with(&OsKeyringBackend, &provider, &value))
        .await
        .map_err(|e| e.to_string())?
}

/// Reports whether a key is stored, never the key itself: the HTTP proxy adds keys on the Rust side.
#[tauri::command]
pub async fn has_secret_native(provider: String) -> Result<bool, String> {
    spawn_blocking(move || get_secret_with(&OsKeyringBackend, &provider).map(|v| v.map_or(false, |s| !s.is_empty())))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_secret_native(provider: String) -> Result<(), String> {
    spawn_blocking(move || delete_secret_with(&OsKeyringBackend, &provider))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemorySecretBackend {
        entries: Mutex<HashMap<(String, String), String>>,
    }

    impl SecretBackend for MemorySecretBackend {
        fn set(&self, service: &str, account: &str, value: &str) -> Result<(), String> {
            self.entries
                .lock()
                .map_err(|e| e.to_string())?
                .insert((service.to_string(), account.to_string()), value.to_string());
            Ok(())
        }

        fn get(&self, service: &str, account: &str) -> Result<Option<String>, String> {
            Ok(self
                .entries
                .lock()
                .map_err(|e| e.to_string())?
                .get(&(service.to_string(), account.to_string()))
                .cloned())
        }

        fn delete(&self, service: &str, account: &str) -> Result<(), String> {
            self.entries
                .lock()
                .map_err(|e| e.to_string())?
                .remove(&(service.to_string(), account.to_string()));
            Ok(())
        }
    }

    #[test]
    fn allowlists_only_known_providers() {
        for valid in ["gemini", "anthropic", "openai", "custom"] {
            assert_eq!(validate_secret_provider(valid).unwrap(), valid);
        }
        for invalid in [
            "",
            " ",
            "ollama",
            "lmstudio",
            "GEMINI",
            "gemini ",
            " gemini",
            "../gemini",
            "gemini\0",
            "aws",
            "github",
            "com.shaderstudio.app",
        ] {
            let err = validate_secret_provider(invalid).unwrap_err();
            assert_eq!(err, INVALID_PROVIDER_ERROR);
        }
    }

    #[test]
    fn set_get_delete_round_trip_uses_app_service_scope() {
        let backend = MemorySecretBackend::default();
        assert_eq!(get_secret_with(&backend, "gemini").unwrap(), None);

        set_secret_with(&backend, "gemini", "AIza-secret-1").unwrap();
        set_secret_with(&backend, "openai", "sk-secret-2").unwrap();

        assert_eq!(
            get_secret_with(&backend, "gemini").unwrap(),
            Some("AIza-secret-1".to_string())
        );
        assert_eq!(
            get_secret_with(&backend, "openai").unwrap(),
            Some("sk-secret-2".to_string())
        );

        let guard = backend.entries.lock().unwrap();
        assert!(guard.contains_key(&(SECRET_SERVICE_NAME.to_string(), "gemini".to_string())));
        assert!(guard.contains_key(&(SECRET_SERVICE_NAME.to_string(), "openai".to_string())));
        drop(guard);

        // Overwrite
        set_secret_with(&backend, "gemini", "AIza-secret-updated").unwrap();
        assert_eq!(
            get_secret_with(&backend, "gemini").unwrap(),
            Some("AIza-secret-updated".to_string())
        );

        // Empty value clears the secret
        set_secret_with(&backend, "gemini", "").unwrap();
        assert_eq!(get_secret_with(&backend, "gemini").unwrap(), None);

        // Delete is idempotent
        delete_secret_with(&backend, "openai").unwrap();
        assert_eq!(get_secret_with(&backend, "openai").unwrap(), None);
        delete_secret_with(&backend, "openai").unwrap();
    }

    #[test]
    fn rejects_invalid_providers_and_oversized_values_without_mutating_store() {
        let backend = MemorySecretBackend::default();
        assert_eq!(
            set_secret_with(&backend, "ollama", "secret").unwrap_err(),
            INVALID_PROVIDER_ERROR
        );
        assert_eq!(
            get_secret_with(&backend, "../openai").unwrap_err(),
            INVALID_PROVIDER_ERROR
        );
        assert_eq!(
            delete_secret_with(&backend, "GEMINI").unwrap_err(),
            INVALID_PROVIDER_ERROR
        );

        let oversized = "x".repeat(MAX_SECRET_BYTES + 1);
        assert!(set_secret_with(&backend, "anthropic", &oversized)
            .unwrap_err()
            .contains("exceeds maximum"));
        assert!(backend.entries.lock().unwrap().is_empty());
    }
}
