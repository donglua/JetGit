use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::runner::{GitRunOptions, GitRunner};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RepoState {
    #[default]
    Normal,
    Merging,
    Rebasing,
    CherryPicking,
    Reverting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeKind {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub kind: FileChangeKind,
    pub index_status: char,
    pub worktree_status: char,
    pub conflict_code: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ParsedPorcelainStatus {
    pub branch: Option<String>,
    pub head_oid: Option<String>,
    pub is_unborn_head: bool,
    pub is_detached: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub changes: Vec<FileChange>,
    pub untracked: Vec<FileChange>,
    pub conflicts: Vec<FileChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub is_git_repo: bool,
    pub repo_root: String,
    pub branch: Option<String>,
    pub head_oid: Option<String>,
    pub is_unborn_head: bool,
    pub is_detached: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub state: RepoState,
    pub changes: Vec<FileChange>,
    pub untracked: Vec<FileChange>,
    pub conflicts: Vec<FileChange>,
}

impl RepoStatus {
    fn not_git(repo: &Path) -> Self {
        Self {
            is_git_repo: false,
            repo_root: repo.display().to_string(),
            branch: None,
            head_oid: None,
            is_unborn_head: false,
            is_detached: false,
            upstream: None,
            ahead: 0,
            behind: 0,
            state: RepoState::Normal,
            changes: Vec::new(),
            untracked: Vec::new(),
            conflicts: Vec::new(),
        }
    }
}

fn xy_chars(xy: &str) -> (char, char) {
    let mut chars = xy.chars();
    (chars.next().unwrap_or('.'), chars.next().unwrap_or('.'))
}

fn tracked_change(xy: &str, path: &str, old_path: Option<String>) -> FileChange {
    let (index_status, worktree_status) = xy_chars(xy);
    let kind = if xy == "R" || old_path.is_some() {
        FileChangeKind::Renamed
    } else if index_status == 'A' || worktree_status == 'A' {
        FileChangeKind::Added
    } else if index_status == 'D' || worktree_status == 'D' {
        FileChangeKind::Deleted
    } else {
        FileChangeKind::Modified
    };
    FileChange {
        path: path.to_string(),
        old_path,
        kind,
        index_status,
        worktree_status,
        conflict_code: None,
    }
}

/// Parses Git's NUL-delimited porcelain v2 output without interpreting path bytes
/// as whitespace-separated fields.
pub fn parse_porcelain_v2_z(raw: &[u8]) -> ParsedPorcelainStatus {
    let mut parsed = ParsedPorcelainStatus::default();
    let mut records = raw
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());

    while let Some(record) = records.next() {
        let record = String::from_utf8_lossy(record);
        if let Some(value) = record.strip_prefix("# branch.oid ") {
            if value == "(initial)" {
                parsed.is_unborn_head = true;
                parsed.head_oid = None;
            } else {
                parsed.head_oid = Some(value.to_string());
            }
            continue;
        }
        if let Some(value) = record.strip_prefix("# branch.head ") {
            if value == "(detached)" {
                parsed.is_detached = true;
                parsed.branch = None;
            } else {
                parsed.branch = Some(value.to_string());
            }
            continue;
        }
        if let Some(value) = record.strip_prefix("# branch.upstream ") {
            parsed.upstream = Some(value.to_string());
            continue;
        }
        if let Some(value) = record.strip_prefix("# branch.ab ") {
            for part in value.split_whitespace() {
                if let Some(ahead) = part.strip_prefix('+') {
                    parsed.ahead = ahead.parse().unwrap_or(0);
                } else if let Some(behind) = part.strip_prefix('-') {
                    parsed.behind = behind.parse().unwrap_or(0);
                }
            }
            continue;
        }

        if record.starts_with("1 ") {
            let fields: Vec<&str> = record.splitn(9, ' ').collect();
            if fields.len() == 9 {
                parsed
                    .changes
                    .push(tracked_change(fields[1], fields[8], None));
            }
        } else if record.starts_with("2 ") {
            let fields: Vec<&str> = record.splitn(10, ' ').collect();
            if fields.len() == 10 {
                let old_path = records
                    .next()
                    .map(|path| String::from_utf8_lossy(path).into_owned());
                if let Some(old_path) = old_path {
                    parsed
                        .changes
                        .push(tracked_change(fields[1], fields[9], Some(old_path)));
                }
            }
        } else if record.starts_with("u ") {
            let fields: Vec<&str> = record.splitn(11, ' ').collect();
            if fields.len() == 11 {
                let (index_status, worktree_status) = xy_chars(fields[1]);
                parsed.conflicts.push(FileChange {
                    path: fields[10].to_string(),
                    old_path: None,
                    kind: FileChangeKind::Conflicted,
                    index_status,
                    worktree_status,
                    conflict_code: Some(fields[1].to_string()),
                });
            }
        } else if let Some(path) = record.strip_prefix("? ") {
            parsed.untracked.push(FileChange {
                path: path.to_string(),
                old_path: None,
                kind: FileChangeKind::Untracked,
                index_status: '?',
                worktree_status: '?',
                conflict_code: None,
            });
        }
    }

    parsed
}

pub fn detect_repo_state(git_dir: &Path) -> RepoState {
    if git_dir.join("MERGE_HEAD").exists() {
        RepoState::Merging
    } else if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
        RepoState::Rebasing
    } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
        RepoState::CherryPicking
    } else if git_dir.join("REVERT_HEAD").exists() {
        RepoState::Reverting
    } else {
        RepoState::Normal
    }
}

