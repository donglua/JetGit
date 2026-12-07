use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};

use crate::error::{AppError, AppResult};
use crate::fs::file::{read_repo_file, resolve_safe_path};
use crate::git::runner::{GitRunOptions, GitRunner};
use crate::git::status::{get_status, RepoState};

const ZERO_OID: &str = "0000000000000000000000000000000000000000";
const LS_FILES_BATCH_SIZE: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileSelectionMode {
    Full,
    Partial { selected_line_indices: Vec<usize> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCommitSelection {
    pub path: String,
    pub old_path: Option<String>,
    pub mode: FileSelectionMode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitRequest {
    pub message: String,
    pub amend: bool,
    pub selections: Vec<FileCommitSelection>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub commit_hash: String,
    pub summary: String,
    pub push_output: Option<String>,
    pub push_error: Option<String>,
}

struct TempIndexGuard(PathBuf);
impl Drop for TempIndexGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_file(self.0.with_extension("lock"));
    }
}

pub fn synthesize_partial_content(
    base: &str,
    working: &str,
    selected_line_indices: &HashSet<usize>,
) -> String {
    let diff = TextDiff::from_lines(base, working);
    let mut output = String::with_capacity(base.len().max(working.len()));
    for (index, change) in diff.iter_all_changes().enumerate() {
        match change.tag() {
            ChangeTag::Equal => output.push_str(change.value()),
            ChangeTag::Insert if selected_line_indices.contains(&index) => {
                output.push_str(change.value())
            }
            ChangeTag::Delete if !selected_line_indices.contains(&index) => {
                output.push_str(change.value())
            }
            _ => {}
        }
    }
    output
}

fn options(index: Option<&Path>, stdin: Option<Vec<u8>>, allow_nonzero: bool) -> GitRunOptions {
    GitRunOptions {
        index_file: index.map(Path::to_path_buf),
        stdin_data: stdin,
        allow_nonzero,
        ..Default::default()
    }
}

async fn run(repo: &Path, args: &[&str], index: Option<&Path>) -> AppResult<Vec<u8>> {
    Ok(GitRunner::run(repo, args, options(index, None, false))
        .await?
        .stdout)
}

async fn base_text(repo: &Path, path: &str, unborn: bool) -> AppResult<String> {
    if unborn {
        return Ok(String::new());
    }
    let object = format!("HEAD:{path}");
    let output = GitRunner::run(
        repo,
        &["cat-file", "blob", &object],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code != 0 {
        return Ok(String::new());
    }
    String::from_utf8(output.stdout).map_err(|_| AppError::InvalidUtf8(path.into()))
}

fn ensure_existing_parent_sync(canonical_repo: &Path, target: &Path) -> AppResult<()> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::InvalidRequest("Invalid target path".into()))?;
    let mut ancestor = parent;
    loop {
        match std::fs::canonicalize(ancestor) {
            Ok(canonical) => {
                if !canonical.starts_with(canonical_repo) {
                    return Err(AppError::InvalidRequest(
                        "Target escapes repository through a symlink".into(),
                    ));
                }
                return Ok(());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor.parent().ok_or_else(|| {
                    AppError::InvalidRequest("Target has no existing parent".into())
                })?;
            }
            Err(error) => return Err(error.into()),
        }
    }
}

fn can_batch_stdin_paths(rel_path: &str) -> bool {
    !rel_path
        .chars()
        .any(|c| matches!(c, '\n' | '\r' | '"' | '\\'))
}

