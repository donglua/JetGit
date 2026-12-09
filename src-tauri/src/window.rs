//! Multi-window registry, open-target resolution, and close/quit coordination.
//!
//! Everything in this module is platform agnostic and free of Tauri types so the
//! open pipeline, the close/quit state machine and the `windows.json` session
//! store can be unit tested without a `WebviewWindow`. The thin Tauri
//! integration (`spawn_window`, `open_target`, drag/drop event handling) builds
//! on top of these primitives.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Upper bound of repository windows restored from `windows.json` on startup.
pub const MAX_RESTORED_WINDOWS: usize = 3;

/// File name of the persisted window session inside the app config directory.
pub const PERSISTED_WINDOWS_FILE: &str = "windows.json";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBootstrap {
    pub label: String,
    pub initial_repo: Option<String>,
    pub initial_file: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterWindowRepoResult {
    pub redirected: bool,
}

/// Result of resolving a CLI / Finder / drag-and-drop path into a workspace.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenTarget {
    /// Repository root (normalized, may not exist for brand new folders).
    pub repo_path: PathBuf,
    /// Repository-relative file to open once the workspace is ready.
    pub file_path: Option<PathBuf>,
    /// `true` when the caller should prefer a fresh window over reusing the
    /// focused one (drag/drop of a folder into an occupied window).
    pub prefer_new_window: bool,
}

/// Shape of `app_config_dir()/windows.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWindows {
    pub open_repos: Vec<String>,
}

/// What the caller of the close/quit state machine should do next.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloseDecision {
    /// Close exactly this window; `allow_close` has already been set for it.
    CloseWindow(String),
    /// Nothing to do yet: either a close confirmation is pending in the
    /// frontend, or an in-progress quit was just aborted by a window saying no.
    Wait,
    /// Quit coordination continues: ask this window for confirmation next.
    AskNextWindow(String),
    /// Every window agreed to quit; the caller persists sessions and exits.
    ExitApp,
}

#[derive(Debug, Clone, Default)]
struct WindowEntry {
    repo_path: Option<String>,
    pending_open_file: Option<String>,
    frontend_ready: bool,
    allow_close: bool,
    drag_hover: bool,
}

struct RegistryInner {
    windows: HashMap<String, WindowEntry>,
    window_order: Vec<String>,
    quit_in_progress: bool,
    pending_quit_windows: Vec<String>,
    pending_restore_repos: Vec<String>,
    next_seq: u64,
    config_path: PathBuf,
}

pub struct WindowRegistry {
    inner: Mutex<RegistryInner>,
    persist_lock: Mutex<()>,
}

fn lock_mutex<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn raw_open_repos(inner: &RegistryInner) -> Vec<String> {
    inner
        .window_order
        .iter()
        .filter_map(|label| inner.windows.get(label)?.repo_path.clone())
        .collect()
}

fn entry_mut<'a>(inner: &'a mut RegistryInner, label: &str) -> &'a mut WindowEntry {
    if !inner.windows.contains_key(label) {
        inner.window_order.push(label.to_string());
        inner
            .windows
            .insert(label.to_string(), WindowEntry::default());
    }
    inner
        .windows
        .get_mut(label)
        .expect("window entry inserted above")
}

/// Normalizes an optional repository path coming from the frontend.
fn normalize_repo_string(repo_path: Option<String>) -> Option<String> {
    repo_path.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        Some(path_to_string(&normalize_repo_path(Path::new(trimmed))))
    })
}

fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Joins a repository-relative path back into its `/`-separated form.
fn relative_string(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            Component::ParentDir => Some("..".to_string()),
            Component::CurDir => None,
            Component::RootDir | Component::Prefix(_) => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Lexically normalizes `path`: drops redundant separators, `.` segments and
/// `..` segments that stay inside the path, without touching the filesystem.
///
/// Absolute paths stay absolute (a leading `..` is clamped at the root) and
/// relative paths keep a leading `..` that would escape them. The path does not
/// need to exist, so this is safe for fake test paths.
pub fn normalize_repo_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() && !path.is_absolute() {
                    normalized.push("..");
                }
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    if normalized.as_os_str().is_empty() {
        // `""` or a path made only of `.`/separators: keep it relative.
        if path.is_absolute() {
            return PathBuf::from(std::path::MAIN_SEPARATOR.to_string());
        }
        return PathBuf::from(".");
    }
    normalized
}

/// Finds the closest ancestor of `start` (including `start` itself) that holds
/// a `.git` entry, which may be a directory (regular clone) or a file
/// (worktree / submodule).
fn find_git_root(start: &Path) -> Option<PathBuf> {
    let mut cursor = Some(start);
    while let Some(current) = cursor {
        if current.join(".git").exists() {
            return Some(current.to_path_buf());
        }
        cursor = current.parent();
    }
    None
}

pub fn resolve_open_target(path: &Path) -> AppResult<OpenTarget> {
    let normalized = normalize_repo_path(path);
    let metadata = std::fs::metadata(&normalized).map_err(|error| {
        AppError::InvalidRequest(format!(
            "Cannot open {}: {error}",
            path_to_string(&normalized)
        ))
    })?;

    if metadata.is_dir() {
        return Ok(OpenTarget {
            repo_path: normalized,
            file_path: None,
            prefer_new_window: false,
        });
    }

    let parent = normalized.parent().map(Path::to_path_buf).ok_or_else(|| {
        AppError::InvalidRequest(format!(
            "Cannot open {}: file has no parent directory",
            path_to_string(&normalized)
        ))
    })?;
    let file_name = normalized
        .file_name()
        .map(PathBuf::from)
        .ok_or_else(|| {
            AppError::InvalidRequest(format!(
                "Cannot open {}: file has no name",
                path_to_string(&normalized)
            ))
        })?;

    if let Some(root) = find_git_root(&parent) {
        let root = normalize_repo_path(&root);
        let relative = normalized
            .strip_prefix(&root)
            .map(Path::to_path_buf)
            .unwrap_or(file_name);
        return Ok(OpenTarget {
            repo_path: root,
            file_path: Some(relative),
            prefer_new_window: false,
        });
    }

    Ok(OpenTarget {
        repo_path: parent,
        file_path: Some(file_name),
        prefer_new_window: false,
    })
}

pub fn dedupe_persisted_repos(repos: &[String]) -> Vec<String> {
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut deduped: Vec<String> = Vec::new();
    for repo in repos {
        let trimmed = repo.trim();
        if trimmed.is_empty() {
            continue;
        }
        let normalized = normalize_repo_path(Path::new(trimmed));
        if !normalized.is_dir() {
            continue;
        }
        if seen.iter().any(|candidate| candidate == &normalized) {
            continue;
        }
        deduped.push(path_to_string(&normalized));
        seen.push(normalized);
        if deduped.len() >= MAX_RESTORED_WINDOWS {
            break;
        }
    }
    deduped
}

pub fn parse_cli_target_args<I, S>(args: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    args.into_iter()
        .skip(1) // argv[0] is the executable itself
        .map(Into::into)
        .find(|arg| !arg.is_empty() && arg != "--" && !arg.starts_with('-'))
        .map(PathBuf::from)
}

