use tauri::{
    menu::{Menu, MenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// ShaderStudio Desktop includes the full in-app AI Copilot directly in the Copilot sidebar.
/// External MCP clients (Claude Desktop, Cursor, Antigravity) can optionally connect via the
/// source repository's stdio `scripts/mcp-server.js` companion when running the local dev bridge.
const MCP_HELP: &str = "Use the built-in AI Copilot tab inside ShaderStudio Desktop directly with your \
cloud API keys (stored in your OS keychain) or local Ollama / LM Studio endpoints.\n\n\
For external AI coding tools (Claude Desktop, Cursor, Antigravity), ShaderStudio's optional stdio \
MCP companion (`scripts/mcp-server.js`) from a ShaderStudio source checkout connects over the local \
bridge on port 8642:\n\n\
{ \"mcpServers\": { \"shaderstudio\": { \"command\": \"node\", \"args\": [\"<path to ShaderStudio>/scripts/mcp-server.js\"] } } }\n\n\
Enable the bridge inside Settings or open ShaderStudio with ?bridge=1 when running the local dev bridge.";

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(err) = window.unminimize() {
            log::warn!("Failed to unminimize main window from tray: {err}");
        }
        if let Err(err) = window.show() {
            log::warn!("Failed to show main window from tray: {err}");
        }
        if let Err(err) = window.set_focus() {
            log::warn!("Failed to focus main window from tray: {err}");
        }
    } else {
        log::warn!("Main window not found when activating tray action");
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let open_item = MenuItem::with_id(app, "open", "Open ShaderStudio", true, None::<&str>)?;
    let mcp_item = MenuItem::with_id(app, "mcp_help", "Connect AI agent (MCP)...", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&open_item, &mcp_item, &quit_item])?;

    let _tray = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("ShaderStudio")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                focus_main_window(app);
            }
            "mcp_help" => {
                app.dialog()
                    .message(MCP_HELP)
                    .title("Connect an AI agent via MCP")
                    .kind(MessageDialogKind::Info)
                    .show(|_| {});
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { .. } = event {
                focus_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}
