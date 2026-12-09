use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID},
    AppHandle, Emitter, Manager, RunEvent, Runtime, WindowEvent,
};

pub mod ai;
pub mod cli;
pub mod commands;
pub mod error;
pub mod fs;
pub mod git;
pub mod symbols;
pub mod window;

const MENU_CLOSE_ACTIVE_ID: &str = "close-active";
const MENU_CLOSE_WINDOW_ID: &str = "close-window";
const MENU_QUIT_APP_ID: &str = "quit-app";
const MENU_NEW_WINDOW_ID: &str = "new-window";

/// The window that currently has keyboard focus, used to route `CmdOrCtrl+W`
/// and `Window -> Close Window` to exactly one window instead of broadcasting
/// them to every window.
fn focused_window<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::WebviewWindow<R>> {
    let mut windows = app.webview_windows();
    if windows.is_empty() {
        return None;
    }
    if let Some((_, window)) = windows
        .iter()
        .find(|(_, candidate)| candidate.is_focused().unwrap_or(false))
    {
        return Some(window.clone());
    }
    windows
        .remove(window::MAIN_WINDOW_LABEL)
        .or_else(|| windows.into_values().next())
}

#[tauri::command]
fn get_window_bootstrap(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> window::WindowBootstrap {
    window::registry(&app).get_bootstrap(window.label())
}

const STARTUP_RESTORE_FALLBACK_DELAY_MS: u64 = 600;
const STARTUP_RESTORE_STAGGER_DELAY_MS: u64 = 150;

fn flush_pending_restore_windows(app: &AppHandle) {
    let repos = window::registry(app).take_pending_restore_repos();
    if repos.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for repo in repos {
            tokio::time::sleep(std::time::Duration::from_millis(
                STARTUP_RESTORE_STAGGER_DELAY_MS,
            ))
            .await;
            let registry = window::registry(&app);
            if registry.is_quit_in_progress() {
                break;
            }
            if registry.find_window_by_repo(&repo).is_some() {
                continue;
            }
            if let Err(error) =
                window::spawn_window_with_persist(&app, Some(repo.clone()), None, false)
            {
                eprintln!("JetGit: cannot restore window for {repo}: {error}");
            }
        }
    });
}

fn emit_drag_hover_if_changed<R: Runtime>(window: &tauri::Window<R>, active: bool) {
    let label = window.label();
    if window
        .state::<window::WindowRegistry>()
        .set_drag_hover(label, active)
    {
        let _ = window.emit_to(
            label,
            "window:drag-hover",
            window::DragHoverPayload { active },
        );
    }
}

#[tauri::command]
fn mark_frontend_ready(app: AppHandle, window: tauri::WebviewWindow) {
    window::registry(&app).set_frontend_ready(window.label());
    if window.label() == window::MAIN_WINDOW_LABEL {
        flush_pending_restore_windows(&app);
    }
}

#[tauri::command]
async fn register_window_repo(
    app: AppHandle,
    window: tauri::WebviewWindow,
    repo_path: String,
) -> window::RegisterWindowRepoResult {
    let label = window.label().to_string();
    tokio::task::spawn_blocking(move || window::register_window_repo(&app, &label, &repo_path))
        .await
        .unwrap_or_else(|error| {
            eprintln!("JetGit: register_window_repo task failed: {error}");
            window::RegisterWindowRepoResult { redirected: false }
        })
}

#[tauri::command]
async fn open_new_window(app: AppHandle, repo_path: Option<String>) -> error::AppResult<()> {
    tokio::task::spawn_blocking(move || {
        match repo_path
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty())
        {
            Some(path) => window::open_target(
                &app,
                window::OpenTarget {
                    repo_path: std::path::PathBuf::from(path),
                    file_path: None,
                    prefer_new_window: true,
                },
            ),
            None => window::spawn_window(&app, None, None).map(|_| ()),
        }
    })
    .await
    .map_err(|error| {
        error::AppError::InvalidRequest(format!("open_new_window task failed: {error}"))
    })?
}

#[tauri::command]
fn respond_window_close(app: AppHandle, window: tauri::WebviewWindow, allow: bool) {
    window::resolve_close_response(&app, window.label(), allow);
}

#[tauri::command]
async fn get_cli_status() -> error::AppResult<cli::CliStatus> {
    tokio::task::spawn_blocking(cli::status)
        .await
        .map_err(|error| {
            error::AppError::InvalidRequest(format!("get_cli_status task failed: {error}"))
        })?
}