pub async fn get_status(repo: &Path) -> AppResult<RepoStatus> {
    let git_dir = match GitRunner::resolve_git_dir(repo).await {
        Ok(path) => path,
        Err(AppError::NotAGitRepo(_)) => return Ok(RepoStatus::not_git(repo)),
        Err(error) => return Err(error),
    };
    let repo_root = GitRunner::resolve_repo_root(repo).await?;
    let output = GitRunner::run(
        &repo_root,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let parsed = parse_porcelain_v2_z(&output.stdout);

    Ok(RepoStatus {
        is_git_repo: true,
        repo_root: repo_root.display().to_string(),
        branch: parsed.branch,
        head_oid: parsed.head_oid,
        is_unborn_head: parsed.is_unborn_head,
        is_detached: parsed.is_detached,
        upstream: parsed.upstream,
        ahead: parsed.ahead,
        behind: parsed.behind,
        state: detect_repo_state(&git_dir),
        changes: parsed.changes,
        untracked: parsed.untracked,
        conflicts: parsed.conflicts,
    })
}

pub async fn init_repo(repo: &Path) -> AppResult<()> {
    GitRunner::run(repo, &["init"], GitRunOptions::default()).await?;
    Ok(())
}

#[allow(dead_code)]
fn _assert_path_buf_is_used(_: PathBuf) {}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_porcelain_v2_z_with_spaces_cjk_renames_and_conflicts() {
        let raw = concat!(
            "# branch.oid 0123456789abcdef\0",
            "# branch.head main\0",
            "# branch.upstream origin/main\0",
            "# branch.ab +2 -1\0",
            "1 .M N... 100644 100644 100644 abc def path with spaces/文件.kt\0",
            "2 R. N... 100644 100644 100644 abc def R100 new name.kt\0",
            "old name.kt\0",
            "u UU N... 100644 100644 100644 100644 abc def ghi conflict.kt\0",
            "? untracked dir/a.txt\0"
        );

        let parsed = parse_porcelain_v2_z(raw.as_bytes());
        assert_eq!(parsed.branch.as_deref(), Some("main"));
        assert_eq!(parsed.head_oid.as_deref(), Some("0123456789abcdef"));
        assert_eq!(parsed.upstream.as_deref(), Some("origin/main"));
        assert_eq!(parsed.ahead, 2);
        assert_eq!(parsed.behind, 1);
        assert_eq!(parsed.changes.len(), 2);
        assert_eq!(parsed.changes[0].path, "path with spaces/文件.kt");
        assert_eq!(parsed.changes[0].kind, FileChangeKind::Modified);
        assert_eq!(parsed.changes[0].index_status, '.');
        assert_eq!(parsed.changes[0].worktree_status, 'M');
        assert_eq!(parsed.changes[1].path, "new name.kt");
        assert_eq!(parsed.changes[1].old_path.as_deref(), Some("old name.kt"));
        assert_eq!(parsed.changes[1].kind, FileChangeKind::Renamed);
        assert_eq!(parsed.conflicts.len(), 1);
        assert_eq!(parsed.conflicts[0].kind, FileChangeKind::Conflicted);
        assert_eq!(parsed.conflicts[0].conflict_code.as_deref(), Some("UU"));
        assert_eq!(parsed.untracked.len(), 1);
        assert_eq!(parsed.untracked[0].path, "untracked dir/a.txt");
        assert_eq!(parsed.untracked[0].kind, FileChangeKind::Untracked);
    }

    #[test]
    fn parses_unborn_and_detached_headers() {
        let unborn = parse_porcelain_v2_z(b"# branch.oid (initial)\0# branch.head main\0");
        assert!(unborn.is_unborn_head);
        assert_eq!(unborn.head_oid, None);

        let detached = parse_porcelain_v2_z(
            b"# branch.oid abcdef\0# branch.head (detached)\0# branch.ab +0 -0\0",
        );
        assert!(detached.is_detached);
        assert_eq!(detached.branch, None);
    }

    #[tokio::test]
    async fn detects_non_git_repo_and_unborn_head_in_temp_dir() {
        let temp = TempDir::new().unwrap();
        let status = get_status(temp.path()).await.unwrap();
        assert!(!status.is_git_repo);
        assert_eq!(status.repo_root, temp.path().display().to_string());

        init_repo(temp.path()).await.unwrap();
        let status = get_status(temp.path()).await.unwrap();
        assert!(status.is_git_repo);
        assert!(status.is_unborn_head);
        assert_eq!(status.head_oid, None);
    }

    #[tokio::test]
    async fn detects_merge_state_from_git_dir() {
        let temp = TempDir::new().unwrap();
        init_repo(temp.path()).await.unwrap();
        let git_dir = GitRunner::resolve_git_dir(temp.path()).await.unwrap();
        std::fs::write(git_dir.join("MERGE_HEAD"), "0123456789abcdef\n").unwrap();

        let status = get_status(temp.path()).await.unwrap();
        assert_eq!(status.state, RepoState::Merging);
    }

    #[test]
    fn status_dto_uses_camel_case() {
        let value = serde_json::to_value(RepoStatus::not_git(Path::new("/tmp/repo"))).unwrap();
        assert!(value.get("isGitRepo").is_some());
        assert!(value.get("repoRoot").is_some());
        assert!(value.get("is_git_repo").is_none());
    }
}
