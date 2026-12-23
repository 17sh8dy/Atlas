//! Atlas Takeoff: a second, compact window that flies a task.
//!
//! Takeoff has no engine of its own. It is a face for the main window's engine (events in
//! `apps/web/src/takeoff/`), so every setting, the stop key and Full access apply to it exactly as
//! they do in the main window. This file only makes and closes the window.

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "takeoff";

/// Open Takeoff, or bring it forward if it already exists.
///
/// `async` is required: building a window inside a synchronous command deadlocks on Windows (the whole app
/// stops answering).
#[tauri::command]
pub async fn open_takeoff(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Atlas Takeoff")
        .inner_size(420.0, 600.0)
        .min_inner_size(340.0, 360.0)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .resizable(true)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    // Top-right of the monitor it opens on, out of the way of whatever is being worked on.
    if let Ok(Some(monitor)) = window.current_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size();
        let pos = monitor.position();
        let width = (420.0 * scale) as i32;
        let x = pos.x + size.width as i32 - width - (24.0 * scale) as i32;
        let y = pos.y + (64.0 * scale) as i32;
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Close Takeoff. The main window is untouched.
#[tauri::command]
pub fn close_takeoff(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}