/// Decodes `%XX` escapes; invalid or truncated escapes are kept verbatim.
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut decoded: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                decoded.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(decoded).unwrap_or_else(|_| raw.to_string())
}

/// Extracts the local path of a `file://` URL, if it has one.
fn file_url_to_path(url: &str) -> Option<PathBuf> {
    let rest = url.strip_prefix("file://")?;
    // Strip an optional authority component (`file://localhost/...`).
    let path_part = if rest.starts_with('/') {
        rest
    } else {
        match rest.find('/') {
            Some(index) => &rest[index..],
            None => return None,
        }
    };
    if path_part.is_empty() {
        return None;
    }
    let decoded = percent_decode(path_part);
    if decoded.is_empty() {
        None
    } else {
        Some(PathBuf::from(decoded))
    }
}

/// Keeps only `file://` URLs that point at a path present on disk.
///
/// `http(s)://` links and anything that is not a `file://` URL are ignored, and
/// so are `file://` URLs whose target no longer exists.
pub fn urls_to_local_paths(urls: &[String]) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    for url in urls {
        let Some(path) = file_url_to_path(url.trim()) else {
            continue;
        };
        if !path.exists() {
            continue;
        }
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    paths
}

/// What a drag & drop gesture should do with the first dropped path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DropAction {
    OpenInCurrentWindow {
        repo_path: PathBuf,
        file_path: Option<PathBuf>,
    },
    OpenInNewWindow {
        repo_path: PathBuf,
        file_path: Option<PathBuf>,
    },
    OpenFileInCurrentWindow {
        rel_path: String,
    },
}

pub fn plan_drop_action(current_repo: Option<&Path>, dropped: &Path) -> AppResult<DropAction> {
    let metadata = std::fs::metadata(dropped).map_err(|error| {
        AppError::InvalidRequest(format!("Cannot open dropped path {}: {error}", dropped.display()))
    })?;
    let current_repo = current_repo.map(normalize_repo_path);

    if metadata.is_dir() {
        let repo_path = normalize_repo_path(dropped);
        return Ok(match current_repo {
            Some(_) => DropAction::OpenInNewWindow {
                repo_path,
                file_path: None,
            },
            None => DropAction::OpenInCurrentWindow {
                repo_path,
                file_path: None,
            },
        });
    }

    let normalized = normalize_repo_path(dropped);
    if let Some(current) = current_repo.as_deref() {
        if let Some(relative) = repo_relative_path(current, &normalized) {
            return Ok(DropAction::OpenFileInCurrentWindow {
                rel_path: relative_string(&relative),
            });
        }
    }

    let target = resolve_open_target(&normalized)?;
    Ok(if current_repo.is_some() {
        DropAction::OpenInNewWindow {
            repo_path: target.repo_path,
            file_path: target.file_path,
        }
    } else {
        DropAction::OpenInCurrentWindow {
            repo_path: target.repo_path,
            file_path: target.file_path,
        }
    })
}

/// Returns `file` relative to `repo` when `file` really lives inside it.
///
/// Both operands are compared lexically first and, when the repository exists,
/// also through its canonical form so symlinked paths still match.
fn repo_relative_path(repo: &Path, file: &Path) -> Option<PathBuf> {
    let lexical = file.strip_prefix(repo).ok().map(Path::to_path_buf);
    if let Some(relative) = lexical.as_ref() {
        if !relative.as_os_str().is_empty() && !relative.starts_with("..") {
            return lexical;
        }
    }
    let canonical_repo = std::fs::canonicalize(repo).ok()?;
    let canonical_file = std::fs::canonicalize(file).ok()?;
    let relative = canonical_file.strip_prefix(&canonical_repo).ok()?;
    if relative.as_os_str().is_empty() || relative.starts_with("..") {
        None
    } else {
        Some(relative.to_path_buf())
    }
}

impl WindowRegistry {
    pub fn new(config_path: PathBuf) -> Self {
        Self {
            inner: Mutex::new(RegistryInner {
                windows: HashMap::new(),
                window_order: Vec::new(),
                quit_in_progress: false,
                pending_quit_windows: Vec::new(),
                pending_restore_repos: Vec::new(),
                next_seq: 0,
                config_path,
            }),
            persist_lock: Mutex::new(()),
        }
    }

    pub fn register_window(
        &self,
        label: &str,
        repo_path: Option<String>,
        initial_file: Option<String>,
    ) {
        let mut inner = lock_mutex(&self.inner);
        let entry = entry_mut(&mut inner, label);
        entry.repo_path = normalize_repo_string(repo_path);
        entry.pending_open_file = initial_file;
        entry.allow_close = false;
        entry.drag_hover = false;
    }

    pub fn remove_window(&self, label: &str) {
        let mut inner = lock_mutex(&self.inner);
        inner.windows.remove(label);
        inner.window_order.retain(|existing| existing != label);
        inner.pending_quit_windows.retain(|existing| existing != label);
    }

    pub fn set_frontend_ready(&self, label: &str) {
        let mut inner = lock_mutex(&self.inner);
        entry_mut(&mut inner, label).frontend_ready = true;
    }

    pub fn set_drag_hover(&self, label: &str, active: bool) -> bool {
        let mut inner = lock_mutex(&self.inner);
        let Some(entry) = inner.windows.get_mut(label) else {
            return false;
        };
        if entry.drag_hover == active {
            return false;
        }
        entry.drag_hover = active;
        true
    }

    pub fn set_pending_restore_repos(&self, repos: Vec<String>) {
        let mut inner = lock_mutex(&self.inner);
        inner.pending_restore_repos = repos;
    }

    pub fn take_pending_restore_repos(&self) -> Vec<String> {
        let mut inner = lock_mutex(&self.inner);
        std::mem::take(&mut inner.pending_restore_repos)
    }

    pub fn get_bootstrap(&self, label: &str) -> WindowBootstrap {
        let inner = lock_mutex(&self.inner);
        match inner.windows.get(label) {
            Some(entry) => WindowBootstrap {
                label: label.to_string(),
                initial_repo: entry.repo_path.clone(),
                initial_file: entry.pending_open_file.clone(),
            },
            None => WindowBootstrap {
                label: label.to_string(),
                initial_repo: None,
                initial_file: None,
            },
        }
    }

    pub fn find_window_by_repo(&self, repo_path: &str) -> Option<String> {
        let target = normalize_repo_path(Path::new(repo_path.trim()));
        let inner = lock_mutex(&self.inner);
        inner.window_order.iter().find_map(|label| {
            let entry = inner.windows.get(label)?;
            let candidate = normalize_repo_path(Path::new(entry.repo_path.as_deref()?));
            (candidate == target).then(|| label.clone())
        })
    }

