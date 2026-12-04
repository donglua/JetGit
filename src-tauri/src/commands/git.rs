use std::path::Path;

use crate::error::{AppError, AppResult};
use crate::git::blame::{self, BlameLine};
use crate::git::branch::{self, BranchInfo, PushPreview, SyncResult};
use crate::git::commit_ops::{self, ResetMode};
use crate::git::compare::{self, BranchCompareResult};
use crate::git::diff::{self, FileDiff};
use crate::git::log::{self, CommitDetail, CommitFileChange, CommitLogItem};
use crate::git::merge::{self, MergeConflictData};
use crate::git::partial_commit::{self, CommitRequest, CommitResult};
use crate::git::runner::GitRunner;
use crate::git::stash::{self, StashDetail, StashEntry};
use crate::git::status::{self, RepoStatus};
use crate::git::tag::{self, TagInfo};

#[tauri::command]
pub async fn get_git_version() -> AppResult<String> {
    GitRunner::check_git_version(None).await
}
#[tauri::command]
pub async fn set_git_executable(path: Option<String>) -> AppResult<String> {
    GitRunner::set_git_executable(path.as_deref()).await
}
#[tauri::command]
pub async fn get_status(repo_path: String) -> AppResult<RepoStatus> {
    status::get_status(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn init_repo(repo_path: String) -> AppResult<()> {
    status::init_repo(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn get_working_diff(
    repo_path: String,
    path: String,
    old_path: Option<String>,
) -> AppResult<FileDiff> {
    diff::get_working_diff(Path::new(&repo_path), &path, old_path.as_deref()).await
}
#[tauri::command]
pub async fn get_commit_diff(
    repo_path: String,
    commit_hash: String,
    path: String,
    old_path: Option<String>,
) -> AppResult<FileDiff> {
    diff::get_commit_diff(
        Path::new(&repo_path),
        &commit_hash,
        &path,
        old_path.as_deref(),
    )
    .await
}
#[tauri::command]
pub async fn compare_refs(
    repo_path: String,
    base_ref: String,
    target_ref: String,
) -> AppResult<BranchCompareResult> {
    compare::compare_refs(Path::new(&repo_path), &base_ref, &target_ref).await
}
#[tauri::command]
pub async fn get_range_diff(
    repo_path: String,
    base_ref: String,
    target_ref: String,
    path: String,
    old_path: Option<String>,
) -> AppResult<FileDiff> {
    diff::get_range_diff(
        Path::new(&repo_path),
        &base_ref,
        &target_ref,
        &path,
        old_path.as_deref(),
    )
    .await
}
#[tauri::command]
pub async fn rollback_file(repo_path: String, path: String, is_untracked: bool) -> AppResult<()> {
    diff::rollback_file(Path::new(&repo_path), &path, is_untracked).await
}
#[tauri::command]
pub async fn rollback_hunk(repo_path: String, path: String, hunk_id: usize) -> AppResult<String> {
    diff::rollback_hunk(Path::new(&repo_path), &path, hunk_id).await
}
#[tauri::command]
pub async fn execute_commit(
    repo_path: String,
    request: CommitRequest,
    commit_and_push: bool,
) -> AppResult<CommitResult> {
    let repo = Path::new(&repo_path);
    let mut result = partial_commit::execute_commit(repo, request).await?;
    if commit_and_push {
        let set_upstream = !branch::has_upstream(repo).await;
        match branch::git_push(repo, set_upstream, None, false).await {
            Ok(output) => result.push_output = Some(format!("{}{}", output.stdout, output.stderr)),
            Err(error) => result.push_error = Some(error.to_string()),
        }
    }
    Ok(result)
}
#[tauri::command]
pub async fn get_last_commit_message(repo_path: String) -> AppResult<String> {
    partial_commit::get_last_commit_message(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn list_branches(repo_path: String) -> AppResult<Vec<BranchInfo>> {
    branch::list_branches(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn checkout_branch(repo_path: String, name: String) -> AppResult<()> {
    branch::checkout_branch(Path::new(&repo_path), &name).await
}
#[tauri::command]
pub async fn create_branch(
    repo_path: String,
    name: String,
    start_point: Option<String>,
    checkout: bool,
) -> AppResult<()> {
    branch::create_branch(
        Path::new(&repo_path),
        &name,
        start_point.as_deref(),
        checkout,
    )
    .await
}
#[tauri::command]
pub async fn delete_branch(repo_path: String, name: String, force: bool) -> AppResult<()> {
    branch::delete_branch(Path::new(&repo_path), &name, force).await
}
#[tauri::command]
pub async fn merge_branch(repo_path: String, name: String) -> AppResult<SyncResult> {
    branch::merge_branch(Path::new(&repo_path), &name).await
}
#[tauri::command]
pub async fn abort_operation(repo_path: String) -> AppResult<()> {
    branch::abort_operation(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn cherry_pick(repo_path: String, hash: String) -> AppResult<SyncResult> {
    commit_ops::cherry_pick(Path::new(&repo_path), &hash).await
}
#[tauri::command]
pub async fn revert_commit(
    repo_path: String,
    hash: String,
    mainline: Option<u32>,
) -> AppResult<SyncResult> {
    commit_ops::revert_commit(Path::new(&repo_path), &hash, mainline).await
}
#[tauri::command]
pub async fn reset_to_commit(
    repo_path: String,
    hash: String,
    mode: ResetMode,
) -> AppResult<()> {
    commit_ops::reset_to_commit(Path::new(&repo_path), &hash, mode).await
}
#[tauri::command]
pub async fn rebase_branch(repo_path: String, onto: String) -> AppResult<SyncResult> {
    commit_ops::rebase_branch(Path::new(&repo_path), &onto).await
}
#[tauri::command]
pub async fn continue_rebase(repo_path: String) -> AppResult<SyncResult> {
    commit_ops::continue_rebase(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn list_tags(repo_path: String) -> AppResult<Vec<TagInfo>> {
    tag::list_tags(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn create_tag(
    repo_path: String,
    name: String,
    target: Option<String>,
    message: Option<String>,
) -> AppResult<()> {
    tag::create_tag(
        Path::new(&repo_path),
        &name,
        target.as_deref(),
        message.as_deref(),
    )
    .await
}
#[tauri::command]
pub async fn delete_tag(repo_path: String, name: String) -> AppResult<()> {
    tag::delete_tag(Path::new(&repo_path), &name).await
}
#[tauri::command]
pub async fn push_tag(
    repo_path: String,
    name: String,
    remote: Option<String>,
) -> AppResult<SyncResult> {
    tag::push_tag(Path::new(&repo_path), &name, remote.as_deref()).await
}
#[tauri::command]
pub async fn list_stashes(repo_path: String) -> AppResult<Vec<StashEntry>> {
    stash::list_stashes(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn create_stash(
    repo_path: String,
    message: Option<String>,
    include_untracked: bool,
) -> AppResult<()> {
    stash::create_stash(Path::new(&repo_path), message.as_deref(), include_untracked).await
}
#[tauri::command]
pub async fn apply_stash(
    repo_path: String,
    reference: String,
    pop: bool,
) -> AppResult<SyncResult> {
    stash::apply_stash(Path::new(&repo_path), &reference, pop).await
}
#[tauri::command]
pub async fn drop_stash(repo_path: String, reference: String) -> AppResult<()> {
    stash::drop_stash(Path::new(&repo_path), &reference).await
}
#[tauri::command]
pub async fn get_stash_detail(repo_path: String, reference: String) -> AppResult<StashDetail> {
    stash::get_stash_detail(Path::new(&repo_path), &reference).await
}
#[tauri::command]
pub async fn get_stash_diff(
    repo_path: String,
    reference: String,
    path: String,
    old_path: Option<String>,
) -> AppResult<FileDiff> {
    diff::get_stash_diff(Path::new(&repo_path), &reference, &path, old_path.as_deref()).await
}
#[tauri::command]
pub async fn git_fetch(repo_path: String) -> AppResult<SyncResult> {
    branch::git_fetch(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn git_pull(repo_path: String, rebase: bool) -> AppResult<SyncResult> {
    branch::git_pull(Path::new(&repo_path), rebase).await
}
#[tauri::command]
pub async fn list_remotes(repo_path: String) -> AppResult<Vec<String>> {
    branch::list_remotes(Path::new(&repo_path)).await
}
#[tauri::command]
pub async fn get_push_preview(
    repo_path: String,
    remote: Option<String>,
) -> AppResult<PushPreview> {
    branch::get_push_preview(Path::new(&repo_path), remote.as_deref()).await
}
#[tauri::command]
pub async fn git_push(
    repo_path: String,
    set_upstream: bool,
    remote: Option<String>,
    force_with_lease: Option<bool>,
) -> AppResult<SyncResult> {
    branch::git_push(
        Path::new(&repo_path),
        set_upstream,
        remote.as_deref(),
        force_with_lease.unwrap_or(false),
    )
    .await
}
#[tauri::command]
pub async fn get_log_page(
    repo_path: String,
    branch_filter: Option<String>,
    search: Option<String>,
    path_filter: Option<String>,
    skip: usize,
    limit: usize,
) -> AppResult<Vec<CommitLogItem>> {
    log::get_log_page(
        Path::new(&repo_path),
        branch_filter.as_deref(),
        search.as_deref(),
        path_filter.as_deref(),
        skip,
        limit,
    )
    .await
}
#[tauri::command]
pub async fn get_file_blame(repo_path: String, path: String) -> AppResult<Vec<BlameLine>> {
    blame::get_file_blame(Path::new(&repo_path), &path).await
}
#[tauri::command]
pub async fn get_commit_detail(repo_path: String, hash: String) -> AppResult<CommitDetail> {
    log::get_commit_detail(Path::new(&repo_path), &hash).await
}
#[tauri::command]
pub async fn get_commit_files(repo_path: String, hash: String) -> AppResult<Vec<CommitFileChange>> {
    log::get_commit_files(Path::new(&repo_path), &hash).await
}
#[tauri::command]
pub async fn get_recent_commit_messages(repo_path: String, limit: usize) -> AppResult<Vec<String>> {
    log::get_recent_commit_messages(Path::new(&repo_path), limit).await
}
#[tauri::command]
pub async fn get_merge_conflict(repo_path: String, path: String) -> AppResult<MergeConflictData> {
    merge::get_merge_conflict(Path::new(&repo_path), &path).await
}
#[tauri::command]
pub async fn apply_merge_resolution(
    repo_path: String,
    path: String,
    resolved_content: String,
) -> AppResult<()> {
    merge::apply_merge_resolution(Path::new(&repo_path), &path, &resolved_content).await
}
#[tauri::command]
pub async fn add_to_gitignore(repo_path: String, pattern: String) -> AppResult<()> {
    if pattern.trim().is_empty() || pattern.contains(['\0', '\n', '\r']) {
        return Err(AppError::InvalidRequest(
            "Invalid .gitignore pattern".into(),
        ));
    }
    let repo = Path::new(&repo_path);
    let existing = match crate::fs::file::read_text_file(repo, ".gitignore").await {
        Ok(file) => file.content,
        Err(AppError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };
    let mut content = existing;
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    content.push_str(&pattern);
    content.push('\n');
    crate::fs::file::write_text_file(repo, ".gitignore", &content).await?;
    Ok(())
}