#[tauri::command]
async fn install_cli() -> error::AppResult<cli::CliStatus> {
    tokio::task::spawn_blocking(cli::install)
        .await
        .map_err(|error| {
            error::AppError::InvalidRequest(format!("install_cli task failed: {error}"))
        })?
}

#[tauri::command]
async fn uninstall_cli() -> error::AppResult<cli::CliStatus> {
    tokio::task::spawn_blocking(cli::uninstall)
        .await
        .map_err(|error| {
            error::AppError::InvalidRequest(format!("uninstall_cli task failed: {error}"))
        })?
}

fn build_app_menu<R: Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let pkg_info = app.package_info();
    let config = app.config();
    let about_metadata = AboutMetadata {
        name: Some(pkg_info.name.clone()),
        version: Some(pkg_info.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };

    let new_window = MenuItem::with_id(
        app,
        MENU_NEW_WINDOW_ID,
        "New Window",
        true,
        Some("CmdOrCtrl+N"),
    )?;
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
                    &new_window,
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

/// Routes menu clicks to exactly one window. `Close Tab` and `Close Window`
/// never broadcast, so a dirty buffer in another window cannot be prompted.
fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        MENU_NEW_WINDOW_ID => {
            if let Err(error) = window::spawn_window(app, None, None) {
                eprintln!("JetGit: {error}");
            }
        }
        MENU_CLOSE_ACTIVE_ID => {
            if let Some(window) = focused_window(app) {
                let _ = window.emit_to(window.label(), "menu:close-active", ());
            }
        }
        MENU_CLOSE_WINDOW_ID => {
            if let Some(window) = focused_window(app) {
                window::request_window_close(app, window.label());
            }
        }
        MENU_QUIT_APP_ID => window::request_app_quit(app),
        _ => {}
    }
}

