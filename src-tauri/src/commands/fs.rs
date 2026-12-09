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
    let watcher = RepoWatcher::watch(
        Path::new(&repo_path),
        move |fs_changed, git_changed, paths| {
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
