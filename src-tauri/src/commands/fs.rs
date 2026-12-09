use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use tauri::{Emitter, State};

use crate::error::AppResult;
use crate::fs::file::TextFileContent;
use crate::fs::search::SearchFilesResponse;
use crate::fs::tree::DirEntry;
use crate::fs::watcher::RepoWatcher;

/// One [`RepoWatcher`] per window label so each window only reacts to its own repository.
#[derive(Default)]
pub struct WatcherState(pub tokio::sync::Mutex<HashMap<String, RepoWatcher>>);

impl WatcherState {
    /// Drops the watcher owned by `label`, releasing the system file handles immediately.
    pub async fn unwatch(&self, label: &str) {
        self.0.lock().await.remove(label);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoChangedPayload {
    fs_changed: bool,
    git_changed: bool,
    paths: Vec<String>,
}

/// Tells the frontend that cached go-to-definition answers are stale. Only a
/// boolean crosses the boundary: the frontend cache is keyed by symbol, so it
/// cannot be patched selectively anyway.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SymbolIndexPayload {
    repo_path: String,
}

/// Keeps the symbol index in step with the filesystem. The existing watcher has
/// already debounced and filtered `paths`, so this reuses that batch instead of
/// running a second FSEvents stream over the same repository. Parsing happens on
/// a blocking thread: it is CPU bound and must stay off the async runtime.
fn refresh_symbol_index(window: tauri::WebviewWindow, repo_path: String, paths: Vec<String>) {
    let repo = std::path::PathBuf::from(&repo_path);
    tauri::async_runtime::spawn(async move {
        let changed = if paths.is_empty() {
            // An empty path list means the watcher dropped events (a branch
            // switch can touch thousands of files), so re-scan instead of
            // guessing which files changed.
            crate::symbols::rebuild_cached(&repo).await
        } else {
            crate::symbols::apply_changes(&repo, paths).await
        };
        if changed {
            let _ = window.emit_to(
                window.label(),
                "symbols:changed",
                SymbolIndexPayload { repo_path },
            );
        }
    });
}

#[tauri::command]
pub async fn list_directory(
    repo_path: String,
    rel_dir: String,
    show_ignored: bool,
) -> AppResult<Vec<DirEntry>> {
    crate::fs::tree::list_directory(Path::new(&repo_path), &rel_dir, show_ignored).await
}
#[tauri::command]
pub async fn create_entry(repo_path: String, rel_path: String, is_dir: bool) -> AppResult<()> {
    crate::fs::tree::create_entry(Path::new(&repo_path), &rel_path, is_dir).await
}
#[tauri::command]
pub async fn rename_entry(repo_path: String, old_rel: String, new_rel: String) -> AppResult<()> {
    crate::fs::tree::rename_entry(Path::new(&repo_path), &old_rel, &new_rel).await
}
#[tauri::command]
pub async fn delete_entry(repo_path: String, rel_path: String) -> AppResult<()> {
    crate::fs::tree::delete_entry(Path::new(&repo_path), &rel_path).await
}
#[tauri::command]
pub async fn reveal_in_finder(repo_path: String, rel_path: String) -> AppResult<()> {
    crate::fs::tree::reveal_in_finder(Path::new(&repo_path), &rel_path).await
}
#[tauri::command]
pub async fn read_text_file(repo_path: String, rel_path: String) -> AppResult<TextFileContent> {
    crate::fs::file::read_text_file(Path::new(&repo_path), &rel_path).await
}
#[tauri::command]
pub async fn stat_repo_paths(repo_path: String, rel_paths: Vec<String>) -> AppResult<Vec<bool>> {
    crate::fs::file::stat_repo_paths(Path::new(&repo_path), &rel_paths).await
}
#[tauri::command]
pub async fn read_repo_image(repo_path: String, rel_path: String) -> AppResult<Option<String>> {
    crate::fs::file::read_repo_image(Path::new(&repo_path), &rel_path).await
}
#[tauri::command]
pub async fn open_external_url(url: String) -> AppResult<()> {
    crate::fs::tree::open_external_url(&url).await
}
#[tauri::command]
pub async fn write_text_file(
    repo_path: String,
    rel_path: String,
    content: String,
) -> AppResult<u64> {
    crate::fs::file::write_text_file(Path::new(&repo_path), &rel_path, &content).await
}
#[tauri::command]
pub async fn watch_repo(
    window: tauri::WebviewWindow,
    state: State<'_, WatcherState>,
    repo_path: String,
) -> AppResult<()> {
    let label = window.label().to_string();
    let watch_path = repo_path.clone();
    let watcher = RepoWatcher::watch(
        Path::new(&repo_path),
        move |fs_changed, git_changed, paths| {
            // The index only cares about working-tree files, so a git-only
            // event (ref update, commit) re-parses nothing.
            if fs_changed {
                refresh_symbol_index(window.clone(), watch_path.clone(), paths.clone());
            }
            let _ = window.emit_to(
                window.label(),
                "repo:changed",
                RepoChangedPayload {
                    fs_changed,
                    git_changed,
                    paths,
                },
            );
        },
    )
    .await?;
    // Replacing the entry drops the previous watcher for this window only.
    state.0.lock().await.insert(label, watcher);
    Ok(())
}
#[tauri::command]
pub async fn list_repo_files(repo_path: String) -> AppResult<Vec<String>> {
    crate::fs::search::list_repo_files(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn search_in_files(
    repo_path: String,
    query: String,
    case_sensitive: bool,
    file_pattern: Option<String>,
    max_results: Option<usize>,
) -> AppResult<SearchFilesResponse> {
    crate::fs::search::search_in_files(
        Path::new(&repo_path),
        &query,
        case_sensitive,
        file_pattern.as_deref(),
        max_results,
    )
    .await
}

/// Builds (or reuses) the repository's symbol index. Called when a repository is
/// activated, so the first `Cmd`-click does not pay the full parse.
#[tauri::command]
pub async fn prepare_symbol_index(repo_path: String) -> AppResult<crate::symbols::SymbolIndexStatus> {
    let index = crate::symbols::ensure_index(Path::new(&repo_path)).await?;
    Ok(index.status())
}

#[tauri::command]
pub fn get_symbol_index_status(
    repo_path: String,
) -> AppResult<Option<crate::symbols::SymbolIndexStatus>> {
    Ok(crate::symbols::cached_index(Path::new(&repo_path)).map(|index| index.status()))
}

/// Resolves every definition site of `symbol`, best candidate first. Returns an
/// empty list when the language is unsupported or the index is not built yet,
/// which the editor treats as "nothing to jump to" rather than an error.
#[tauri::command]
pub async fn goto_definition(
    repo_path: String,
    symbol: String,
    current_file: Option<String>,
) -> AppResult<Vec<crate::symbols::SymbolLocation>> {
    let index = crate::symbols::ensure_index(Path::new(&repo_path)).await?;
    Ok(index.goto_definition(&symbol, current_file.as_deref()))
}

#[tauri::command]
pub async fn get_file_symbols(
    repo_path: String,
    rel_path: String,
) -> AppResult<Vec<crate::symbols::SymbolLocation>> {
    let index = crate::symbols::ensure_index(Path::new(&repo_path)).await?;
    Ok(index.file_outline(&rel_path))
}