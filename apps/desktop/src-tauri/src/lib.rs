//! Atlas desktop — the Tauri shell.
//!
//! Thin by design. The assistant's intelligence lives in `@atlas/engine`, which
//! is platform-agnostic TypeScript; this crate exists to give that engine hands
//! (the commands in `platform.rs`) and a body (a window that appears the
//! instant you ask for it).
//!
//! The one genuinely native idea here is summoning. An assistant you have to go
//! and find is a program; one that arrives on a keystroke, over whatever you
//! were doing, is an assistant. That is what the global shortcut and the
//! hide-on-blur behaviour below are for.

mod allowed_folders;
mod consent;
mod protected_paths;
mod provider_bindings;
#[cfg(windows)]
mod audio;
#[cfg(windows)]
mod cloud_intelligence;
mod diagnostics;
mod redact;
mod stats;
mod usage;
mod knowledge_signature;
mod knowledge;
mod knowledge_live;
mod tokens;
mod calibration;
mod terminal;
mod changes;
mod cloud_safety;
#[cfg(windows)]
mod devtools;
mod disk_usage;
#[cfg(windows)]
mod environment;
#[cfg(windows)]
mod halt;
mod intelligence;
mod nova_launcher;
#[cfg(windows)]
mod net;
#[cfg(windows)]
mod listen;
#[cfg(windows)]
mod os;
#[cfg(windows)]
mod system_controls;
#[cfg(windows)]
mod settings_controls;
#[cfg(windows)]
mod ping;
#[cfg(windows)]
mod catalog_system;
#[cfg(windows)]
mod pc_health;
#[cfg(windows)]
mod catalog_make;
#[cfg(windows)]
mod cleanup;
#[cfg(windows)]
mod display_audio;
#[cfg(windows)]
mod shell_tools;
#[cfg(windows)]
mod media_tools;
#[cfg(windows)]
mod apps_tools;
#[cfg(windows)]
mod alert_sound;
mod file_tools;
mod catalog_files;
mod platform;
mod powershell;
mod engines;
#[cfg(windows)]
pub mod full_access;
#[cfg(windows)]
mod secrets;
#[cfg(windows)]
mod services;
#[cfg(windows)]
mod input;
#[cfg(windows)]
mod input_guard;
#[cfg(windows)]
mod procinfo;
#[cfg(windows)]
mod elevation;
#[cfg(windows)]
mod uia;
#[cfg(windows)]
mod agent_cursor;
mod takeoff;
#[cfg(windows)]
mod screen;
#[cfg(windows)]
mod compat;
#[cfg(windows)]
mod kokoro;
#[cfg(windows)]
mod speech;
mod speech_engine;
mod windows_voice;
#[cfg(test)]
mod authz_inventory;
mod storage;
#[cfg(windows)]
mod startup;
#[cfg(windows)]
mod searxng;
mod web;
#[cfg(windows)]
mod window;
#[cfg(windows)]
pub mod updater;
mod update_signature;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, WindowEvent,
};
use storage::StorageState;
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

/// Bring Atlas to the front, focused and ready to type into.
fn summon(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        // The renderer focuses the input itself — it knows whether a
        // conversation is already in progress and where the caret belongs.
        let _ = window.emit("atlas://summoned", ());
    }
}

fn dismiss(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

#[tauri::command]
fn show_window(app: tauri::AppHandle) {
    summon(&app);
}

#[tauri::command]
fn hide_window(app: tauri::AppHandle) {
    dismiss(&app);
}

#[tauri::command]
fn toggle_window(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        match window.is_visible() {
            Ok(true) => dismiss(&app),
            _ => summon(&app),
        }
    }
}

/// What this build of Atlas can actually do.
///
/// Reported rather than inferred, so the engine hides skills it cannot run
/// instead of offering them and failing. The desktop build has everything; the
/// browser build answers this very differently.
///
/// `speech` and `listening` are the conditional entries: each is reported only
/// when its engine and model are really on disk. Capability absence is data
/// here, not an exception — the registry hides skills whose capabilities are
/// missing, so a build without the voice files is honestly quieter, and one
/// without the listening files honestly deaf, rather than subtly broken.
#[tauri::command]
fn capabilities(app: tauri::AppHandle) -> Vec<&'static str> {
    let mut names = vec![
        "files",
        "fs",
        "apps",
        "system",
        "processes",
        "audio-devices",
        "clipboard",
        "notifications",
        "os",
        "windows",
        "window-control",
        "input",
        "ui-automation",
        "screen",
        "network",
        "services",
        "environment",
        "storage",
        "devtools",
    ];
    if speech::available(&app) {
        names.push("speech");
    }
    if listen::available(&app) {
        names.push("listening");
    }
    names
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// How many times (two seconds apart) Atlas retries a summon key that was taken at startup.
const SUMMON_KEY_RETRIES: u32 = 30;