/// Applies `windows.json` plus CLI arguments at startup.
///
/// An explicit CLI target wins: it opens in the `main` window and the restored
/// repositories fill the remaining windows, still capped at
/// [`window::MAX_RESTORED_WINDOWS`].
fn apply_startup_targets(app: &AppHandle) {
    let saved = window::load_saved_repos(app);
    let cli_target = window::parse_cli_target_args(
        std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()),
    );
    let explicit = cli_target
        .as_deref()
        .and_then(|raw| window::resolve_open_target(raw).ok());

    let mut repos: Vec<String> = Vec::new();
    let mut first_file: Option<String> = None;
    if let Some(target) = explicit {
        let repo = window::normalize_repo_path(&target.repo_path)
            .to_string_lossy()
            .into_owned();
        first_file = target.file_path.as_deref().map(window::relative_to_string);
        repos.push(repo);
    }
    for repo in saved {
        if repos.len() >= window::MAX_RESTORED_WINDOWS {
            break;
        }
        if !repos.iter().any(|existing| existing == &repo) {
            repos.push(repo);
        }
    }

    let registry = window::registry(app);
    let main_window = app.get_webview_window(window::MAIN_WINDOW_LABEL);
    if let Some(window) = main_window {
        match repos.first() {
            Some(repo) => {
                registry.register_window(
                    window::MAIN_WINDOW_LABEL,
                    Some(repo.clone()),
                    first_file.clone(),
                );
                let _ = window.set_title(&window::window_title(Some(repo)));
            }
            None => registry.register_window(window::MAIN_WINDOW_LABEL, None, None),
        }
    }
    let remaining: Vec<String> = repos.into_iter().skip(1).collect();
    if !remaining.is_empty() {
        registry.set_pending_restore_repos(remaining);
        let fallback_app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(
                STARTUP_RESTORE_FALLBACK_DELAY_MS,
            ))
            .await;
            flush_pending_restore_windows(&fallback_app);
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .menu(build_app_menu)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            let app = window.app_handle();
            let label = window.label().to_string();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let registry = window.state::<window::WindowRegistry>();
                    if registry.is_quit_in_progress() {
                        api.prevent_close();
                        if let Some(pending) = registry.current_pending_quit_window() {
                            window::focus_window(app, &pending, None);
                        }
                    } else if registry.should_intercept_window_close(&label) {
                        api.prevent_close();
                        window::ask_window(app, &label, "window");
                    } else {
                        registry.begin_window_close(&label);
                    }
                }
                WindowEvent::Destroyed => {
                    // Release the file handles and the registry slot right away.
                    // Everything is re-derived from an owned `AppHandle` so the
                    // `State` borrow does not escape this closure.
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        app.state::<commands::fs::WatcherState>().unwatch(&label).await;
                        app.state::<window::WindowRegistry>().remove_window(&label);
                        let _ = tokio::task::spawn_blocking(move || {
                            let _ = app
                                .state::<window::WindowRegistry>()
                                .save_persisted_repos_if_non_empty();
                        })
                        .await;
                    });
                }
                WindowEvent::DragDrop(tauri::DragDropEvent::Enter { .. })
                | WindowEvent::DragDrop(tauri::DragDropEvent::Over { .. }) => {
                    emit_drag_hover_if_changed(window, true);
                }
                WindowEvent::DragDrop(tauri::DragDropEvent::Leave) => {
                    emit_drag_hover_if_changed(window, false);
                }
                WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                    emit_drag_hover_if_changed(window, false);
                    let webview = window.get_webview_window(window.label());
                    if let (Some(path), Some(webview)) = (paths.first(), webview) {
                        if let Err(error) = window::handle_dropped_path(app, &webview, path) {
                            eprintln!("JetGit: cannot open dropped path: {error}");
                        }
                    }
                }
                _ => {}
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_path = app
                .path()
                .app_config_dir()
                .map(|dir| dir.join(window::PERSISTED_WINDOWS_FILE))
                .unwrap_or_else(|_| std::path::PathBuf::from(window::PERSISTED_WINDOWS_FILE));
            let ai_config_path = app
                .path()
                .app_config_dir()
                .map(|dir| dir.join("ai-config.json"))
                .unwrap_or_else(|_| std::path::PathBuf::from("ai-config.json"));
            app.manage(window::WindowRegistry::new(config_path));
            app.manage(commands::fs::WatcherState::default());
            app.manage(ai::AiState::new(ai_config_path));
            apply_startup_targets(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_window_bootstrap,
            mark_frontend_ready,
            register_window_repo,
            open_new_window,
            respond_window_close,
            get_cli_status,
            install_cli,
            uninstall_cli,
            commands::fs::list_directory,
            commands::fs::create_entry,
            commands::fs::rename_entry,
            commands::fs::delete_entry,
            commands::fs::reveal_in_finder,
            commands::fs::read_text_file,
            commands::fs::stat_repo_paths,
            commands::fs::read_repo_image,
            commands::fs::open_external_url,
            commands::fs::write_text_file,
            commands::fs::watch_repo,
            commands::fs::list_repo_files,
            commands::fs::search_in_files,
            commands::fs::prepare_symbol_index,
            commands::fs::get_symbol_index_status,
            commands::fs::goto_definition,
            commands::fs::get_file_symbols,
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
            commands::ai::ai_get_config,
            commands::ai::ai_upsert_profile,
            commands::ai::ai_delete_profile,
            commands::ai::ai_update_preferences,
            commands::ai::ai_test_profile,
            commands::ai::ai_list_models,
            commands::ai::ai_compute_diff_hash,
            commands::ai::ai_generate_commit,
            commands::ai::ai_review_changes,
            commands::ai::ai_review_chat,
            commands::ai::ai_cancel_request,
        ])
        .build(tauri::generate_context!())
        .expect("error while building JetGit");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            let registry = app_handle.state::<window::WindowRegistry>();
            if registry.should_prevent_exit_on_macos() {
                // macOS keeps the process in the Dock after the last window
                // closes; only an explicit quit may end it.
                #[cfg(target_os = "macos")]
                if code.is_none() {
                    api.prevent_exit();
                    return;
                }
            }
            // Any window that still has to confirm keeps the exit pending; the
            // registry asks them one at a time.
            if let Some(label) = registry.begin_app_quit() {
                api.prevent_exit();
                window::ask_window(app_handle, &label, "quit");
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                let repos = window::load_saved_repos(app_handle);
                match repos.first() {
                    Some(repo) => {
                        if let Err(error) =
                            window::spawn_window(app_handle, Some(repo.clone()), None)
                        {
                            eprintln!("JetGit: cannot reopen window: {error}");
                        }
                    }
                    None => {
                        if let Err(error) = window::spawn_window(app_handle, None, None) {
                            eprintln!("JetGit: cannot open window: {error}");
                        }
                    }
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let urls: Vec<String> = urls.iter().map(|url| url.to_string()).collect();
            if let Err(error) = window::handle_opened_urls(app_handle, &urls) {
                eprintln!("JetGit: cannot open {urls:?}: {error}");
            }
        }
        _ => {}
    });
}
