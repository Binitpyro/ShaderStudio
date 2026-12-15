use std::collections::HashSet;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, FilePath};

/// Extensions the native open/save commands will touch (exact, lowercase).
const ALLOWED_EXTENSIONS: [&str; 2] = [".shaderstudio", ".json"];
/// Matching filter list for native file open/save dialogs.
const DIALOG_FILTER_EXTENSIONS: [&str; 2] = ["shaderstudio", "json"];
/// Extensions permitted for native binary/shader export dialogs.
pub const ALLOWED_EXPORT_EXTENSIONS: [&str; 6] = ["png", "webm", "gltf", "zip", "wgsl", "glsl"];
/// Inner extensions that make a name a double extension (`evil.exe.json`, `a.shaderstudio.json`).
const BLOCKED_INNER_EXTENSIONS: [&str; 16] = [
    "exe", "bat", "cmd", "com", "scr", "ps1", "msi", "dll", "vbs", "js", "lnk", "sh", "jar", "reg",
    "shaderstudio", "json",
];
pub const MAX_PROJECT_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_EXPORT_BYTES: u64 = 256 * 1024 * 1024;

pub const EXTENSION_ERROR: &str = "File extension must be .shaderstudio or .json";
pub const EXPORT_EXTENSION_ERROR: &str =
    "Export extension must be .png, .webm, .gltf, .zip, .wgsl, or .glsl";

pub fn default_project_path_in(home: Option<&str>) -> String {
    match home {
        Some(h) => Path::new(h)
            .join("Documents")
            .join("ShaderStudio")
            .join("untitled.shaderstudio")
            .to_string_lossy()
            .replace('\\', "/"),
        None => "./untitled.shaderstudio".to_string(),
    }
}

pub fn get_default_project_path() -> String {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok();
    default_project_path_in(home.as_deref())
}

/// Accepts only `<stem>.shaderstudio` / `<stem>.json`: exact lowercase suffix on the raw string
/// (so trailing spaces, slashes and `.bak`-style suffixes fail), a non-empty stem, and no
/// executable-looking or repeated inner extension.
pub fn validate_project_path(path: &str) -> Result<(), String> {
    let ext = ALLOWED_EXTENSIONS
        .iter()
        .find(|e| path.ends_with(**e))
        .ok_or_else(|| EXTENSION_ERROR.to_string())?;
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let stem = &name[..name.len() - ext.len()];
    if stem.is_empty() {
        return Err(EXTENSION_ERROR.to_string());
    }
    if let Some((_, inner)) = stem.rsplit_once('.') {
        if BLOCKED_INNER_EXTENSIONS.contains(&inner.to_ascii_lowercase().as_str()) {
            return Err(format!("Double extension not allowed: {}", name));
        }
    }
    Ok(())
}

/// Validates an export destination path against the allowed export extensions and traversal rules.
pub fn validate_export_path(path: &str) -> Result<&'static str, String> {
    if path.is_empty() || path.ends_with(['/', '\\']) || path.trim() != path {
        return Err(EXPORT_EXTENSION_ERROR.to_string());
    }
    reject_parent_dirs(path)?;
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let (stem, raw_ext) = name
        .rsplit_once('.')
        .ok_or_else(|| EXPORT_EXTENSION_ERROR.to_string())?;
    if stem.is_empty() {
        return Err(EXPORT_EXTENSION_ERROR.to_string());
    }
    let lower_ext = raw_ext.to_ascii_lowercase();
    let matched = ALLOWED_EXPORT_EXTENSIONS
        .iter()
        .copied()
        .find(|allowed| *allowed == lower_ext)
        .ok_or_else(|| EXPORT_EXTENSION_ERROR.to_string())?;
    if let Some((_, inner)) = stem.rsplit_once('.') {
        if BLOCKED_INNER_EXTENSIONS.contains(&inner.to_ascii_lowercase().as_str()) {
            return Err(format!("Double extension not allowed: {}", name));
        }
    }
    Ok(matched)
}

pub const NOT_PICKED_ERROR: &str = "Path was not chosen in a native file dialog this session";

/// Paths the user picked in a native dialog this session (canonical form). Save/load only touch these, so a
/// compromised webview cannot write or read arbitrary `*.json` files (package.json, ...) on its own.
#[derive(Default)]
pub struct PickedPaths(Mutex<HashSet<PathBuf>>);

/// Canonicalizes through the longest existing ancestor (resolving symlinks) and appends the not-yet-existing rest.
/// Callers have already rejected `..`, so the remainder is plain names.
fn canonicalize_lenient(path: &Path) -> Result<PathBuf, String> {
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path.to_path_buf();
    loop {
        match std::fs::canonicalize(&cur) {
            Ok(base) => return Ok(rest.iter().rev().fold(base, |acc, c| acc.join(c))),
            Err(_) => {
                let name = cur
                    .file_name()
                    .ok_or_else(|| format!("Invalid path: {}", path.display()))?
                    .to_os_string();
                rest.push(name);
                cur = match cur.parent() {
                    Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
                    _ => std::env::current_dir().map_err(|e| e.to_string())?,
                };
            }
        }
    }
}

