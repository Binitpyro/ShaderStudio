pub mod commands;
pub mod tray;

use commands::fs_dialog::{
    load_project_native, pick_open_project_native, pick_save_project_native,
    save_export_binary_native, save_project_native, validate_project_path, PickedPaths,
};
use commands::http::{http_abort_native, http_fetch_native, http_stream_native, ActiveHttpStreams};
use commands::secrets::{delete_secret_native, has_secret_native, set_secret_native};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, Once};
use std::time::Duration;
use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

/// Holds a `.shaderstudio` file path passed via CLI or OS file association at startup / single-instance relaunch.
#[derive(Default)]
pub struct LaunchFileState(Mutex<Option<String>>);

/// Extracts the first safe `.shaderstudio` launch argument, skipping flags and `..` traversal.
pub fn extract_launch_project_arg<I, S>(args: I, cwd: Option<&Path>) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for raw in args {
        let arg = raw.as_ref().trim();
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let path = Path::new(arg);
        if path.components().any(|c| c == Component::ParentDir) {
            continue;
        }
        let resolved = if path.is_absolute() {
            path.to_path_buf()
        } else if let Some(base) = cwd {
            base.join(path)
        } else {
            path.to_path_buf()
        };
        if resolved.components().any(|c| c == Component::ParentDir) {
            continue;
        }
        let resolved_str = resolved.to_string_lossy().into_owned();
        if resolved_str.ends_with(".shaderstudio") && validate_project_path(&resolved_str).is_ok() {
            return Some(resolved_str);
        }
    }
    None
}

/// Appends a formatted crash entry to `<log_dir>/crash.log` without panicking.
pub fn append_crash_log(log_dir: &Path, location: &str, payload: &str) {
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!("[unix={timestamp}] PANIC at {location}: {payload}\n");
    log::error!("{line}");
    if let Err(err) = std::fs::create_dir_all(log_dir) {
        eprintln!("Failed to create log dir {}: {err}", log_dir.display());
        return;
    }
    let crash_path = log_dir.join("crash.log");
    match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&crash_path)
    {
        Ok(mut file) => {
            let _ = file.write_all(line.as_bytes());
            let _ = file.flush();
        }
        Err(err) => {
            eprintln!("Failed to write crash log {}: {err}", crash_path.display());
        }
    }
}

/// Appends a formatted panic record to `<log_dir>/crash.log` without ever panicking itself.
pub fn write_panic_report(log_dir: &Path, info: &std::panic::PanicHookInfo<'_>) {
    let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
        *s
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.as_str()
    } else {
        "<non-string panic payload>"
    };
    let location = info
        .location()
        .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
        .unwrap_or_else(|| "<unknown location>".to_string());
    append_crash_log(log_dir, &location, payload);
}

fn install_panic_hook(log_dir: PathBuf) {
    static PANIC_HOOK_ONCE: Once = Once::new();
    PANIC_HOOK_ONCE.call_once(|| {
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            write_panic_report(&log_dir, info);
            prev(info);
        }));
    });
}

mod launch_commands {
    use super::LaunchFileState;
    use tauri::State;

    #[tauri::command]
    pub fn get_launch_file_native(state: State<'_, LaunchFileState>) -> Result<Option<String>, String> {
        state
            .0
            .lock()
            .map(|guard| guard.clone())
            .map_err(|e| e.to_string())
    }
}

pub fn run() {
    let http_client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(std::sync::Arc::new(commands::http::PublicOnlyResolver))
        .build()
        .expect("failed to initialize shared HTTP client");

    let cwd = std::env::current_dir().ok();
    let initial_launch_file = extract_launch_project_arg(std::env::args().skip(1), cwd.as_deref());
    let picked_paths = PickedPaths::default();
    if let Some(ref launch_path) = initial_launch_file {
        if let Err(err) = picked_paths.record(launch_path) {
            log::warn!("Ignoring initial launch file {launch_path}: {err}");
        }
    }

    let log_level = if cfg!(debug_assertions) {
        log::LevelFilter::Debug
    } else {
        log::LevelFilter::Info
    };

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            log::info!("Single-instance activated with {} CLI arguments", argv.len());
            if let Some(file_path) = extract_launch_project_arg(argv.iter().skip(1), Some(Path::new(&cwd))) {
                let picked = app.state::<PickedPaths>();
                if let Err(err) = picked.record(&file_path) {
                    log::warn!("Rejected single-instance file argument {file_path}: {err}");
                } else {
                    if let Ok(mut guard) = app.state::<LaunchFileState>().0.lock() {
                        *guard = Some(file_path.clone());
                    }
                    if let Err(err) = app.emit("shaderstudio:open-file", file_path) {
                        log::warn!("Failed to emit shaderstudio:open-file: {err}");
                    }
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                if let Err(err) = window.unminimize() {
                    log::warn!("Failed to unminimize main window on relaunch: {err}");
                }
                if let Err(err) = window.show() {
                    log::warn!("Failed to show main window on relaunch: {err}");
                }
                if let Err(err) = window.set_focus() {
                    log::warn!("Failed to focus main window on relaunch: {err}");
                }
            }
            if let Err(err) = app.emit("shaderstudio:focus", ()) {
                log::warn!("Failed to emit shaderstudio:focus: {err}");
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("shaderstudio".to_string()),
                    }),
                ])
                .max_file_size(5 * 1024 * 1024)
                .rotation_strategy(RotationStrategy::KeepOne)
                .level(log_level)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(picked_paths)
        .manage(LaunchFileState(Mutex::new(initial_launch_file)))
        .manage(http_client)
        .manage(ActiveHttpStreams::default())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { .. } => {
                        log::info!("Main window close requested; shutting down ShaderStudio cleanly");
                    }
                    WindowEvent::Destroyed => {
                        log::info!("Main window destroyed; exiting application");
                    }
                    _ => {}
                }
            }
        })
        .setup(|app| {
            if let Ok(log_dir) = app.path().app_log_dir() {
                install_panic_hook(log_dir);
            } else {
                log::warn!("Could not resolve app log directory for panic hook");
            }

            #[cfg(desktop)]
            {
                if let Err(err) = tray::setup_tray(app.handle()) {
                    log::error!("Failed to set up system tray: {err}");
                }
                if let Some(window) = app.get_webview_window("main") {
                    if let Err(err) = window.maximize() {
                        log::warn!("Failed to maximize main window on startup: {err}");
                    }
                } else {
                    log::warn!("Main webview window was not found during setup");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_project_native,
            load_project_native,
            pick_open_project_native,
            pick_save_project_native,
            save_export_binary_native,
            http_fetch_native,
            http_stream_native,
            http_abort_native,
            set_secret_native,
            has_secret_native,
            delete_secret_native,
            launch_commands::get_launch_file_native
        ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running ShaderStudio desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_launch_arg_handles_flags_relative_paths_and_rejections() {
        let cwd = Path::new("/workspace/projects");
        assert_eq!(
            extract_launch_project_arg(["--inspect", "demo.shaderstudio"], Some(cwd)),
            Some(cwd.join("demo.shaderstudio").to_string_lossy().into_owned())
        );
        assert_eq!(
            extract_launch_project_arg(["../escape.shaderstudio"], Some(cwd)),
            None
        );
        assert_eq!(
            extract_launch_project_arg(["notes.txt", "package.json", "evil.exe.shaderstudio"], Some(cwd)),
            None
        );
        assert_eq!(
            extract_launch_project_arg::<[&str; 0], &str>([], Some(cwd)),
            None
        );
    }
}