    /// Associates a repository with a window.
    ///
    /// Any pending file is dropped: it was resolved against the previous
    /// repository, so carrying it over would open the wrong (or a missing) path.
    /// Callers that need a file opened pass it through `set_pending_open_file`
    /// explicitly.
    pub fn set_window_repo(&self, label: &str, repo_path: Option<String>) {
        let mut inner = lock_mutex(&self.inner);
        let entry = entry_mut(&mut inner, label);
        entry.repo_path = normalize_repo_string(repo_path);
        entry.pending_open_file = None;
    }

    /// Currently registered (normalized) repository of `label`.
    pub fn window_repo(&self, label: &str) -> Option<String> {
        let inner = lock_mutex(&self.inner);
        inner.windows.get(label)?.repo_path.clone()
    }

    /// Records the repository-relative file the window must open once it boots.
    pub fn set_pending_open_file(&self, label: &str, file_path: Option<String>) {
        let mut inner = lock_mutex(&self.inner);
        entry_mut(&mut inner, label).pending_open_file = file_path;
    }

    pub fn should_intercept_window_close(&self, label: &str) -> bool {
        let inner = lock_mutex(&self.inner);
        inner
            .windows
            .get(label)
            .map(|entry| entry.frontend_ready && !entry.allow_close)
            .unwrap_or(false)
    }

    /// Called on a single-window close (traffic light / `Window -> Close
    /// Window`). When the frontend still has to confirm, the window stays open
    /// and the caller waits for [`Self::handle_close_response`].
    pub fn begin_window_close(&self, label: &str) -> CloseDecision {
        if self.should_intercept_window_close(label) {
            return CloseDecision::Wait;
        }
        let mut inner = lock_mutex(&self.inner);
        if let Some(entry) = inner.windows.get_mut(label) {
            entry.allow_close = true;
        }
        CloseDecision::CloseWindow(label.to_string())
    }

    /// Starts an application-wide quit (`Cmd+Q` / Dock Quit).
    ///
    /// Returns the first window that must be asked, or `None` when no window is
    /// ready yet, in which case the quit may proceed right away.
    ///
    /// Re-entrant calls keep the existing handshake: a duplicate
    /// `ExitRequested` must not re-ask a window that already approved.
    pub fn begin_app_quit(&self) -> Option<String> {
        let mut inner = lock_mutex(&self.inner);
        if inner.quit_in_progress {
            return inner.pending_quit_windows.first().cloned();
        }
        inner.quit_in_progress = true;
        let pending: Vec<String> = inner
            .window_order
            .iter()
            .filter(|label| {
                inner
                    .windows
                    .get(*label)
                    .map(|entry| entry.frontend_ready)
                    .unwrap_or(false)
            })
            .cloned()
            .collect();
        let first = pending.first().cloned();
        inner.pending_quit_windows = pending;
        if first.is_none() {
            // Nothing to ask: every window may close immediately.
            for label in inner.window_order.clone() {
                if let Some(entry) = inner.windows.get_mut(&label) {
                    entry.allow_close = true;
                }
            }
        }
        first
    }

    /// Frontend answer to `window:close-requested`.
    ///
    /// `allow == false` aborts every close in progress (`Wait`), including an
    /// app quit that was already under way. `allow == true` closes a single
    /// window, or advances the quit handshake until it yields
    /// [`CloseDecision::ExitApp`].
    pub fn handle_close_response(&self, label: &str, allow: bool) -> CloseDecision {
        let mut inner = lock_mutex(&self.inner);
        if !allow {
            inner.quit_in_progress = false;
            inner.pending_quit_windows.clear();
            if let Some(entry) = inner.windows.get_mut(label) {
                entry.allow_close = false;
            }
            return CloseDecision::Wait;
        }

        if inner.quit_in_progress {
            inner.pending_quit_windows.retain(|pending| pending != label);
            if let Some(entry) = inner.windows.get_mut(label) {
                entry.allow_close = true;
            }
            if let Some(next) = inner.pending_quit_windows.first().cloned() {
                return CloseDecision::AskNextWindow(next);
            }
            let labels = inner.window_order.clone();
            for window in labels {
                if let Some(entry) = inner.windows.get_mut(&window) {
                    entry.allow_close = true;
                }
            }
            return CloseDecision::ExitApp;
        }

        if let Some(entry) = inner.windows.get_mut(label) {
            entry.allow_close = true;
        }
        CloseDecision::CloseWindow(label.to_string())
    }

    /// macOS keeps the process resident in the Dock after the last window is
    /// closed, unless a real quit was requested.
    pub fn should_prevent_exit_on_macos(&self) -> bool {
        !lock_mutex(&self.inner).quit_in_progress
    }

    pub fn is_quit_in_progress(&self) -> bool {
        lock_mutex(&self.inner).quit_in_progress
    }

    pub fn current_pending_quit_window(&self) -> Option<String> {
        lock_mutex(&self.inner).pending_quit_windows.first().cloned()
    }

    /// Generates the next unique `repo-<n>` label, skipping labels in use.
    pub fn next_window_label(&self) -> String {
        let mut inner = lock_mutex(&self.inner);
        loop {
            inner.next_seq += 1;
            let candidate = format!("repo-{}", inner.next_seq);
            if !inner.windows.contains_key(&candidate) {
                return candidate;
            }
        }
    }

    pub fn persisted_open_repos(&self) -> Vec<String> {
        let raw_repos = {
            let inner = lock_mutex(&self.inner);
            raw_open_repos(&inner)
        };
        dedupe_persisted_repos(&raw_repos)
    }

    /// Atomically persists the open repositories to `windows.json`.
    pub fn save_persisted_repos(&self) -> AppResult<()> {
        self.write_persisted_repos(false)
    }

    /// Persists open repositories only when at least one repository window is
    /// still tracked, so closing the last window (macOS Dock resident) and then
    /// quitting does not wipe out the last remembered repository.
    pub fn save_persisted_repos_if_non_empty(&self) -> AppResult<()> {
        self.write_persisted_repos(true)
    }

    fn write_persisted_repos(&self, skip_when_empty: bool) -> AppResult<()> {
        let (config_path, raw_repos) = {
            let inner = lock_mutex(&self.inner);
            (inner.config_path.clone(), raw_open_repos(&inner))
        };
        let repos = dedupe_persisted_repos(&raw_repos);
        if skip_when_empty && repos.is_empty() {
            return Ok(());
        }

        let _persist_guard = lock_mutex(&self.persist_lock);
        if let Some(parent) = config_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let payload = PersistedWindows { open_repos: repos };
        let json = serde_json::to_string_pretty(&payload)
            .map_err(|error| AppError::InvalidRequest(format!("Cannot serialize windows: {error}")))?;

        let mut tmp_name = config_path.clone().into_os_string();
        tmp_name.push(".tmp");
        let tmp_path = PathBuf::from(tmp_name);
        std::fs::write(&tmp_path, json)?;
        if let Err(error) = std::fs::rename(&tmp_path, &config_path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(error.into());
        }
        Ok(())
    }