fn reject_parent_dirs(path: &str) -> Result<(), String> {
    if Path::new(path).components().any(|c| c == Component::ParentDir) {
        return Err("Path may not contain '..'".to_string());
    }
    Ok(())
}

/// Writes `bytes` to a sibling temporary file in the same directory and atomically replaces `target`.
fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if target.is_dir() {
        return Err(format!("Target path is a directory: {}", target.display()));
    }
    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    if !parent.exists() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let canonical_parent = std::fs::canonicalize(parent).map_err(|e| e.to_string())?;
    let file_name = target
        .file_name()
        .ok_or_else(|| format!("Invalid target file name: {}", target.display()))?;
    let canonical_target = canonical_parent.join(file_name);
    if canonical_target.is_dir() {
        return Err(format!("Target path is a directory: {}", target.display()));
    }

    let mut tmp = tempfile::Builder::new()
        .prefix(".shaderstudio_")
        .suffix(".tmp")
        .tempfile_in(&canonical_parent)
        .map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.flush().map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(&canonical_target).map_err(|e| e.error.to_string())?;
    Ok(())
}

impl PickedPaths {
    /// Remembers a path chosen in a native dialog (extension and `..` checked first).
    pub fn record(&self, path: &str) -> Result<(), String> {
        validate_project_path(path)?;
        reject_parent_dirs(path)?;
        let canon = canonicalize_lenient(Path::new(path))?;
        self.0.lock().map_err(|e| e.to_string())?.insert(canon);
        Ok(())
    }

    /// Ok only for a valid project path that was picked this session, or the app's own fixed default path.
    pub fn check(&self, path: &str) -> Result<(), String> {
        validate_project_path(path)?;
        reject_parent_dirs(path)?;
        if path == get_default_project_path() {
            return Ok(());
        }
        let canon = canonicalize_lenient(Path::new(path))?;
        if self.0.lock().map_err(|e| e.to_string())?.contains(&canon) {
            Ok(())
        } else {
            Err(NOT_PICKED_ERROR.to_string())
        }
    }
}

pub async fn save_project(picked: &PickedPaths, path: Option<String>, project_json: String) -> Result<String, String> {
    let target_path = path.unwrap_or_else(get_default_project_path);
    picked.check(&target_path)?;
    if project_json.len() as u64 > MAX_PROJECT_BYTES {
        return Err(format!(
            "File too large (max {} MB): {}",
            MAX_PROJECT_BYTES >> 20,
            target_path
        ));
    }

    let canonical_target = canonicalize_lenient(Path::new(&target_path))?;
    tauri::async_runtime::spawn_blocking(move || write_bytes_atomic(&canonical_target, project_json.as_bytes()))
        .await
        .map_err(|e| e.to_string())??;
    Ok(target_path)
}

pub async fn load_project(picked: &PickedPaths, path: Option<String>) -> Result<(String, String), String> {
    let target_path = match path {
        Some(p) if !p.is_empty() => p,
        _ => return Err("File not found: (empty path)".to_string()),
    };
    picked.check(&target_path)?;

    let canonical_target = canonicalize_lenient(Path::new(&target_path))?;
    let display_path = target_path.clone();
    let content = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let meta = std::fs::metadata(&canonical_target)
            .map_err(|_| format!("File not found: {}", display_path))?;
        if !meta.is_file() {
            return Err(format!("Not a file: {}", display_path));
        }
        if meta.len() > MAX_PROJECT_BYTES {
            return Err(format!(
                "File too large (max {} MB): {}",
                MAX_PROJECT_BYTES >> 20,
                display_path
            ));
        }
        std::fs::read_to_string(&canonical_target).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok((target_path, content))
}

/// Writes exported binary or shader source bytes atomically to a validated destination path.
pub async fn write_export_to_path(path: &str, bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() as u64 > MAX_EXPORT_BYTES {
        return Err(format!(
            "Export payload too large (max {} MB)",
            MAX_EXPORT_BYTES >> 20
        ));
    }
    validate_export_path(path)?;
    let canonical_target = canonicalize_lenient(Path::new(path))?;
    tauri::async_runtime::spawn_blocking(move || write_bytes_atomic(&canonical_target, &bytes))
        .await
        .map_err(|e| e.to_string())??;
    Ok(path.to_string())
}

fn record_choice(picked: &PickedPaths, chosen: Option<FilePath>) -> Result<Option<String>, String> {
    let Some(fp) = chosen else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    picked.record(&path)?;
    Ok(Some(path))
}

/// Opens the native "open project" dialog and records the choice. `None` when cancelled.
#[tauri::command]
pub async fn pick_open_project_native(app: AppHandle, picked: State<'_, PickedPaths>) -> Result<Option<String>, String> {
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("ShaderStudio Project", &DIALOG_FILTER_EXTENSIONS)
            .blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    record_choice(&picked, chosen)
}