/// Whether the summon key could be reserved: `None` when it could, otherwise a
/// sentence saying why not.
struct SummonKeyStatus(std::sync::Mutex<Option<String>>);

/// Ctrl+Space is Atlas's summon key. When it is taken, this is what the person
/// is told - not the library's error text.
fn summon_key_problem(error: &str) -> String {
    if error.to_ascii_lowercase().contains("already registered") {
        "Ctrl+Space is being used by another program, so Atlas couldn't reserve it as its summon key. Atlas is running - open it from the tray icon.".to_string()
    } else {
        format!(
            "Atlas couldn't reserve Ctrl+Space as its summon key ({error}). Atlas is running - open it from the tray icon."
        )
    }
}

/// Read by Settings, so a summon key that isn't working is explained instead of
/// silently not responding.
#[tauri::command]
fn summon_key_status(state: tauri::State<SummonKeyStatus>) -> Option<String> {
    state.0.lock().ok().and_then(|s| s.clone())
}

pub fn run() {
    // Before anything else: how did the last update end, and is this a new
    // version that has failed to come up? See updater.rs.
    #[cfg(windows)]
    updater::startup();

    // Ctrl+Space: the summon key. Chosen because it is almost universally free
    // and is already muscle memory for "bring up the thing that helps me".
    let summon_shortcut = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);

    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        // Only ever opened by a person clicking "+" in the composer, and
        // only the open half is granted — Atlas cannot put up a save dialog,
        // and cannot open this one unprompted.
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    // Fire on press only; without this the key repeats toggle
                    // the window on the way down *and* the way up.
                    if event.state() == ShortcutState::Pressed && shortcut == &summon_shortcut {
                        if let Some(window) = app.get_webview_window("main") {
                            match window.is_visible() {
                                Ok(true) => dismiss(app),
                                _ => summon(app),
                            }
                        }
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            capabilities,
            updater::updater_fetch_manifest,
            updater::updater_download,
            updater::updater_cancel,
            updater::updater_verify,
            updater::updater_install,
            updater::updater_restart,
            updater::updater_startup_status,
            updater::updater_confirm_launch,
            halt::halt_now,
            halt::halt_status,
            halt::halt_set_working,
            halt::halt_reset,
            halt::set_halt_shortcut,
            show_window,
            hide_window,
            toggle_window,
            takeoff::open_takeoff,
            takeoff::close_takeoff,
            platform::search_files,
            platform::open_path,
            platform::reveal_path,
            platform::open_url,
            platform::open_url_with_app,
            platform::system_info,
            platform::running_processes,
            audio::audio_devices,
            platform::list_apps,
            platform::launch_app,
            platform::create_file,
            platform::create_folder,
            platform::rename_path,
            platform::move_path,
            platform::move_path_to,
            platform::copy_path,
            platform::delete_path,
            platform::read_text_file,
            platform::open_system_tool,
            platform::path_info,
            platform::probe_path,
            platform::append_file,
            platform::list_dir,
            platform::known_folder,
            os::lock_workstation,
            os::power_action,
            os::media_key,
            os::set_volume,
            os::toggle_mute,
            os::display_off,
            os::empty_recycle_bin,
            system_controls::power_states,
            system_controls::sleep_pc,
            system_controls::schedule_shutdown,
            system_controls::cancel_shutdown,
            system_controls::volume_state,
            system_controls::volume_set,
            system_controls::mic_state,
            system_controls::mic_set,
            system_controls::theme_get,
            system_controls::theme_set,
            settings_controls::set_wallpaper,
            settings_controls::mouse_speed,
            settings_controls::set_mouse_speed,
            settings_controls::explorer_options,
            settings_controls::set_explorer_option,
            settings_controls::restart_explorer,
            settings_controls::do_not_disturb,
            settings_controls::set_do_not_disturb,
            settings_controls::radios,
            settings_controls::set_radio,
            settings_controls::now_playing,
            settings_controls::set_shuffle,
            ping::ping_host,
            cleanup::cleanup_scan,
            cleanup::cleanup_clean,
            catalog_make::duplicate_path,
            catalog_make::create_shortcut,
            catalog_make::create_url_shortcut,
            catalog_system::dns_lookup,
            catalog_system::trace_route,
            catalog_system::process_details,
            catalog_system::firmware_info,
            catalog_system::security_status,
            catalog_system::defender_scan,
            catalog_system::tool_versions,
            pc_health::live_metrics,
            pc_health::gpu_live,
            pc_health::network_usage,
            pc_health::recent_errors,
            pc_health::installed_software,
            pc_health::driver_list,
            pc_health::verify_file,
            pc_health::registry_read,
            pc_health::document_text,
            shell_tools::recycle_bin_list,
            shell_tools::recycle_bin_restore,
            shell_tools::startup_apps,
            shell_tools::set_startup_app,
            shell_tools::open_settings_page,
            shell_tools::printers,
            shell_tools::set_default_printer,
            shell_tools::print_file,
            shell_tools::speed_test,
            shell_tools::flush_dns,
            shell_tools::hardware_specs,
            input::hold_key,
            display_audio::brightness_get,
            display_audio::brightness_set,
            display_audio::app_volumes,
            display_audio::set_app_volume,
            display_audio::power_plan,
            display_audio::set_power_plan,
            display_audio::project_display,
            file_tools::zip_path,
            file_tools::unzip_path,
            file_tools::find_duplicates,
            file_tools::compare_files,
            file_tools::recent_changes,
            file_tools::file_attributes,
            file_tools::set_file_attributes,
            catalog_files::file_hash,
            catalog_files::list_archive,
            catalog_files::find_files,
            catalog_files::compare_folders,
            speech::speech_voices,
            speech::synthesize_speech,
            speech_engine::speech_engines,
            kokoro::kokoro_status,
            kokoro::kokoro_voices,
            kokoro::kokoro_warm,
            kokoro::kokoro_unload,
            listen::transcribe_speech,
            net::network_adapters,
            net::wifi_status,
            net::wifi_networks,
            net::network_reachable,
            services::list_services,
            services::service_detail,
            services::service_control,
            environment::list_environment_variables,
            environment::set_environment_variable,
            environment::delete_environment_variable,
            disk_usage::folder_size,
            disk_usage::largest_files,
            disk_usage::largest_subfolders,
            window::list_windows,
            window::active_window,
            window::focus_window,
            window::minimize_window,
            window::set_window_topmost,
            window::maximize_window,
            window::restore_window,
            window::set_window_bounds,
            window::close_window,
            window::end_process,
            input::move_mouse,
            input::cursor_position,
            input::mouse_click,
            input::mouse_scroll,
            input::mouse_drag,
            input::press_key,
            input::hotkey,
            input::type_text,
            input_guard::input_probe,
            summon_key_status,
            elevation::elevation_status,
            elevation::elevation_prepare,
            elevation::elevation_run,
            elevation::elevation_cancel,
            uia::uia_tree,
            uia::uia_focused_element,
            uia::uia_invoke,
            uia::uia_set_expanded,
            uia::uia_set_value,
            uia::uia_focus,
            uia::uia_capabilities,
            uia::uia_append_value,
            uia::uia_scroll,
            screen::capture_window,
            screen::capture_screen,
            screen::capture_display,
            screen::list_displays,
            compat::windows_compatibility,
            diagnostics::log_diagnostic,
            diagnostics::read_diagnostics,
            web::web_search,
            web::web_search_with,
            web::web_search_provider_ready,
            searxng::searxng_config,
            searxng::searxng_configure,
            searxng::searxng_test,
            web::fetch_page,
            web::fetch_doc_page,
            intelligence::ask_local_model_stream,
            intelligence::local_models_installed,
            intelligence::local_model_info,
            intelligence::ask_nova_intelligence_stream,
            intelligence::nova_intelligence_reachable,
            nova_launcher::nova_intelligence_locate,
            nova_launcher::nova_intelligence_start,
            nova_launcher::nova_intelligence_launch_state,
            nova_launcher::nova_intelligence_stop,
            storage::storage_get,
            storage::storage_set,
            storage::storage_remove,
            allowed_folders::allowed_folders,
            allowed_folders::add_allowed_folder,
            allowed_folders::remove_allowed_folder,
            devtools::detect_project,
            devtools::dir_tree,
            devtools::code_search,
            devtools::git_status,
            devtools::git_diff,
            devtools::git_log,
            devtools::git_add,
            devtools::git_commit,
            devtools::git_branches,
            devtools::git_checkout,
            devtools::git_pull,
            devtools::git_push,
            devtools::git_stash,
            devtools::git_more,
            devtools::open_project_terminal,
            devtools::scaffold_project,
            devtools::deploy_project,
            media_tools::compress_video,
            alert_sound::play_alert_sound,
            apps_tools::winget_search,
            apps_tools::winget_install,
            apps_tools::winget_uninstall,
            apps_tools::winget_upgrade,
            apps_tools::winget_upgrades,
            media_tools::convert_media,
            media_tools::resize_image,
            media_tools::media_info,
            media_tools::edit_media,
            devtools::open_project_editor,
            devtools::run_devtool,
            powershell::run_powershell,
            powershell::run_command,
            full_access::full_access_status,
            full_access::full_access_set,
            full_access::full_access_check,
            full_access::full_access_run,
            engines::game_engines,
            engines::plugin_manifests,
            engines::open_plugins_folder,
            devtools::install_dependency,
            devtools::write_text_file,
            devtools::patch_text_file,
            secrets::save_secret,
            secrets::has_secret,
            secrets::delete_secret,
            secrets::account_session_get,
            secrets::account_session_set,
            secrets::account_session_clear,
            cloud_intelligence::ask_cloud_provider,
            cloud_intelligence::test_cloud_provider,
            provider_bindings::provider_binding,
            provider_bindings::provider_bind,
            provider_bindings::provider_add,
            provider_bindings::provider_list,
            provider_bindings::provider_update,
            provider_bindings::provider_resume,
            provider_bindings::provider_set_caps,
            provider_bindings::provider_set_prices,
            stats::stats_summary,
            stats::stats_record,
            stats::stats_touch,
            changes::change_record,
            changes::change_get,
            changes::change_list,
            changes::change_keep,
            changes::change_revert,
            changes::change_edit,
            terminal::terminal_open,
            terminal::terminal_read,
            terminal::terminal_list,
            terminal::terminal_screen,
            terminal::dev_tools_probe,
            stats::stats_info,
            stats::stats_reset,
            knowledge::knowledge_status,
            knowledge_live::knowledge_live_fetch,
            knowledge::knowledge_pack,
            knowledge::knowledge_check_now,
            knowledge::knowledge_set_auto_refresh,
            knowledge::knowledge_set_live_lookups,
            calibration::calibration_status,
            calibration::calibration_reset,
            provider_bindings::provider_unbind,
            startup::startup_status,
            startup::set_startup,
            startup::set_quit_on_close,
        ])
        .manage(StorageState(std::sync::Mutex::new(())))
        .setup(move |app| {
            // The summon key is a convenience, never a requirement. Another
            // program can already hold Ctrl+Space (it is a popular choice), and
            // that used to abort startup with "HotKey already registered" - which
            // is how 1.0.5 failed to launch after an update and was rolled back.
            // Now Atlas comes up anyway, is reachable from its tray icon, and says
            // so in Settings.
            let summon_problem = match app.global_shortcut().register(summon_shortcut) {
                Ok(()) => None,
                Err(err) => {
                    let note = summon_key_problem(&err.to_string());
                    diagnostics::record("startup", &note);
                    // A key that is held for a moment - the previous copy of
                    // Atlas still closing during an update, say - frees up on its
                    // own. Keep trying for a little while and pick it up when it
                    // does, rather than staying without it until the next launch.
                    let retry = app.handle().clone();
                    std::thread::spawn(move || {
                        for _ in 0..SUMMON_KEY_RETRIES {
                            std::thread::sleep(std::time::Duration::from_secs(2));
                            if retry.global_shortcut().register(summon_shortcut).is_ok() {
                                if let Ok(mut status) = retry.state::<SummonKeyStatus>().0.lock() {
                                    *status = None;
                                }
                                diagnostics::record("startup", "Ctrl+Space became free and is now reserved.");
                                return;
                            }
                        }
                    });
                    Some(note)
                }
            };
            app.manage(SummonKeyStatus(std::sync::Mutex::new(summon_problem)));

            // Seed the allowed-folders list from whatever was saved last time
            // — before any file command can run, since every one of them
            // checks it. A fresh install has nothing saved yet and keeps the
            // built-in default (%USERPROFILE% alone, today's exact reach).
            let handle = app.handle().clone();
            let saved: Option<Vec<String>> = storage::get_trusted(&handle, allowed_folders::STORAGE_KEY)
            .and_then(|v| serde_json::from_value(v).ok());
            // The emergency stop, before anything else that can act. Its own
            // thread and its own hotkey registration — see halt.rs for why it
            // must not share the event loop with the summon key below.
            let saved_stop_key: Option<String> = storage::get_trusted(&handle, halt::SHORTCUT_STORAGE_KEY)
            .and_then(|v| v.as_str().map(str::to_string));
            halt::start(handle.clone(), saved_stop_key);

            // The SearXNG address, if one was saved. Held in memory from here on; a search
            // never takes an address from the renderer.
            searxng::init(
                storage::get_trusted(&handle, searxng::STORAGE_KEY),
            );

            // Full access: the saved switch, read once. Only `full_access_set` changes it.
            full_access::init(storage::get_trusted(&handle, full_access::STORAGE_KEY));

            // Where each cloud provider's key may be sent, and the provider list itself. Providers
            // set up before this existed are migrated once, with a backup and a check.
            provider_bindings::init(&handle);
            // A sign-in session left in storage.json by an earlier version moves to Credential
            // Manager now, not whenever the account page is first opened.
            secrets::adopt_legacy_session(&handle);
            // Counting starts here: local file, no network, no account (stats.rs).
            stats::init(&handle);
            knowledge::init(&handle);
            // Checkpoints for file edits, in Atlas's own folder (changes.rs).
            changes::init(&handle);

            let dropped = allowed_folders::init(saved);
            if !dropped.is_empty() {
                diagnostics::log_diagnostic(
                    "allowed_folders".to_string(),
                    format!("dropped at startup (no longer resolve to a real folder): {dropped:?}"),
                );
            }

            // A tray icon, because an assistant that only exists while its
            // window is open isn't resident — it's just an app you closed.
            let show = MenuItem::with_id(app, "show", "Open Atlas", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("Atlas — Ctrl+Space")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => summon(app),
                    "quit" => {
                        stats::flush();
                        app.exit(0)
                    }
                    _ => {}
                })
                .build(app)?;

            // Started by the Windows startup entry (or given --background): stay out of sight. Atlas is then
            // reachable from the tray icon and Ctrl+Space, like any other time its window is put away.
            if startup::started_in_background() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window puts Atlas away rather than quitting it. The
            // engine keeps its memory and the summon key keeps working, which
            // is what "resident" means in practice.
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Unless the person chose "closing the window quits Atlas" (Settings → General).
                if startup::quit_on_close() {
                    stats::flush();
                    window.app_handle().exit(0);
                } else {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Atlas");
}

use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri::Emitter;

#[cfg(test)]
mod summon_key_tests {
    use super::*;

    #[test]
    fn a_taken_summon_key_is_explained_in_plain_words_and_points_at_the_tray() {
        let note = summon_key_problem("HotKey already registered: HotKey { mods: Modifiers(CONTROL), key: Space }");
        assert!(note.contains("another program"), "{note}");
        assert!(note.contains("tray icon"), "{note}");
        assert!(!note.contains("HotKey {"), "the library's error text is not shown: {note}");
    }

    #[test]
    fn any_other_failure_still_says_atlas_is_running() {
        let note = summon_key_problem("the operating system said no");
        assert!(note.contains("the operating system said no"));
        assert!(note.contains("Atlas is running"));
    }

    /// 1.0.5 failed to launch after an update because this line used `?`: another
    /// program owned Ctrl+Space, setup returned the error, and Tauri panicked. The
    /// behaviour is checked for real (a second process holds the key, the app must
    /// stay up); this pins the shape so the `?` cannot quietly come back.
    #[test]
    fn registering_the_summon_key_can_never_abort_startup() {
        let source = include_str!("lib.rs");
        let setup = &source[source.find(".setup(move |app|").expect("setup hook")..];
        let register = setup.find("register(summon_shortcut)").expect("registration");
        let after = &setup[register..register + 80];
        assert!(!after.contains(")?"), "the summon key registration propagates its error again: {after}");
        assert!(setup[..register].contains("let summon_problem = match"), "its result is handled, not returned");
    }
}
