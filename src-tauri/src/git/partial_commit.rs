use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};

use crate::error::{AppError, AppResult};
use crate::fs::file::{read_repo_file, resolve_safe_path};
use crate::git::runner::{GitRunOptions, GitRunner};
use crate::git::status::{get_status, RepoState};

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

async fn stage_file(
    repo: &Path,
    index: &Path,
    path: &str,
    mode: &str,
    bytes: Vec<u8>,
) -> AppResult<()> {
    let oid_output = GitRunner::run(
        repo,
        &["hash-object", "-w", "--stdin"],
        options(None, Some(bytes), false),
    )
    .await?;
    let oid = String::from_utf8_lossy(&oid_output.stdout)
        .trim()
        .to_string();
    stage_oid(repo, Some(index), path, mode, &oid).await
}

async fn stage_oid(
    repo: &Path,
    index: Option<&Path>,
    path: &str,
    mode: &str,
    oid: &str,
) -> AppResult<()> {
    let entry = format!("{mode} {oid}\t{path}\0").into_bytes();
    GitRunner::run(
        repo,
        &["update-index", "-z", "--index-info"],
        options(index, Some(entry), false),
    )
    .await?;
    Ok(())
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
    for selection in selections {
        if let Some(old) = selection.old_path.as_deref().filter(|old| *old != selection.path) {
            run(repo, &["update-index", "--force-remove", "--", old], None).await?;
        }
        let literal_path = format!(":(literal){}", selection.path);
        let entries = run(
            repo,
            &["ls-files", "--stage", "-z", "--", &literal_path],
            Some(committed_index),
        )
        .await?;
        let entry = entries.split(|byte| *byte == 0).find(|record| !record.is_empty());
        if let Some(entry) = entry {
            let metadata = entry
                .split(|byte| *byte == b'\t')
                .next()
                .ok_or_else(|| AppError::InvalidRequest("Malformed committed index entry".into()))?;
            let fields = String::from_utf8_lossy(metadata);
            let mut fields = fields.split_whitespace();
            let mode = fields.next().ok_or_else(|| AppError::InvalidRequest("Missing committed mode".into()))?;
            let oid = fields.next().ok_or_else(|| AppError::InvalidRequest("Missing committed object".into()))?;
            stage_oid(repo, None, &selection.path, mode, oid).await?;
        } else {
            run(repo, &["update-index", "--force-remove", "--", &selection.path], None).await?;
        }
    }
    Ok(())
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

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let index = std::env::temp_dir().join(format!("jetgit-index-{}-{nonce}", std::process::id()));
    let _guard = TempIndexGuard(index.clone());
    if !status.is_unborn_head {
        run(repo, &["read-tree", "HEAD"], Some(&index)).await?;
    }

    for selection in &req.selections {
        if let Some(old) = selection
            .old_path
            .as_deref()
            .filter(|old| *old != selection.path)
        {
            resolve_safe_path(repo, old)?;
            run(
                repo,
                &["update-index", "--force-remove", "--", old],
                Some(&index),
            )
            .await?;
        }
        let base_path = selection.old_path.as_deref().unwrap_or(&selection.path);
        let file = match read_repo_file(repo, &selection.path).await? {
            Some(file) => file,
            None => {
                if let FileSelectionMode::Partial {
                    selected_line_indices,
                } = &selection.mode
                {
                    let base = base_text(repo, base_path, status.is_unborn_head).await?;
                    let synthesized = synthesize_partial_content(
                        &base,
                        "",
                        &selected_line_indices.iter().copied().collect(),
                    );
                    if !synthesized.is_empty() {
                        stage_file(repo, &index, &selection.path, "100644", synthesized.into_bytes())
                            .await?;
                        continue;
                    }
                }
                run(
                    repo,
                    &["update-index", "--force-remove", "--", &selection.path],
                    Some(&index),
                )
                .await?;
                continue;
            }
        };
        let bytes = match &selection.mode {
            FileSelectionMode::Full => file.bytes,
            FileSelectionMode::Partial {
                selected_line_indices,
            } => {
                if file.mode == "120000" {
                    return Err(AppError::InvalidRequest(format!(
                        "Cannot partially select a symbolic link: {}",
                        selection.path
                    )));
                }
                let base = base_text(repo, base_path, status.is_unborn_head).await?;
                let working = String::from_utf8(file.bytes)
                    .map_err(|_| AppError::InvalidUtf8(selection.path.clone()))?;
                synthesize_partial_content(
                    &base,
                    &working,
                    &selected_line_indices.iter().copied().collect(),
                )
                .into_bytes()
            }
        };
        stage_file(repo, &index, &selection.path, file.mode, bytes).await?;
    }

    if status.is_unborn_head {
        let staged = run(repo, &["ls-files", "-z"], Some(&index)).await?;
        if staged.is_empty() {
            return Err(AppError::NothingToCommit);
        }
    } else if !req.amend {
        let tree = String::from_utf8(run(repo, &["write-tree"], Some(&index)).await?)
            .map_err(|_| AppError::InvalidRequest("Invalid UTF-8 tree hash from Git".into()))?
            .trim()
            .to_string();
        let head_tree = String::from_utf8(run(repo, &["rev-parse", "HEAD^{tree}"], None).await?)
            .map_err(|_| AppError::InvalidRequest("Invalid UTF-8 HEAD tree hash from Git".into()))?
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
}