/// Opens the native "save project" dialog (optionally pre-filled from `default_path`) and records the choice.
#[tauri::command]
pub async fn pick_save_project_native(
    app: AppHandle,
    picked: State<'_, PickedPaths>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .add_filter("ShaderStudio Project", &DIALOG_FILTER_EXTENSIONS);
        if let Some(d) = default_path.as_deref().map(Path::new) {
            if let Some(dir) = d.parent().filter(|p| p.is_dir()) {
                dialog = dialog.set_directory(dir);
            }
            if let Some(name) = d.file_name() {
                dialog = dialog.set_file_name(name.to_string_lossy());
            }
        }
        dialog.blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    record_choice(&picked, chosen)
}

/// Opens a fresh native save dialog for `.png`/`.webm`/`.gltf`/`.zip`/`.wgsl`/`.glsl` exports and atomically writes `bytes`.
#[tauri::command]
pub async fn save_export_binary_native(
    app: AppHandle,
    default_filename: Option<String>,
    bytes: Vec<u8>,
) -> Result<Option<String>, String> {
    if bytes.len() as u64 > MAX_EXPORT_BYTES {
        return Err(format!(
            "Export payload too large (max {} MB)",
            MAX_EXPORT_BYTES >> 20
        ));
    }

    let chosen = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file();
        if let Some(raw) = default_filename.as_deref() {
            if let Some(file_name) = Path::new(raw).file_name().and_then(|n| n.to_str()) {
                if let Ok(ext) = validate_export_path(file_name) {
                    dialog = dialog
                        .add_filter(format!("{} Export", ext.to_ascii_uppercase()), &[ext])
                        .set_file_name(file_name);
                }
            }
        }
        dialog
            .add_filter("Supported Exports", &ALLOWED_EXPORT_EXTENSIONS)
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(fp) = chosen else { return Ok(None) };
    let path = fp
        .into_path()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned();
    let saved = write_export_to_path(&path, bytes).await?;
    Ok(Some(saved))
}

#[tauri::command]
pub async fn save_project_native(
    picked: State<'_, PickedPaths>,
    path: Option<String>,
    project_json: String,
) -> Result<String, String> {
    save_project(&picked, path, project_json).await
}

#[tauri::command]
pub async fn load_project_native(picked: State<'_, PickedPaths>, path: Option<String>) -> Result<(String, String), String> {
    load_project(&picked, path).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct LocalTempDir(PathBuf);

    impl LocalTempDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "shaderstudio_fs_unit_{}_{}",
                label,
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn path_str(&self, rel: &str) -> String {
            self.0.join(rel).to_string_lossy().replace('\\', "/")
        }
    }

    impl Drop for LocalTempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn dialog_filters_unify_shaderstudio_and_json() {
        assert_eq!(DIALOG_FILTER_EXTENSIONS, ["shaderstudio", "json"]);
    }

    #[test]
    fn validate_export_path_allows_only_expected_extensions() {
        for ok in [
            "render.png",
            "loop.webm",
            "material.gltf",
            "pbr_pack.zip",
            "shader.wgsl",
            "fragment.glsl",
            "C:/exports/render.PNG",
        ] {
            assert!(validate_export_path(ok).is_ok(), "expected {ok:?} to pass");
        }
        for bad in [
            "",
            "render",
            ".png",
            "render.exe",
            "render.html",
            "evil.exe.png",
            "../render.png",
            "render.png/",
            "render.png ",
        ] {
            assert!(validate_export_path(bad).is_err(), "expected {bad:?} to fail");
        }
    }

    #[tokio::test]
    async fn atomic_save_replaces_existing_without_temp_residue() {
        let dir = LocalTempDir::new("atomic");
        let file = dir.path_str("scene.shaderstudio");
        let picked = PickedPaths::default();
        picked.record(&file).unwrap();

        save_project(&picked, Some(file.clone()), "{\"v\":1}".into())
            .await
            .unwrap();
        save_project(&picked, Some(file.clone()), "{\"v\":2}".into())
            .await
            .unwrap();

        let (_, content) = load_project(&picked, Some(file.clone())).await.unwrap();
        assert_eq!(content, "{\"v\":2}");

        let entries: Vec<String> = fs::read_dir(&dir.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["scene.shaderstudio".to_string()]);
    }

    #[tokio::test]
    async fn export_binary_round_trip_writes_atomically() {
        let dir = LocalTempDir::new("export");
        let png_path = dir.path_str("frame.png");
        let payload = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

        let saved = write_export_to_path(&png_path, payload.clone()).await.unwrap();
        assert_eq!(saved, png_path);
        assert_eq!(fs::read(&png_path).unwrap(), payload);

        let entries: Vec<String> = fs::read_dir(&dir.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["frame.png".to_string()]);
    }
}