    /// Reads `windows.json`; a missing or corrupt file yields no repositories.
    pub fn load_persisted_repos(config_path: &Path) -> Vec<String> {
        let Ok(raw) = std::fs::read_to_string(config_path) else {
            return Vec::new();
        };
        let Ok(parsed) = serde_json::from_str::<PersistedWindows>(&raw) else {
            return Vec::new();
        };
        dedupe_persisted_repos(&parsed.open_repos)
    }
}


// ---------------------------------------------------------------------------
// Tauri integration
//
// Everything below builds on the primitives above: it owns window creation, the
// unified open pipeline, drag & drop and the macOS Dock/Finder entry points.
// `resolve_open_target`, `plan_drop_action` and the close/quit state machine
// stay free of Tauri types so they remain unit testable.
// ---------------------------------------------------------------------------

mod imp {
    use std::path::{Path, PathBuf};

    use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
    #[cfg(target_os = "macos")]
    use tauri::utils::{WindowEffect, WindowEffectState};

    use super::{
        normalize_repo_path, plan_drop_action, urls_to_local_paths, CloseDecision, DropAction,
        OpenTarget, WindowRegistry, MAX_RESTORED_WINDOWS, PERSISTED_WINDOWS_FILE,
    };
    use crate::error::{AppError, AppResult};

    /// Window size used for every window JetGit creates.
    pub const DEFAULT_WINDOW_WIDTH: f64 = 1400.0;
    pub const DEFAULT_WINDOW_HEIGHT: f64 = 900.0;
    pub const MIN_WINDOW_WIDTH: f64 = 960.0;
    pub const MIN_WINDOW_HEIGHT: f64 = 600.0;

    /// Label of the window declared in `tauri.conf.json`.
    pub const MAIN_WINDOW_LABEL: &str = "main";