enum FullInspection {
    Deleted,
    BatchPath { mode: &'static str },
    FallbackStdin { mode: &'static str, bytes: Vec<u8> },
}

enum PreparedSelection {
    Delete,
    BatchPath { index: usize, mode: &'static str },
    Staged { mode: &'static str, oid: String },
}

async fn hash_stdin_bytes(repo: &Path, bytes: Vec<u8>) -> AppResult<String> {
    let oid_output = GitRunner::run(
        repo,
        &["hash-object", "-w", "--stdin"],
        options(None, Some(bytes), false),
    )
    .await?;
    Ok(String::from_utf8_lossy(&oid_output.stdout)
        .trim()
        .to_string())
}

async fn hash_stdin_paths(repo: &Path, paths: &[&str]) -> AppResult<Vec<String>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let total_bytes: usize = paths.iter().map(|p| p.len() + 1).sum();
    let mut stdin = Vec::with_capacity(total_bytes);
    for path in paths {
        stdin.extend_from_slice(path.as_bytes());
        stdin.push(b'\n');
    }
    let output = GitRunner::run(
        repo,
        &["hash-object", "-w", "--stdin-paths"],
        options(None, Some(stdin), false),
    )
    .await?;
    let stdout = String::from_utf8(output.stdout)
        .map_err(|_| AppError::InvalidRequest("Invalid UTF-8 OID from Git".into()))?;
    let oids: Vec<String> = stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    if oids.len() != paths.len() {
        return Err(AppError::InvalidRequest(format!(
            "git hash-object --stdin-paths returned {} OIDs for {} paths",
            oids.len(),
            paths.len()
        )));
    }
    Ok(oids)
}

async fn apply_index_info(repo: &Path, index: Option<&Path>, buf: Vec<u8>) -> AppResult<()> {
    if buf.is_empty() {
        return Ok(());
    }
    GitRunner::run(
        repo,
        &["update-index", "-z", "--index-info"],
        options(index, Some(buf), false),
    )
    .await?;
    Ok(())
}

fn push_index_delete(buf: &mut Vec<u8>, path: &str) {
    buf.extend_from_slice(format!("0 {ZERO_OID}\t{path}\0").as_bytes());
}

fn push_index_entry(buf: &mut Vec<u8>, mode: &str, oid: &str, path: &str) {
    buf.extend_from_slice(format!("{mode} {oid}\t{path}\0").as_bytes());
}

async fn commit_result(repo: &Path) -> AppResult<CommitResult> {
    let output = run(repo, &["log", "-1", "--format=%H%x1f%s"], None).await?;
    let text = String::from_utf8_lossy(&output);
    let (hash, summary) = text
        .trim_end()
        .split_once('\u{1f}')
        .ok_or_else(|| AppError::InvalidRequest("Could not read new commit".into()))?;
    Ok(CommitResult {
        commit_hash: hash.into(),
        summary: summary.into(),
        push_output: None,
        push_error: None,
    })
}

async fn sync_selected_paths_to_real_index(
    repo: &Path,
    committed_index: &Path,
    selections: &[FileCommitSelection],
) -> AppResult<()> {
    let mut seen = HashSet::new();
    let mut query_paths = Vec::new();
    for selection in selections {
        if let Some(old) = selection
            .old_path
            .as_deref()
            .filter(|old| *old != selection.path)
        {
            if seen.insert(old) {
                query_paths.push(format!(":(literal){old}"));
            }
        }
        if seen.insert(selection.path.as_str()) {
            query_paths.push(format!(":(literal){}", selection.path));
        }
    }
    if query_paths.is_empty() {
        return Ok(());
    }

    let mut committed_entries: HashMap<String, (String, String)> = HashMap::new();
    for chunk in query_paths.chunks(LS_FILES_BATCH_SIZE) {
        let mut args = Vec::with_capacity(4 + chunk.len());
        args.extend_from_slice(&["ls-files", "--stage", "-z", "--"]);
        for pathspec in chunk {
            args.push(pathspec.as_str());
        }
        let entries = run(repo, &args, Some(committed_index)).await?;
        for record in entries.split(|byte| *byte == 0).filter(|r| !r.is_empty()) {
            let tab = record
                .iter()
                .position(|byte| *byte == b'\t')
                .ok_or_else(|| {
                    AppError::InvalidRequest("Malformed committed index entry".into())
                })?;
            let metadata = String::from_utf8_lossy(&record[..tab]);
            let mut fields = metadata.split_whitespace();
            let mode = fields
                .next()
                .ok_or_else(|| AppError::InvalidRequest("Missing committed mode".into()))?;
            let oid = fields
                .next()
                .ok_or_else(|| AppError::InvalidRequest("Missing committed object".into()))?;
            let path = String::from_utf8(record[tab + 1..].to_vec()).map_err(|_| {
                AppError::InvalidRequest("Invalid UTF-8 path in committed index".into())
            })?;
            committed_entries.insert(path, (mode.to_string(), oid.to_string()));
        }
    }

    let mut buf = Vec::new();
    for selection in selections {
        if let Some(old) = selection
            .old_path
            .as_deref()
            .filter(|old| *old != selection.path)
        {
            if let Some((mode, oid)) = committed_entries.get(old) {
                push_index_entry(&mut buf, mode, oid, old);
            } else {
                push_index_delete(&mut buf, old);
            }
        }
        if let Some((mode, oid)) = committed_entries.get(&selection.path) {
            push_index_entry(&mut buf, mode, oid, &selection.path);
        } else {
            push_index_delete(&mut buf, &selection.path);
        }
    }

    apply_index_info(repo, None, buf).await
}

pub async fn execute_commit(repo: &Path, req: CommitRequest) -> AppResult<CommitResult> {
    if req.message.trim().is_empty() {
        return Err(AppError::InvalidRequest(
            "Commit message cannot be empty".into(),
        ));
    }
    let status = get_status(repo).await?;
    if !status.is_git_repo {
        return Err(AppError::NotAGitRepo(repo.display().to_string()));
    }
    if !status.conflicts.is_empty() {
        return Err(AppError::ConflictState);
    }
    if matches!(
        status.state,
        RepoState::Merging | RepoState::CherryPicking | RepoState::Reverting
    ) {
        if req.amend {
            return Err(AppError::InvalidRequest(
                "Cannot amend during a merge, cherry-pick, or revert".into(),
            ));
        }
        GitRunner::run(
            repo,
            &["commit", "-F", "-"],
            options(None, Some(req.message.into_bytes()), false),
        )
        .await?;
        crate::git::log::invalidate_log_cache(repo);
        return commit_result(repo).await;
    }
    if req.amend && status.is_unborn_head {
        return Err(AppError::InvalidRequest(
            "Cannot amend without an existing commit".into(),
        ));
    }
    if status.is_unborn_head && req.selections.is_empty() {
        return Err(AppError::NothingToCommit);
    }

    for selection in &req.selections {
        if let Some(old) = selection
            .old_path
            .as_deref()
            .filter(|old| *old != selection.path)
        {
            resolve_safe_path(repo, old)?;
        }
        resolve_safe_path(repo, &selection.path)?;
    }

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let index = std::env::temp_dir().join(format!("jetgit-index-{}-{nonce}", std::process::id()));
    let _guard = TempIndexGuard(index.clone());
    if !status.is_unborn_head {
        run(repo, &["read-tree", "HEAD"], Some(&index)).await?;
    }

    let full_paths: Vec<(usize, String)> = req
        .selections
        .iter()
        .enumerate()
        .filter_map(|(idx, selection)| match selection.mode {
            FileSelectionMode::Full => Some((idx, selection.path.clone())),
            FileSelectionMode::Partial { .. } => None,
        })
        .collect();

    let repo_owned = repo.to_path_buf();
    let full_inspections = if full_paths.is_empty() {
        Vec::new()
    } else {
        tokio::task::spawn_blocking(move || -> AppResult<Vec<(usize, FullInspection)>> {
            let canonical_repo = std::fs::canonicalize(&repo_owned)?;
            let mut results = Vec::with_capacity(full_paths.len());
            for (idx, rel_path) in full_paths {
                let target = resolve_safe_path(&repo_owned, &rel_path)?;
                ensure_existing_parent_sync(&canonical_repo, &target)?;
                let metadata = match std::fs::symlink_metadata(&target) {
                    Ok(metadata) => metadata,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        results.push((idx, FullInspection::Deleted));
                        continue;
                    }
                    Err(error) => return Err(error.into()),
                };
                if metadata.file_type().is_symlink() {
                    let link_target = std::fs::read_link(&target)?;
                    #[cfg(unix)]
                    let bytes = {
                        use std::os::unix::ffi::OsStrExt;
                        link_target.as_os_str().as_bytes().to_vec()
                    };
                    #[cfg(not(unix))]
                    let bytes = link_target.to_string_lossy().into_owned().into_bytes();
                    results.push((
                        idx,
                        FullInspection::FallbackStdin {
                            mode: "120000",
                            bytes,
                        },
                    ));
                    continue;
                }

                let canonical = std::fs::canonicalize(&target)?;
                if !canonical.starts_with(&canonical_repo) {
                    return Err(AppError::InvalidRequest(
                        "Target escapes repository through a symlink".into(),
                    ));
                }
                let canonical_meta = std::fs::metadata(&canonical)?;
                #[cfg(unix)]
                let mode = {
                    use std::os::unix::fs::PermissionsExt;
                    if canonical_meta.permissions().mode() & 0o111 != 0 {
                        "100755"
                    } else {
                        "100644"
                    }
                };
                #[cfg(not(unix))]
                let mode = "100644";

                if can_batch_stdin_paths(&rel_path) && canonical_meta.is_file() {
                    results.push((idx, FullInspection::BatchPath { mode }));
                } else {
                    let bytes = std::fs::read(&canonical)?;
                    results.push((idx, FullInspection::FallbackStdin { mode, bytes }));
                }
            }
            Ok(results)
        })
        .await
        .map_err(|e| AppError::InvalidRequest(format!("File inspection task failed: {e}")))??
    };

    let mut prepared: Vec<Option<PreparedSelection>> =
        (0..req.selections.len()).map(|_| None).collect();
    let mut batch_paths: Vec<&str> = Vec::new();

    for (idx, inspection) in full_inspections {
        match inspection {
            FullInspection::Deleted => {
                prepared[idx] = Some(PreparedSelection::Delete);
            }
            FullInspection::BatchPath { mode } => {
                let batch_index = batch_paths.len();
                batch_paths.push(req.selections[idx].path.as_str());
                prepared[idx] = Some(PreparedSelection::BatchPath {
                    index: batch_index,
                    mode,
                });
            }
            FullInspection::FallbackStdin { mode, bytes } => {
                let oid = hash_stdin_bytes(repo, bytes).await?;
                prepared[idx] = Some(PreparedSelection::Staged { mode, oid });
            }
        }
    }

    let batch_oids = hash_stdin_paths(repo, &batch_paths).await?;

    for (idx, selection) in req.selections.iter().enumerate() {
        let FileSelectionMode::Partial {
            selected_line_indices,
        } = &selection.mode
        else {
            continue;
        };
        let base_path = selection.old_path.as_deref().unwrap_or(&selection.path);
        let (base, file) = tokio::try_join!(
            base_text(repo, base_path, status.is_unborn_head),
            read_repo_file(repo, &selection.path),
        )?;
        let selected_set: HashSet<usize> = selected_line_indices.iter().copied().collect();
        match file {
            None => {
                let synthesized = tokio::task::spawn_blocking(move || {
                    synthesize_partial_content(&base, "", &selected_set)
                })
                .await
                .map_err(|e| {
                    AppError::InvalidRequest(format!("Partial content synthesis failed: {e}"))
                })?;
                if !synthesized.is_empty() {
                    let oid = hash_stdin_bytes(repo, synthesized.into_bytes()).await?;
                    prepared[idx] = Some(PreparedSelection::Staged {
                        mode: "100644",
                        oid,
                    });
                } else {
                    prepared[idx] = Some(PreparedSelection::Delete);
                }
            }
            Some(file) => {
                if file.mode == "120000" {
                    return Err(AppError::InvalidRequest(format!(
                        "Cannot partially select a symbolic link: {}",
                        selection.path
                    )));
                }
                let working = String::from_utf8(file.bytes)
                    .map_err(|_| AppError::InvalidUtf8(selection.path.clone()))?;
                let synthesized = tokio::task::spawn_blocking(move || {
                    synthesize_partial_content(&base, &working, &selected_set)
                })
                .await
                .map_err(|e| {
                    AppError::InvalidRequest(format!("Partial content synthesis failed: {e}"))
                })?;
                let oid = hash_stdin_bytes(repo, synthesized.into_bytes()).await?;
                prepared[idx] = Some(PreparedSelection::Staged {
                    mode: file.mode,
                    oid,
                });
            }
        }
    }

    let mut index_info_buf = Vec::new();
    for (idx, selection) in req.selections.iter().enumerate() {
        if let Some(old) = selection
            .old_path
            .as_deref()
            .filter(|old| *old != selection.path)
        {
            push_index_delete(&mut index_info_buf, old);
        }
        match prepared[idx].as_ref() {
            Some(PreparedSelection::Delete) | None => {
                push_index_delete(&mut index_info_buf, &selection.path);
            }
            Some(PreparedSelection::BatchPath { index, mode }) => {
                push_index_entry(&mut index_info_buf, mode, &batch_oids[*index], &selection.path);
            }
            Some(PreparedSelection::Staged { mode, oid }) => {
                push_index_entry(&mut index_info_buf, mode, oid, &selection.path);
            }
        }
    }
    apply_index_info(repo, Some(&index), index_info_buf).await?;

    if status.is_unborn_head {
        let staged = run(repo, &["ls-files", "-z"], Some(&index)).await?;
        if staged.is_empty() {
            return Err(AppError::NothingToCommit);
        }
    } else if !req.amend {
        let (tree_out, head_tree_out) = tokio::try_join!(
            run(repo, &["write-tree"], Some(&index)),
            GitRunner::run(
                repo,
                &["rev-parse", "HEAD^{tree}"],
                GitRunOptions {
                    read_only: true,
                    ..Default::default()
                },
            ),
        )?;
        let tree = String::from_utf8(tree_out)
            .map_err(|_| AppError::InvalidRequest("Invalid UTF-8 tree hash from Git".into()))?
            .trim()
            .to_string();
        let head_tree = String::from_utf8(head_tree_out.stdout)
            .map_err(|_| {
                AppError::InvalidRequest("Invalid UTF-8 HEAD tree hash from Git".into())
            })?
            .trim()
            .to_string();
        if tree == head_tree {
            return Err(AppError::NothingToCommit);
        }
    }

    let args = if req.amend {
        vec!["commit", "--amend", "-F", "-"]
    } else {
        vec!["commit", "-F", "-"]
    };
    GitRunner::run(
        repo,
        &args,
        options(Some(&index), Some(req.message.into_bytes()), false),
    )
    .await?;
    // The commit has already updated refs; later index-sync failures must not
    // leave the log cache pointing at the pre-commit history.
    crate::git::log::invalidate_log_cache(repo);
    sync_selected_paths_to_real_index(repo, &index, &req.selections).await?;
    commit_result(repo).await
}

pub async fn get_last_commit_message(repo: &Path) -> AppResult<String> {
    let output = run(repo, &["log", "-1", "--format=%B"], None).await?;
    Ok(String::from_utf8_lossy(&output)
        .trim_end_matches('\n')
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::diff::compute_hunks;
    use tempfile::TempDir;

    async fn git(repo: &Path, args: &[&str]) -> Vec<u8> {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?}: {error}"))
            .stdout
    }
    async fn init() -> TempDir {
        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init", "--quiet"]).await;
        git(temp.path(), &["config", "user.name", "JetGit Tests"]).await;
        git(
            temp.path(),
            &["config", "user.email", "jetgit@example.invalid"],
        )
        .await;
        temp
    }
    fn text(output: Vec<u8>) -> String {
        String::from_utf8(output).unwrap()
    }
    fn indices(
        base: &str,
        working: &str,
        predicate: impl Fn(usize, ChangeTag, &str) -> bool,
    ) -> Vec<usize> {
        TextDiff::from_lines(base, working)
            .iter_all_changes()
            .enumerate()
            .filter_map(|(index, change)| {
                predicate(index, change.tag(), change.value()).then_some(index)
            })
            .collect()
    }

    #[test]
    fn synthesizes_partial_hunks_and_single_lines_preserving_crlf_and_no_trailing_newline() {
        let base = "a\r\nb\r\nc";
        let working = "a\r\nB\r\nc";
        let diff = TextDiff::from_lines(base, working);
        let selected = diff
            .iter_all_changes()
            .enumerate()
            .filter_map(|(index, change)| {
                (change.value() == "B\r\n" || change.value() == "b\r\n").then_some(index)
            })
            .collect();
        assert_eq!(
            synthesize_partial_content(base, working, &selected),
            "a\r\nB\r\nc"
        );
        assert_eq!(
            synthesize_partial_content(base, working, &HashSet::new()),
            base
        );
        let all = indices(base, working, |_, tag, _| tag != ChangeTag::Equal);
        assert_eq!(
            synthesize_partial_content(base, working, &all.into_iter().collect()),
            working
        );
    }

    #[tokio::test]
    async fn commits_only_selected_hunk_and_lines_leaving_unchecked_changes_in_worktree() {
        let temp = init().await;
        let base_a = "zero\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n";
        let base_b = "b0\n";
        tokio::fs::write(temp.path().join("a.txt"), base_a)
            .await
            .unwrap();
        tokio::fs::write(temp.path().join("b.txt"), base_b)
            .await
            .unwrap();
        git(temp.path(), &["add", "-A"]).await;
        git(temp.path(), &["commit", "--quiet", "-m", "base"]).await;
        let work_a = base_a
            .replace("zero\n", "ZERO\n")
            .replace("eleven\n", "ELEVEN\n");
        let work_b = "b0\nB1\nB2\nB3\n";
        tokio::fs::write(temp.path().join("a.txt"), &work_a)
            .await
            .unwrap();
        tokio::fs::write(temp.path().join("b.txt"), work_b)
            .await
            .unwrap();
        let first_hunk = compute_hunks(base_a, &work_a)[0]
            .lines
            .iter()
            .filter(|line| line.tag != crate::git::diff::DiffLineTag::Equal)
            .map(|line| line.line_index)
            .collect::<Vec<_>>();
        let b_lines = indices(base_b, work_b, |_, tag, value| {
            tag != ChangeTag::Equal && value == "B1\n"
        });
        let before_a = tokio::fs::read(temp.path().join("a.txt")).await.unwrap();
        let before_b = tokio::fs::read(temp.path().join("b.txt")).await.unwrap();
        execute_commit(
            temp.path(),
            CommitRequest {
                message: "partial".into(),
                amend: false,
                selections: vec![
                    FileCommitSelection {
                        path: "a.txt".into(),
                        old_path: None,
                        mode: FileSelectionMode::Partial {
                            selected_line_indices: first_hunk,
                        },
                    },
                    FileCommitSelection {
                        path: "b.txt".into(),
                        old_path: None,
                        mode: FileSelectionMode::Partial {
                            selected_line_indices: b_lines,
                        },
                    },
                ],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            text(git(temp.path(), &["show", "HEAD:a.txt"]).await),
            base_a.replace("zero\n", "ZERO\n")
        );
        assert_eq!(
            text(git(temp.path(), &["show", "HEAD:b.txt"]).await),
            "b0\nB1\n"
        );
        assert_eq!(
            tokio::fs::read(temp.path().join("a.txt")).await.unwrap(),
            before_a
        );
        assert_eq!(
            tokio::fs::read(temp.path().join("b.txt")).await.unwrap(),
            before_b
        );
    }

    #[tokio::test]
    async fn initial_commit_on_unborn_head_and_preserves_executable_mode_and_deletions() {
        let temp = init().await;
        tokio::fs::write(temp.path().join("run.sh"), "#!/bin/sh\necho ok\n")
            .await
            .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                temp.path().join("run.sh"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
        }
        tokio::fs::write(temp.path().join("delete.txt"), "delete\n")
            .await
            .unwrap();
        execute_commit(
            temp.path(),
            CommitRequest {
                message: "initial".into(),
                amend: false,
                selections: ["run.sh", "delete.txt"]
                    .iter()
                    .map(|path| FileCommitSelection {
                        path: (*path).into(),
                        old_path: None,
                        mode: FileSelectionMode::Full,
                    })
                    .collect(),
            },
        )
        .await
        .unwrap();
        tokio::fs::remove_file(temp.path().join("delete.txt"))
            .await
            .unwrap();
        execute_commit(
            temp.path(),
            CommitRequest {
                message: "delete".into(),
                amend: false,
                selections: vec![FileCommitSelection {
                    path: "delete.txt".into(),
                    old_path: None,
                    mode: FileSelectionMode::Full,
                }],
            },
        )
        .await
        .unwrap();
        let tree = text(git(temp.path(), &["ls-tree", "HEAD"]).await);
        assert!(tree.contains("100755"));
        assert!(!tree.contains("delete.txt"));
    }

    #[tokio::test]
    async fn amends_previous_commit_with_additional_partial_change() {
        let temp = init().await;
        tokio::fs::write(temp.path().join("a.txt"), "a\n")
            .await
            .unwrap();
        git(temp.path(), &["add", "-A"]).await;
        git(temp.path(), &["commit", "--quiet", "-m", "base"]).await;
        tokio::fs::write(temp.path().join("a.txt"), "a\nb\nc\n")
            .await
            .unwrap();
        let selected = indices("a\n", "a\nb\nc\n", |_, tag, value| {
            tag != ChangeTag::Equal && value == "b\n"
        });
        execute_commit(
            temp.path(),
            CommitRequest {
                message: "amended".into(),
                amend: true,
                selections: vec![FileCommitSelection {
                    path: "a.txt".into(),
                    old_path: None,
                    mode: FileSelectionMode::Partial {
                        selected_line_indices: selected,
                    },
                }],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            text(git(temp.path(), &["show", "HEAD:a.txt"]).await),
            "a\nb\n"
        );
        assert_eq!(
            text(git(temp.path(), &["log", "-1", "--format=%s"]).await).trim(),
            "amended"
        );
        assert_eq!(
            tokio::fs::read_to_string(temp.path().join("a.txt"))
                .await
                .unwrap(),
            "a\nb\nc\n"
        );
    }

    #[tokio::test]
    async fn preserves_unselected_pre_staged_changes_in_the_real_index() {
        let temp = init().await;
        tokio::fs::write(temp.path().join("a.txt"), "a\n").await.unwrap();
        tokio::fs::write(temp.path().join("b.txt"), "b\n").await.unwrap();
        git(temp.path(), &["add", "-A"]).await;
        git(temp.path(), &["commit", "--quiet", "-m", "base"]).await;

        tokio::fs::write(temp.path().join("a.txt"), "selected\n").await.unwrap();
        tokio::fs::write(temp.path().join("b.txt"), "already staged\n").await.unwrap();
        git(temp.path(), &["add", "b.txt"]).await;

        execute_commit(temp.path(), CommitRequest {
            message: "selected only".into(),
            amend: false,
            selections: vec![FileCommitSelection {
                path: "a.txt".into(), old_path: None, mode: FileSelectionMode::Full,
            }],
        }).await.unwrap();

        assert_eq!(text(git(temp.path(), &["show", "HEAD:a.txt"]).await), "selected\n");
        assert_eq!(text(git(temp.path(), &["show", "HEAD:b.txt"]).await), "b\n");
        let staged = text(git(temp.path(), &["diff", "--cached", "--name-only"]).await);
        assert!(staged.lines().any(|path| path == "b.txt"), "b.txt must remain staged: {staged}");
        assert_eq!(tokio::fs::read_to_string(temp.path().join("b.txt")).await.unwrap(), "already staged\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn commits_a_symlink_as_link_text_without_reading_its_target() {
        use std::os::unix::fs::symlink;

        let temp = init().await;
        tokio::fs::write(temp.path().join("target.txt"), "target contents\n").await.unwrap();
        symlink("target.txt", temp.path().join("link")).unwrap();

        execute_commit(temp.path(), CommitRequest {
            message: "add symlink".into(),
            amend: false,
            selections: vec![FileCommitSelection {
                path: "link".into(), old_path: None, mode: FileSelectionMode::Full,
            }],
        }).await.unwrap();

        assert_eq!(text(git(temp.path(), &["show", "HEAD:link"]).await), "target.txt");
        let tree = text(git(temp.path(), &["ls-tree", "HEAD", "link"]).await);
        assert!(tree.starts_with("120000"), "expected symlink mode: {tree}");
    }

    #[tokio::test]
    async fn commits_partial_changes_on_renamed_and_comma_named_files() {
        let temp = init().await;
        tokio::fs::write(temp.path().join("old,name.txt"), "one\ntwo\n")
            .await
            .unwrap();
        git(temp.path(), &["add", "-A"]).await;
        git(temp.path(), &["commit", "--quiet", "-m", "base"]).await;

        git(temp.path(), &["mv", "old,name.txt", "new,name.txt"]).await;
        tokio::fs::write(temp.path().join("new,name.txt"), "ONE\ntwo\nTHREE\n")
            .await
            .unwrap();

        let selected = indices("one\ntwo\n", "ONE\ntwo\nTHREE\n", |_, tag, value| {
            tag != ChangeTag::Equal && (value == "one\n" || value == "ONE\n")
        });
        execute_commit(
            temp.path(),
            CommitRequest {
                message: "partial rename".into(),
                amend: false,
                selections: vec![FileCommitSelection {
                    path: "new,name.txt".into(),
                    old_path: Some("old,name.txt".into()),
                    mode: FileSelectionMode::Partial {
                        selected_line_indices: selected,
                    },
                }],
            },
        )
        .await
        .unwrap();

        assert_eq!(
            text(git(temp.path(), &["show", "HEAD:new,name.txt"]).await),
            "ONE\ntwo\n"
        );
        let tree = text(git(temp.path(), &["ls-tree", "HEAD"]).await);
        assert!(!tree.contains("old,name.txt"));
    }

    #[tokio::test]
    async fn batched_partial_commit_handles_many_files_renames_deletes_and_partial_lines() {
        let temp = init().await;
        let repo = temp.path();

        for i in 0..15 {
            let name = if i == 0 {
                "mod_00, 中文.txt".to_string()
            } else {
                format!("mod_{i:02}.txt")
            };
            tokio::fs::write(repo.join(name), format!("base {i}\n"))
                .await
                .unwrap();
        }
        tokio::fs::write(repo.join("old_rename.txt"), "rename body\n")
            .await
            .unwrap();
        tokio::fs::write(repo.join("to_delete.txt"), "gone soon\n")
            .await
            .unwrap();
        let partial_base =
            "zero\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n";
        tokio::fs::write(repo.join("partial.txt"), partial_base)
            .await
            .unwrap();
        tokio::fs::write(repo.join("pre_staged.txt"), "pre0\n")
            .await
            .unwrap();

        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "base"]).await;

        let mut selections = Vec::new();
        for i in 0..15 {
            let name = if i == 0 {
                "mod_00, 中文.txt".to_string()
            } else {
                format!("mod_{i:02}.txt")
            };
            tokio::fs::write(repo.join(&name), format!("modified {i}\n"))
                .await
                .unwrap();
            selections.push(FileCommitSelection {
                path: name,
                old_path: None,
                mode: FileSelectionMode::Full,
            });
        }
        for i in 0..15 {
            let name = if i == 0 {
                "new_00, 新增文件.txt".to_string()
            } else {
                format!("new_{i:02}.txt")
            };
            tokio::fs::write(repo.join(&name), format!("created {i}\n"))
                .await
                .unwrap();
            selections.push(FileCommitSelection {
                path: name,
                old_path: None,
                mode: FileSelectionMode::Full,
            });
        }

        tokio::fs::write(repo.join("run_30.sh"), "#!/bin/sh\necho 30\n")
            .await
            .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                repo.join("run_30.sh"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
        }
        selections.push(FileCommitSelection {
            path: "run_30.sh".into(),
            old_path: None,
            mode: FileSelectionMode::Full,
        });

        git(repo, &["mv", "old_rename.txt", "new rename,中文.txt"]).await;
        tokio::fs::write(repo.join("new rename,中文.txt"), "renamed body\n")
            .await
            .unwrap();
        selections.push(FileCommitSelection {
            path: "new rename,中文.txt".into(),
            old_path: Some("old_rename.txt".into()),
            mode: FileSelectionMode::Full,
        });

        tokio::fs::remove_file(repo.join("to_delete.txt"))
            .await
            .unwrap();
        selections.push(FileCommitSelection {
            path: "to_delete.txt".into(),
            old_path: None,
            mode: FileSelectionMode::Full,
        });

        let partial_work = partial_base
            .replace("zero\n", "ZERO\n")
            .replace("eleven\n", "ELEVEN\n");
        tokio::fs::write(repo.join("partial.txt"), &partial_work)
            .await
            .unwrap();
        let first_hunk_indices: Vec<usize> = compute_hunks(partial_base, &partial_work)[0]
            .lines
            .iter()
            .filter(|line| line.tag != crate::git::diff::DiffLineTag::Equal)
            .map(|line| line.line_index)
            .collect();
        selections.push(FileCommitSelection {
            path: "partial.txt".into(),
            old_path: None,
            mode: FileSelectionMode::Partial {
                selected_line_indices: first_hunk_indices,
            },
        });

        // Unselected pre-staged file must survive in the real index.
        tokio::fs::write(repo.join("pre_staged.txt"), "pre1\n")
            .await
            .unwrap();
        git(repo, &["add", "pre_staged.txt"]).await;

        execute_commit(
            repo,
            CommitRequest {
                message: "batched commit".into(),
                amend: false,
                selections,
            },
        )
        .await
        .unwrap();

        for i in 0..15 {
            let mod_name = if i == 0 {
                "mod_00, 中文.txt".to_string()
            } else {
                format!("mod_{i:02}.txt")
            };
            let new_name = if i == 0 {
                "new_00, 新增文件.txt".to_string()
            } else {
                format!("new_{i:02}.txt")
            };
            assert_eq!(
                text(git(repo, &["show", &format!("HEAD:{mod_name}")]).await),
                format!("modified {i}\n")
            );
            assert_eq!(
                text(git(repo, &["show", &format!("HEAD:{new_name}")]).await),
                format!("created {i}\n")
            );
        }

        let tree = text(git(repo, &["ls-tree", "-z", "HEAD"]).await);
        assert!(tree.contains("100755"));
        assert!(!tree.contains("old_rename.txt"));
        assert!(!tree.contains("to_delete.txt"));
        assert_eq!(
            text(git(repo, &["show", "HEAD:new rename,中文.txt"]).await),
            "renamed body\n"
        );
        assert_eq!(
            text(git(repo, &["show", "HEAD:partial.txt"]).await),
            partial_base.replace("zero\n", "ZERO\n")
        );
        assert_eq!(
            tokio::fs::read_to_string(repo.join("partial.txt"))
                .await
                .unwrap(),
            partial_work
        );

        let cached = text(git(repo, &["diff", "--cached", "--name-only"]).await);
        assert_eq!(cached.lines().collect::<Vec<_>>(), vec!["pre_staged.txt"]);
        let unstaged = text(git(repo, &["diff", "--name-only"]).await);
        assert_eq!(unstaged.lines().collect::<Vec<_>>(), vec!["partial.txt"]);
    }

    #[tokio::test]
    async fn index_sync_failure_after_commit_still_invalidates_log_cache() {
        let temp = init().await;
        let repo = temp.path();
        tokio::fs::write(repo.join("a.txt"), "base\n")
            .await
            .unwrap();
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "base"]).await;
        assert_eq!(
            crate::git::log::get_log_page(repo, None, None, None, 0, 10)
                .await
                .unwrap()
                .len(),
            1
        );

        tokio::fs::write(repo.join("a.txt"), "new\n").await.unwrap();
        tokio::fs::write(repo.join(".git/index.lock"), "held by test")
            .await
            .unwrap();
        let result = execute_commit(
            repo,
            CommitRequest {
                message: "commit before index sync failure".into(),
                amend: false,
                selections: vec![FileCommitSelection {
                    path: "a.txt".into(),
                    old_path: None,
                    mode: FileSelectionMode::Full,
                }],
            },
        )
        .await;
        assert!(result.is_err(), "real index lock should fail the sync");
        tokio::fs::remove_file(repo.join(".git/index.lock"))
            .await
            .unwrap();

        assert_eq!(
            text(git(repo, &["log", "-1", "--format=%s"]).await).trim(),
            "commit before index sync failure"
        );
        let items = crate::git::log::get_log_page(repo, None, None, None, 0, 10)
            .await
            .unwrap();
        assert_eq!(items[0].subject, "commit before index sync failure");
    }
}
