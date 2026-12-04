use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID},
    Emitter, Manager, RunEvent, WindowEvent,
};

pub mod commands;
pub mod error;
pub mod fs;
pub mod git;

const MENU_CLOSE_ACTIVE_ID: &str = "close-active";
const MENU_CLOSE_WINDOW_ID: &str = "close-window";
const MENU_QUIT_APP_ID: &str = "quit-app";

#[derive(Default)]
struct CloseGuardState {
    frontend_ready: AtomicBool,
    allow_close: AtomicBool,
}

impl CloseGuardState {
    fn should_intercept(&self) -> bool {
        self.frontend_ready.load(Ordering::SeqCst) && !self.allow_close.load(Ordering::SeqCst)
    }
}

#[tauri::command]
fn mark_frontend_ready(state: tauri::State<'_, CloseGuardState>) {
    state.frontend_ready.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn confirm_app_close(app: tauri::AppHandle, state: tauri::State<'_, CloseGuardState>) {
    state.allow_close.store(true, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.close();
    } else {
        app.exit(0);
    }
}

fn build_app_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let pkg_info = app.package_info();
    let config = app.config();
    let about_metadata = AboutMetadata {
        name: Some(pkg_info.name.clone()),
        version: Some(pkg_info.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };

    let close_active = MenuItem::with_id(
        app,
        MENU_CLOSE_ACTIVE_ID,
        "Close Tab",
        true,
        Some("CmdOrCtrl+W"),
    )?;
    let close_window = MenuItem::with_id(
        app,
        MENU_CLOSE_WINDOW_ID,
        "Close Window",
        true,
        None::<&str>,
    )?;
    #[cfg(target_os = "macos")]
    let quit_label = format!("Quit {}", pkg_info.name);
    #[cfg(not(target_os = "macos"))]
    let quit_label = "Quit".to_string();
    let quit_app = MenuItem::with_id(
        app,
        MENU_QUIT_APP_ID,
        quit_label,
        true,
        Some("CmdOrCtrl+Q"),
    )?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::separator(app)?,
            &close_window,
        ],
    )?;

    let help_menu = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "Help",
        true,
        &[
            #[cfg(not(target_os = "macos"))]
            &PredefinedMenuItem::about(app, None, Some(about_metadata.clone()))?,
        ],
    )?;

    Menu::with_items(
        app,
        &[
            #[cfg(target_os = "macos")]
            &Submenu::with_items(
                app,
                pkg_info.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about_metadata))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &quit_app,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &close_active,
                    #[cfg(not(target_os = "macos"))]
                    &quit_app,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            #[cfg(target_os = "macos")]
            &Submenu::with_items(
                app,
                "View",
                true,
                &[&PredefinedMenuItem::fullscreen(app, None)?],
            )?,
            &window_menu,
            &help_menu,
        ],
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .menu(build_app_menu)
        .on_menu_event(|app, event| {
            let id = event.id();
            if id == MENU_CLOSE_ACTIVE_ID {
                let _ = app.emit("menu:close-active", ());
            } else if id == MENU_CLOSE_WINDOW_ID || id == MENU_QUIT_APP_ID {
                let guard = app.state::<CloseGuardState>();
                if guard.should_intercept() {
                    let _ = app.emit("app:close-requested", ());
                } else if id == MENU_QUIT_APP_ID {
                    app.exit(0);
                } else if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let guard = window.state::<CloseGuardState>();
                    if guard.should_intercept() {
                        api.prevent_close();
                        let _ = window.app_handle().emit("app:close-requested", ());
                    }
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(CloseGuardState::default())
        .manage(commands::fs::WatcherState::default())
        .invoke_handler(tauri::generate_handler![
            mark_frontend_ready,
            confirm_app_close,
            commands::fs::list_directory,
            commands::fs::create_entry,
            commands::fs::rename_entry,
            commands::fs::delete_entry,
            commands::fs::reveal_in_finder,
            commands::fs::read_text_file,
            commands::fs::write_text_file,
            commands::fs::watch_repo,
            commands::fs::list_repo_files,
            commands::fs::search_in_files,
            commands::git::get_git_version,
            commands::git::set_git_executable,
            commands::git::get_status,
            commands::git::init_repo,
            commands::git::get_working_diff,
            commands::git::get_commit_diff,
            commands::git::compare_refs,
            commands::git::get_range_diff,
            commands::git::rollback_file,
            commands::git::rollback_hunk,
            commands::git::execute_commit,
            commands::git::get_last_commit_message,
            commands::git::list_branches,
            commands::git::checkout_branch,
            commands::git::create_branch,
            commands::git::delete_branch,
            commands::git::merge_branch,
            commands::git::abort_operation,
            commands::git::cherry_pick,
            commands::git::revert_commit,
            commands::git::reset_to_commit,
            commands::git::rebase_branch,
            commands::git::continue_rebase,
            commands::git::list_tags,
            commands::git::create_tag,
            commands::git::delete_tag,
            commands::git::push_tag,
            commands::git::list_stashes,
            commands::git::create_stash,
            commands::git::apply_stash,
            commands::git::drop_stash,
            commands::git::get_stash_detail,
            commands::git::get_stash_diff,
            commands::git::git_fetch,
            commands::git::git_pull,
            commands::git::list_remotes,
            commands::git::get_push_preview,
            commands::git::git_push,
            commands::git::get_log_page,
            commands::git::get_file_blame,
            commands::git::get_commit_detail,
            commands::git::get_commit_files,
            commands::git::get_recent_commit_messages,
            commands::git::get_merge_conflict,
            commands::git::apply_merge_resolution,
            commands::git::add_to_gitignore,
        ])
        .build(tauri::generate_context!())
        .expect("error while building JetGit");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let guard = app_handle.state::<CloseGuardState>();
            if guard.should_intercept() {
                api.prevent_exit();
                let _ = app_handle.emit("app:close-requested", ());
            }
        }
    });
}