    /// Payload of `window:close-requested`.
    #[derive(Debug, Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct WindowCloseRequest {
        /// `"window"` for a single-window close, `"quit"` for an application quit.
        pub reason: &'static str,
    }

    /// Payload of `window:open-repo`.
    #[derive(Debug, Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct OpenRepoPayload {
        pub repo_path: String,
        pub file_path: Option<String>,
    }

    /// Payload of `window:open-file`.
    #[derive(Debug, Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct OpenFilePayload {
        pub rel_path: String,
    }

    /// Payload of `window:drag-hover`.
    #[derive(Debug, Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct DragHoverPayload {
        pub active: bool,
    }

    pub fn registry<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, WindowRegistry> {
        app.state::<WindowRegistry>()
    }

    /// Builds the `JetGit` / `JetGit — <repo>` window title.
    pub fn window_title(repo: Option<&str>) -> String {
        match repo.map(Path::new).and_then(Path::file_name) {
            Some(name) => format!("JetGit — {}", name.to_string_lossy()),
            None => "JetGit".to_string(),
        }
    }

    /// Creates a window and registers it before the webview boots, so the
    /// frontend's `get_window_bootstrap` already knows its repository.
    pub fn spawn_window<R: Runtime>(
        app: &AppHandle<R>,
        repo_path: Option<String>,
        initial_file: Option<String>,
    ) -> AppResult<String> {
        spawn_window_with_persist(app, repo_path, initial_file, true)
    }

    /// Creates a window like [`spawn_window`], persisting `windows.json` only
    /// when `persist` is `true` so startup restoration can skip redundant writes.
    pub fn spawn_window_with_persist<R: Runtime>(
        app: &AppHandle<R>,
        repo_path: Option<String>,
        initial_file: Option<String>,
        persist: bool,
    ) -> AppResult<String> {
        let label = {
            let registry = registry(app);
            let label = registry.next_window_label();
            registry.register_window(&label, repo_path.clone(), initial_file);
            label
        };
        create_window(app, &label, repo_path.as_deref()).map_err(|error| {
            // A failed build must not leave a phantom entry behind.
            registry(app).remove_window(&label);
            AppError::InvalidRequest(format!("Cannot open a new window: {error}"))
        })?;
        if persist && repo_path.is_some() {
            let _ = registry(app).save_persisted_repos_if_non_empty();
        }
        Ok(label)
    }

    fn create_window<R: Runtime>(
        app: &AppHandle<R>,
        label: &str,
        repo_path: Option<&str>,
    ) -> tauri::Result<WebviewWindow<R>> {
        let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
            .title(window_title(repo_path))
            .inner_size(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT)
            .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
            .center();

        // The overlay title bar (traffic lights over the toolbar) is a macOS
        // affordance; other platforms keep their native decorations.
        //
        // Every window here is built at runtime rather than from
        // `tauri.conf.json`, so the vibrancy attributes have to be set on the
        // builder too — the static config only covers the window Tauri creates
        // for `app.windows`, which this app never uses. `transparent` must be on
        // for the NSVisualEffectView to be visible through the webview.
        #[cfg(target_os = "macos")]
        let builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .transparent(true)
            // Vertically centre the traffic lights in the 44px toolbar.
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 19.0))
            // The `sidebar` material is the system effect AppKit uses for
            // source lists, so it tracks the active/inactive window state the
            // same way Finder does.
            .effects(tauri::utils::config::WindowEffectsConfig {
                effects: vec![WindowEffect::Sidebar],
                state: Some(WindowEffectState::FollowsWindowActiveState),
                radius: None,
                color: None,
                interactive: false,
            });

        builder.build()
    }

    /// Restores windows from `windows.json`, seeding the configured `main`
    /// window first and spawning the rest. Returns the repository list.
    pub fn restore_windows<R: Runtime>(app: &AppHandle<R>, repos: &[String]) -> Vec<String> {
        let restored: Vec<String> = repos.iter().take(MAX_RESTORED_WINDOWS).cloned().collect();
        let registry = registry(app);
        for (index, repo) in restored.iter().enumerate() {
            if index == 0 {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    registry.register_window(MAIN_WINDOW_LABEL, Some(repo.clone()), None);
                    if let Ok(title) = window.title() {
                        let wanted = window_title(Some(repo));
                        if title != wanted {
                            let _ = window.set_title(&wanted);
                        }
                    }
                    continue;
                }
            }
            if let Err(error) = spawn_window(app, Some(repo.clone()), None) {
                eprintln!("JetGit: cannot restore window for {repo}: {error}");
            }
        }
        restored
    }

    /// Reads `windows.json` from the app config directory.
    pub fn load_saved_repos<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
        let Ok(dir) = app.path().app_config_dir() else {
            return Vec::new();
        };
        WindowRegistry::load_persisted_repos(&dir.join(PERSISTED_WINDOWS_FILE))
    }

    /// Opens a resolved target: focus an existing window, reuse an empty
    /// current window, or spawn a new one.
    pub fn open_target<R: Runtime>(app: &AppHandle<R>, target: OpenTarget) -> AppResult<()> {
        let repo_string = normalize_repo_path(&target.repo_path)
            .to_string_lossy()
            .into_owned();
        let file_string = target.file_path.as_deref().map(relative_to_string);
        let registry = registry(app);

        // 1. Already open somewhere: focus it and deliver the file, if any.
        if let Some(label) = registry.find_window_by_repo(&repo_string) {
            focus_window(app, &label, file_string);
            return Ok(());
        }

        // 2. Reuse the focused window when it has no repository yet.
        let focused = app
            .webview_windows()
            .into_iter()
            .find(|(_, window)| window.is_focused().unwrap_or(false))
            .map(|(label, _)| label);
        if !target.prefer_new_window {
            if let Some(window) = focused
                .as_deref()
                .and_then(|label| app.get_webview_window(label))
            {
                let label = window.label().to_string();
                if registry.window_repo(&label).is_none() {
                    registry.set_window_repo(&label, Some(repo_string.clone()));
                    registry.set_pending_open_file(&label, file_string.clone());
                    let _ = window.set_title(&window_title(Some(&repo_string)));
                    let _ = registry.save_persisted_repos_if_non_empty();
                    let _ = window.emit_to(
                        &label,
                        "window:open-repo",
                        OpenRepoPayload {
                            repo_path: repo_string,
                            file_path: file_string,
                        },
                    );
                    let _ = window.set_focus();
                    return Ok(());
                }
            }
        }

        // 3. Otherwise a fresh window opens the repository.
        spawn_window(app, Some(repo_string), file_string)?;
        Ok(())
    }

    pub fn focus_window<R: Runtime>(app: &AppHandle<R>, label: &str, file: Option<String>) {
        let Some(window) = app.get_webview_window(label) else {
            return;
        };
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if let Some(rel_path) = file {
            let _ = window.emit_to(label, "window:open-file", OpenFilePayload { rel_path });
        }
    }

    pub fn relative_to_string(path: &Path) -> String {
        path.components()
            .filter_map(|component| match component {
                std::path::Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
                std::path::Component::ParentDir => Some("..".to_string()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("/")
    }

    /// Handles the first path of a drag & drop gesture.
    pub fn handle_dropped_path<R: Runtime>(
        app: &AppHandle<R>,
        window: &WebviewWindow<R>,
        path: &Path,
    ) -> AppResult<()> {
        let label = window.label().to_string();
        let current = registry(app)
            .window_repo(&label)
            .map(PathBuf::from)
            .filter(|repo| repo.is_dir());
        match plan_drop_action(current.as_deref(), path)? {
            DropAction::OpenFileInCurrentWindow { rel_path } => {
                let _ = window.emit_to(&label, "window:open-file", OpenFilePayload { rel_path });
                Ok(())
            }
            DropAction::OpenInCurrentWindow { repo_path, file_path } => {
                let repo_string = normalize_repo_path(&repo_path).to_string_lossy().into_owned();
                let file_string = file_path.as_deref().map(relative_to_string);
                let registry = registry(app);
                // Deduplicate even when dropping into an empty window: if
                // another window already shows this repository, focus it.
                if let Some(existing) = registry.find_window_by_repo(&repo_string) {
                    if existing != label {
                        focus_window(app, &existing, file_string);
                        return Ok(());
                    }
                }
                registry.set_window_repo(&label, Some(repo_string.clone()));
                registry.set_pending_open_file(&label, file_string.clone());
                let _ = window.set_title(&window_title(Some(&repo_string)));
                let _ = registry.save_persisted_repos_if_non_empty();
                let _ = window.emit_to(
                    &label,
                    "window:open-repo",
                    OpenRepoPayload {
                        repo_path: repo_string,
                        file_path: file_string,
                    },
                );
                Ok(())
            }
            DropAction::OpenInNewWindow { repo_path, file_path } => {
                let repo_string = normalize_repo_path(&repo_path).to_string_lossy().into_owned();
                open_target(
                    app,
                    OpenTarget {
                        repo_path: PathBuf::from(repo_string),
                        file_path,
                        prefer_new_window: true,
                    },
                )
            }
        }
    }

    /// Routes macOS `RunEvent::Opened` URLs (Finder, Dock, the `jetgit` CLI).
    pub fn handle_opened_urls<R: Runtime>(app: &AppHandle<R>, urls: &[String]) -> AppResult<()> {
        let mut last_error = None;
        for path in urls_to_local_paths(urls) {
            match super::resolve_open_target(&path) {
                Ok(target) => {
                    if let Err(error) = open_target(app, target) {
                        last_error = Some(error);
                    }
                }
                Err(error) => last_error = Some(error),
            }
        }
        match last_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Emits `window:close-requested` and remembers that a quit is under way.
    pub fn request_app_quit<R: Runtime>(app: &AppHandle<R>) {
        let registry = registry(app);
        match registry.begin_app_quit() {
            Some(label) => ask_window(app, &label, "quit"),
            None => {
                let _ = registry.save_persisted_repos_if_non_empty();
                app.exit(0);
            }
        }
    }

    pub fn ask_window<R: Runtime>(app: &AppHandle<R>, label: &str, reason: &'static str) {
        let Some(window) = app.get_webview_window(label) else {
            return;
        };
        let _ = window.set_focus();
        let _ = window.emit_to(label, "window:close-requested", WindowCloseRequest { reason });
    }

    /// Starts a single-window close for `label`.
    pub fn request_window_close<R: Runtime>(app: &AppHandle<R>, label: &str) {
        let registry = registry(app);
        if registry.is_quit_in_progress() {
            if let Some(pending) = registry.current_pending_quit_window() {
                focus_window(app, &pending, None);
            }
            return;
        }
        if registry.should_intercept_window_close(label) {
            ask_window(app, label, "window");
            return;
        }
        match registry.begin_window_close(label) {
            CloseDecision::CloseWindow(target) => close_window(app, &target),
            CloseDecision::AskNextWindow(next) => ask_window(app, &next, "window"),
            CloseDecision::ExitApp => {
                let _ = registry.save_persisted_repos_if_non_empty();
                app.exit(0);
            }
            CloseDecision::Wait => {}
        }
    }

    pub fn close_window<R: Runtime>(app: &AppHandle<R>, label: &str) {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.close();
        } else {
            registry(app).remove_window(label);
        }
    }

    /// Applies a frontend answer to `window:close-requested`.
    pub fn resolve_close_response<R: Runtime>(app: &AppHandle<R>, label: &str, allow: bool) {
        let registry = registry(app);
        match registry.handle_close_response(label, allow) {
            CloseDecision::CloseWindow(target) => close_window(app, &target),
            CloseDecision::AskNextWindow(next) => ask_window(app, &next, "quit"),
            CloseDecision::ExitApp => {
                let _ = registry.save_persisted_repos_if_non_empty();
                app.exit(0);
            }
            CloseDecision::Wait => {}
        }
    }

    /// Registers the repository a window shows, focusing an existing window
    /// when the repository already lives elsewhere.
    pub fn register_window_repo<R: Runtime>(
        app: &AppHandle<R>,
        label: &str,
        repo_path: &str,
    ) -> super::RegisterWindowRepoResult {
        let registry = registry(app);
        let normalized = normalize_repo_path(Path::new(repo_path)).to_string_lossy().into_owned();
        if let Some(existing) = registry.find_window_by_repo(&normalized) {
            if existing != label {
                focus_window(app, &existing, None);
                return super::RegisterWindowRepoResult { redirected: true };
            }
        }
        registry.set_window_repo(label, Some(normalized.clone()));
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.set_title(&window_title(Some(&normalized)));
        }
        let _ = registry.save_persisted_repos();
        super::RegisterWindowRepoResult { redirected: false }
    }
}

pub use imp::*;

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn fake_git_repo(root: &Path) {
        std::fs::create_dir_all(root.join(".git")).unwrap();
    }

    fn repo_string(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn normalize_repo_path_strips_trailing_separators_and_dot_segments() {
        assert_eq!(normalize_repo_path(Path::new("/repo/")), PathBuf::from("/repo"));
        assert_eq!(
            normalize_repo_path(Path::new("/repo///")),
            PathBuf::from("/repo")
        );
        assert_eq!(normalize_repo_path(Path::new("/")), PathBuf::from("/"));
        assert_eq!(
            normalize_repo_path(Path::new("/repo/./src/../Cargo.toml/")),
            PathBuf::from("/repo/Cargo.toml")
        );
        assert_eq!(
            normalize_repo_path(Path::new("repo/src/../src/")),
            PathBuf::from("repo/src")
        );
        assert_eq!(normalize_repo_path(Path::new("..")), PathBuf::from(".."));
        assert_eq!(
            normalize_repo_path(Path::new("../repo/")),
            PathBuf::from("../repo")
        );
        assert_eq!(normalize_repo_path(Path::new("/repo/../..")), PathBuf::from("/"));
    }

    #[test]
    fn resolve_open_target_handles_directories_files_in_repos_and_missing_paths() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path().join("repo");
        fake_git_repo(&repo);
        std::fs::create_dir_all(repo.join("src")).unwrap();
        let source = repo.join("src").join("main.rs");
        std::fs::write(&source, "fn main() {}").unwrap();

        let directory = resolve_open_target(&repo).unwrap();
        assert_eq!(directory.repo_path, normalize_repo_path(&repo));
        assert_eq!(directory.file_path, None);
        assert!(!directory.prefer_new_window);

        let inside = resolve_open_target(&source).unwrap();
        assert_eq!(inside.repo_path, normalize_repo_path(&repo));
        assert_eq!(inside.file_path, Some(PathBuf::from("src/main.rs")));
        assert!(!inside.prefer_new_window);

        // A git worktree stores `.git` as a file instead of a directory.
        let worktree = temp.path().join("worktree");
        std::fs::create_dir_all(&worktree).unwrap();
        std::fs::write(worktree.join(".git"), "gitdir: /elsewhere\n").unwrap();
        let worktree_file = worktree.join("notes.md");
        std::fs::write(&worktree_file, "x").unwrap();
        let worktree_target = resolve_open_target(&worktree_file).unwrap();
        assert_eq!(worktree_target.repo_path, normalize_repo_path(&worktree));
        assert_eq!(worktree_target.file_path, Some(PathBuf::from("notes.md")));

        // A plain file outside any repository resolves to its parent directory.
        let loose_dir = temp.path().join("loose");
        std::fs::create_dir_all(&loose_dir).unwrap();
        let loose = loose_dir.join("notes.txt");
        std::fs::write(&loose, "x").unwrap();
        let loose_target = resolve_open_target(&loose).unwrap();
        assert_eq!(loose_target.repo_path, normalize_repo_path(&loose_dir));
        assert_eq!(loose_target.file_path, Some(PathBuf::from("notes.txt")));

        let missing = temp.path().join("does-not-exist");
        let error = resolve_open_target(&missing).unwrap_err();
        assert!(matches!(error, AppError::InvalidRequest(_)));
        assert!(error.to_string().contains("does-not-exist"));
    }

    #[test]
    fn dedupe_persisted_repos_filters_missing_dirs_dedupes_and_caps_at_three() {
        let temp = TempDir::new().unwrap();
        let mut dirs = Vec::new();
        for name in ["alpha", "beta", "gamma", "delta"] {
            let dir = temp.path().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            dirs.push(dir);
        }
        let missing = temp.path().join("missing");
        let dup_variant = format!("{}/", dirs[0].to_string_lossy());
        let repos = vec![
            repo_string(&dirs[0]),
            dup_variant,
            repo_string(&missing),
            repo_string(&dirs[1]),
            repo_string(&dirs[2]),
            repo_string(&dirs[3]),
            String::new(),
        ];

        let deduped = dedupe_persisted_repos(&repos);

        assert_eq!(
            deduped,
            vec![
                repo_string(&dirs[0]),
                repo_string(&dirs[1]),
                repo_string(&dirs[2]),
            ]
        );
        assert_eq!(deduped.len(), MAX_RESTORED_WINDOWS);
    }

    #[test]
    fn parse_cli_target_args_skips_executable_and_flags() {
        assert_eq!(
            parse_cli_target_args([
                "/Applications/JetGit.app/Contents/MacOS/jetgit",
                "--",
                "-v",
                "/tmp/repo",
                "/tmp/other",
            ]),
            Some(PathBuf::from("/tmp/repo"))
        );
        assert_eq!(
            parse_cli_target_args(vec!["jetgit".to_string(), ".".to_string()]),
            Some(PathBuf::from("."))
        );
        assert_eq!(parse_cli_target_args(vec!["jetgit".to_string()]), None);
        assert_eq!(parse_cli_target_args(Vec::<String>::new()), None);
        assert_eq!(
            parse_cli_target_args(["jetgit", "--flag-only"]),
            None
        );
    }

    #[test]
    fn plan_drop_action_covers_folder_and_file_cases() {
        let temp = TempDir::new().unwrap();
        let current = temp.path().join("current");
        fake_git_repo(&current);
        std::fs::create_dir_all(current.join("src")).unwrap();
        let current_file = current.join("src").join("lib.rs");
        std::fs::write(&current_file, "x").unwrap();

        let other = temp.path().join("other");
        fake_git_repo(&other);
        let other_file = other.join("main.rs");
        std::fs::write(&other_file, "x").unwrap();

        let dropped_dir = temp.path().join("dropped");
        std::fs::create_dir_all(&dropped_dir).unwrap();
        let dropped_plain_dir = temp.path().join("plain");
        std::fs::create_dir_all(&dropped_plain_dir).unwrap();

        // Folder into an empty window opens in the current window.
        assert_eq!(
            plan_drop_action(None, &dropped_plain_dir).unwrap(),
            DropAction::OpenInCurrentWindow {
                repo_path: normalize_repo_path(&dropped_plain_dir),
                file_path: None,
            }
        );

        // Folder into a window that already has a repository opens a new window.
        assert_eq!(
            plan_drop_action(Some(&current), &dropped_dir).unwrap(),
            DropAction::OpenInNewWindow {
                repo_path: normalize_repo_path(&dropped_dir),
                file_path: None,
            }
        );

        // A file inside the current repository opens as a source tab.
        assert_eq!(
            plan_drop_action(Some(&current), &current_file).unwrap(),
            DropAction::OpenFileInCurrentWindow {
                rel_path: "src/lib.rs".to_string(),
            }
        );

        // A file from another repository opens that repository in a new window.
        assert_eq!(
            plan_drop_action(Some(&current), &other_file).unwrap(),
            DropAction::OpenInNewWindow {
                repo_path: normalize_repo_path(&other),
                file_path: Some(PathBuf::from("main.rs")),
            }
        );

        // Without a current repository the same file opens in the current window.
        assert_eq!(
            plan_drop_action(None, &other_file).unwrap(),
            DropAction::OpenInCurrentWindow {
                repo_path: normalize_repo_path(&other),
                file_path: Some(PathBuf::from("main.rs")),
            }
        );

        let missing = temp.path().join("nope");
        assert!(matches!(
            plan_drop_action(Some(&current), &missing).unwrap_err(),
            AppError::InvalidRequest(_)
        ));
    }

    #[test]
    fn urls_to_local_paths_keeps_existing_files_and_drops_remote_urls() {
        let temp = TempDir::new().unwrap();
        let folder = temp.path().join("my dir");
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a b.txt");
        std::fs::write(&file, "hello").unwrap();
        let encoded = file.to_string_lossy().replace(' ', "%20");
        let file_url = format!("file://{encoded}");

        let urls = vec![
            file_url,
            "https://example.com/a.txt".to_string(),
            "junk".to_string(),
            format!("file://{}", temp.path().join("missing.txt").display()),
            format!("file://localhost{encoded}"),
        ];

        assert_eq!(urls_to_local_paths(&urls), vec![file.clone()]);
    }

    #[test]
    fn bootstrap_serializes_camel_case_fields() {
        let bootstrap = WindowBootstrap {
            label: "repo-1".to_string(),
            initial_repo: Some("/repo".to_string()),
            initial_file: None,
        };
        let json = serde_json::to_value(&bootstrap).unwrap();
        assert_eq!(json["label"], "repo-1");
        assert_eq!(json["initialRepo"], "/repo");
        assert!(json["initialFile"].is_null());

        let result = serde_json::to_value(RegisterWindowRepoResult { redirected: true }).unwrap();
        assert_eq!(result["redirected"], true);
    }

    #[test]
    fn registry_tracks_bootstrap_repo_lookup_and_persisted_repos() {
        let temp = TempDir::new().unwrap();
        let alpha = temp.path().join("alpha");
        let beta = temp.path().join("beta");
        std::fs::create_dir_all(&alpha).unwrap();
        std::fs::create_dir_all(&beta).unwrap();
        let config = temp.path().join("config").join("windows.json");
        let registry = WindowRegistry::new(config);

        registry.register_window(
            "main",
            Some(format!("{}/", alpha.to_string_lossy())),
            Some("src/main.rs".to_string()),
        );
        registry.register_window("repo-1", Some(repo_string(&beta)), None);

        let bootstrap = registry.get_bootstrap("main");
        assert_eq!(bootstrap.label, "main");
        assert_eq!(bootstrap.initial_repo, Some(repo_string(&alpha)));
        assert_eq!(bootstrap.initial_file, Some("src/main.rs".to_string()));

        let unknown = registry.get_bootstrap("nope");
        assert_eq!(unknown.label, "nope");
        assert_eq!(unknown.initial_repo, None);
        assert_eq!(unknown.initial_file, None);

        assert_eq!(
            registry.find_window_by_repo(&format!("{}/", alpha.to_string_lossy())),
            Some("main".to_string())
        );
        assert_eq!(registry.find_window_by_repo("/elsewhere"), None);

        registry.set_window_repo("main", None);
        assert_eq!(registry.find_window_by_repo(&repo_string(&alpha)), None);
        assert_eq!(registry.window_repo("repo-1"), Some(repo_string(&beta)));

        registry.set_window_repo("main", Some(repo_string(&alpha)));
        assert_eq!(
            registry.persisted_open_repos(),
            vec![repo_string(&alpha), repo_string(&beta)]
        );

        // Labels already in use are skipped, and the counter is per registry.
        assert_eq!(registry.next_window_label(), "repo-2");
        assert_eq!(registry.next_window_label(), "repo-3");
        let fresh = WindowRegistry::new(temp.path().join("other.json"));
        assert_eq!(fresh.next_window_label(), "repo-1");

        registry.remove_window("repo-1");
        assert_eq!(registry.persisted_open_repos(), vec![repo_string(&alpha)]);
    }

    #[test]
    fn single_window_close_allows_close_and_keeps_macos_dock_resident() {
        let temp = TempDir::new().unwrap();
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("main", None, None);

        // Not ready yet (still loading): nothing to guard, close straight away.
        assert!(!registry.should_intercept_window_close("main"));
        assert_eq!(
            registry.begin_window_close("main"),
            CloseDecision::CloseWindow("main".to_string())
        );

        // Once the frontend is ready an unconfirmed close is intercepted, and
        // the macOS process stays resident in the Dock meanwhile.
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("main", None, None);
        registry.set_frontend_ready("main");
        assert!(registry.should_intercept_window_close("main"));
        assert_eq!(registry.begin_window_close("main"), CloseDecision::Wait);
        assert!(registry.should_prevent_exit_on_macos());

        // The frontend confirms: this window may close, Dock residency holds.
        assert_eq!(
            registry.handle_close_response("main", true),
            CloseDecision::CloseWindow("main".to_string())
        );
        assert!(!registry.should_intercept_window_close("main"));
        assert!(registry.should_prevent_exit_on_macos());
        assert_eq!(
            registry.begin_window_close("main"),
            CloseDecision::CloseWindow("main".to_string())
        );
    }

    #[test]
    fn multi_window_quit_state_machine_cancels_and_completes() {
        let temp = TempDir::new().unwrap();
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("main", None, None);
        registry.register_window("repo-1", None, None);
        registry.set_frontend_ready("main");
        registry.set_frontend_ready("repo-1");
        assert!(registry.should_prevent_exit_on_macos());

        assert_eq!(registry.begin_app_quit(), Some("main".to_string()));
        assert!(!registry.should_prevent_exit_on_macos());

        // The first window refuses: the quit is aborted immediately.
        assert_eq!(registry.handle_close_response("main", false), CloseDecision::Wait);
        assert!(registry.should_prevent_exit_on_macos());

        // Second attempt, every window agrees.
        assert_eq!(registry.begin_app_quit(), Some("main".to_string()));
        assert_eq!(
            registry.handle_close_response("main", true),
            CloseDecision::AskNextWindow("repo-1".to_string())
        );
        assert_eq!(
            registry.handle_close_response("repo-1", true),
            CloseDecision::ExitApp
        );
        assert!(!registry.should_intercept_window_close("main"));
        assert!(!registry.should_intercept_window_close("repo-1"));
        assert!(!registry.should_prevent_exit_on_macos());
    }

    #[test]
    fn repeated_quit_requests_do_not_re_ask_an_approved_window() {
        let temp = TempDir::new().unwrap();
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("main", None, None);
        registry.register_window("repo-1", None, None);
        registry.set_frontend_ready("main");
        registry.set_frontend_ready("repo-1");

        assert_eq!(registry.begin_app_quit(), Some("main".to_string()));
        assert_eq!(
            registry.handle_close_response("main", true),
            CloseDecision::AskNextWindow("repo-1".to_string())
        );
        // A duplicate `ExitRequested` must continue with the window that still
        // owes an answer instead of restarting the handshake at `main`.
        assert_eq!(registry.begin_app_quit(), Some("repo-1".to_string()));
        assert_eq!(
            registry.handle_close_response("repo-1", true),
            CloseDecision::ExitApp
        );
    }

    #[test]
    fn pending_open_file_survives_until_the_window_boots() {
        let temp = TempDir::new().unwrap();
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("repo-1", Some("/repo/a".to_string()), Some("src/main.rs".to_string()));

        let bootstrap = registry.get_bootstrap("repo-1");
        assert_eq!(bootstrap.initial_repo, Some("/repo/a".to_string()));
        assert_eq!(bootstrap.initial_file, Some("src/main.rs".to_string()));

        // Setting a repository clears the pending file so it opens only once.
        registry.set_window_repo("repo-1", Some("/repo/b".to_string()));
        assert_eq!(registry.get_bootstrap("repo-1").initial_file, None);

        registry.set_pending_open_file("repo-1", Some("lib.rs".to_string()));
        assert_eq!(registry.get_bootstrap("repo-1").initial_file, Some("lib.rs".to_string()));
    }

    #[test]
    fn app_quit_without_ready_windows_exits_immediately() {
        let temp = TempDir::new().unwrap();
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("main", None, None);

        assert_eq!(registry.begin_app_quit(), None);
        assert!(!registry.should_prevent_exit_on_macos());
    }

    #[test]
    fn persisted_repos_round_trip_and_corrupt_config_loads_empty() {
        let temp = TempDir::new().unwrap();
        let alpha = temp.path().join("alpha");
        let beta = temp.path().join("beta");
        std::fs::create_dir_all(&alpha).unwrap();
        std::fs::create_dir_all(&beta).unwrap();
        let config = temp.path().join("nested").join("windows.json");
        let registry = WindowRegistry::new(config.clone());
        registry.register_window("main", Some(repo_string(&alpha)), None);
        registry.register_window("repo-1", Some(repo_string(&beta)), None);

        registry.save_persisted_repos().unwrap();

        assert!(config.is_file());
        assert_eq!(
            WindowRegistry::load_persisted_repos(&config),
            vec![repo_string(&alpha), repo_string(&beta)]
        );
        let raw = std::fs::read_to_string(&config).unwrap();
        let parsed: PersistedWindows = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.open_repos.len(), 2);
        assert!(raw.contains("openRepos"));
        let mut tmp_name = config.clone().into_os_string();
        tmp_name.push(".tmp");
        assert!(!PathBuf::from(tmp_name).exists());

        std::fs::write(&config, "{ not json").unwrap();
        assert!(WindowRegistry::load_persisted_repos(&config).is_empty());
        assert!(WindowRegistry::load_persisted_repos(&temp.path().join("absent.json")).is_empty());
    }

    #[test]
    fn save_persisted_repos_if_non_empty_preserves_last_repo_after_all_windows_close() {
        let temp = TempDir::new().unwrap();
        let alpha = temp.path().join("alpha");
        std::fs::create_dir_all(&alpha).unwrap();
        let config = temp.path().join("windows.json");
        let registry = WindowRegistry::new(config.clone());
        registry.register_window("main", Some(repo_string(&alpha)), None);
        registry.save_persisted_repos_if_non_empty().unwrap();

        registry.remove_window("main");
        registry.save_persisted_repos_if_non_empty().unwrap();

        assert_eq!(
            WindowRegistry::load_persisted_repos(&config),
            vec![repo_string(&alpha)]
        );
    }

    #[test]
    fn quit_in_progress_exposes_active_pending_window_until_resolved() {
        let temp = TempDir::new().unwrap();
        let registry = WindowRegistry::new(temp.path().join("windows.json"));
        registry.register_window("main", None, None);
        registry.register_window("repo-1", None, None);
        registry.set_frontend_ready("main");
        registry.set_frontend_ready("repo-1");

        assert!(!registry.is_quit_in_progress());
        assert_eq!(registry.begin_app_quit().as_deref(), Some("main"));
        assert!(registry.is_quit_in_progress());
        assert_eq!(registry.current_pending_quit_window().as_deref(), Some("main"));

        assert_eq!(
            registry.handle_close_response("main", true),
            CloseDecision::AskNextWindow("repo-1".to_string())
        );
        assert_eq!(
            registry.current_pending_quit_window().as_deref(),
            Some("repo-1")
        );

        assert_eq!(registry.handle_close_response("repo-1", false), CloseDecision::Wait);
        assert!(!registry.is_quit_in_progress());
        assert_eq!(registry.current_pending_quit_window(), None);
    }

    #[test]
    fn drag_hover_deduplicates_repeated_same_state() {
        let dir = tempfile::tempdir().unwrap();
        let registry = WindowRegistry::new(dir.path().join("windows.json"));
        registry.register_window("main", None, None);

        assert!(registry.set_drag_hover("main", true));
        assert!(!registry.set_drag_hover("main", true));
        assert!(registry.set_drag_hover("main", false));
        assert!(!registry.set_drag_hover("main", false));
        assert!(!registry.set_drag_hover("unknown", true));
    }

    #[test]
    fn pending_restore_repos_are_consumed_once() {
        let dir = tempfile::tempdir().unwrap();
        let registry = WindowRegistry::new(dir.path().join("windows.json"));
        registry.set_pending_restore_repos(vec!["/a".into(), "/b".into()]);
        assert_eq!(registry.take_pending_restore_repos(), vec!["/a", "/b"]);
        assert!(registry.take_pending_restore_repos().is_empty());
    }

    #[test]
    fn concurrent_save_persisted_repos_serializes_tmp_writes() {
        let dir = tempfile::tempdir().unwrap();
        let alpha = dir.path().join("alpha");
        let beta = dir.path().join("beta");
        std::fs::create_dir_all(&alpha).unwrap();
        std::fs::create_dir_all(&beta).unwrap();
        let config = dir.path().join("windows.json");
        let registry = std::sync::Arc::new(WindowRegistry::new(config.clone()));
        registry.register_window("main", Some(repo_string(&alpha)), None);
        registry.register_window("repo-1", Some(repo_string(&beta)), None);

        std::thread::scope(|scope| {
            for _ in 0..8 {
                let reg = std::sync::Arc::clone(&registry);
                scope.spawn(move || {
                    for _ in 0..10 {
                        reg.save_persisted_repos().unwrap();
                    }
                });
            }
        });

        assert_eq!(
            WindowRegistry::load_persisted_repos(&config),
            vec![repo_string(&alpha), repo_string(&beta)]
        );
        let mut tmp_name = config.into_os_string();
        tmp_name.push(".tmp");
        assert!(!PathBuf::from(tmp_name).exists());
    }
}
