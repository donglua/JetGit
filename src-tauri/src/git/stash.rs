use std::path::Path;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::branch::SyncResult;
use crate::git::log::{parse_name_status_z, CommitFileChange};
use crate::git::runner::{GitRunOptions, GitRunner};

const STASH_LIST_FORMAT: &str = "--format=%gd%x1f%H%x1f%at%x1f%gs%x1e%x00";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub index: usize,
    pub reference: String,
    pub hash: String,
    pub branch: String,
    pub message: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StashDetail {
    pub index: usize,
    pub reference: String,
    pub hash: String,
    pub message: String,
    pub timestamp: i64,
    pub files: Vec<CommitFileChange>,
}

pub(crate) fn validate_stash_ref(reference: &str) -> AppResult<usize> {
    let inner = reference
        .strip_prefix("stash@{")
        .and_then(|rest| rest.strip_suffix('}'))
        .ok_or_else(|| AppError::InvalidRequest("Invalid stash reference".into()))?;
    if inner.is_empty() || !inner.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AppError::InvalidRequest("Invalid stash reference".into()));
    }
    inner
        .parse::<usize>()
        .map_err(|_| AppError::InvalidRequest("Invalid stash reference".into()))
}

fn parse_stash_subject(subject: &str) -> (String, String) {
    // Standard git formats: "WIP on <branch>: <msg>" or "On <branch>: <msg>"
    for prefix in ["WIP on ", "On "] {
        if let Some(rest) = subject.strip_prefix(prefix) {
            if let Some((branch, message)) = rest.split_once(": ") {
                return (branch.to_string(), message.to_string());
            }
        }
    }
    (String::new(), subject.to_string())
}

fn parse_stash_list(raw: &[u8]) -> AppResult<Vec<StashEntry>> {
    let mut entries = Vec::new();
    for record in raw.split(|byte| *byte == 0) {
        let record = record.strip_prefix(b"\n").unwrap_or(record);
        if record.is_empty() || record == b"\n" {
            continue;
        }
        let record = record.strip_suffix(b"\x1e").unwrap_or(record);
        let fields: Vec<&[u8]> = record.splitn(4, |byte| *byte == 0x1f).collect();
        if fields.len() != 4 {
            return Err(AppError::InvalidRequest(format!(
                "Unexpected git stash list record: expected 4 fields, got {}",
                fields.len()
            )));
        }
        let reference = String::from_utf8_lossy(fields[0]).into_owned();
        let index = validate_stash_ref(&reference)?;
        let hash = String::from_utf8_lossy(fields[1]).into_owned();
        let timestamp = String::from_utf8_lossy(fields[2])
            .parse::<i64>()
            .map_err(|_| AppError::InvalidRequest("Invalid stash timestamp".into()))?;
        let subject = String::from_utf8_lossy(fields[3]);
        let (branch, message) = parse_stash_subject(&subject);
        entries.push(StashEntry {
            index,
            reference,
            hash,
            branch,
            message,
            timestamp,
        });
    }
    Ok(entries)
}

pub async fn list_stashes(repo: &Path) -> AppResult<Vec<StashEntry>> {
    let output = GitRunner::run(
        repo,
        &["stash", "list", STASH_LIST_FORMAT],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    parse_stash_list(&output.stdout)
}

pub async fn create_stash(
    repo: &Path,
    message: Option<&str>,
    include_untracked: bool,
) -> AppResult<()> {
    if let Some(msg) = message {
        if msg.contains('\0') {
            return Err(AppError::InvalidRequest(
                "Stash message cannot contain NUL".into(),
            ));
        }
    }
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if let Some(msg) = message.map(str::trim).filter(|m| !m.is_empty()) {
        args.push("-m");
        args.push(msg);
    }
    let output = GitRunner::run(repo, &args, GitRunOptions::default()).await?;
    if output.stdout_lossy().contains("No local changes to save") {
        return Err(AppError::NothingToCommit);
    }
    Ok(())
}

pub async fn apply_stash(repo: &Path, reference: &str, pop: bool) -> AppResult<SyncResult> {
    validate_stash_ref(reference)?;
    let subcommand = if pop { "pop" } else { "apply" };
    let output = GitRunner::run(
        repo,
        &["stash", subcommand, reference],
        GitRunOptions {
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code == 0 {
        return Ok(SyncResult {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        });
    }
    let conflicts = GitRunner::run(
        repo,
        &["diff", "--name-only", "--diff-filter=U", "-z", "--"],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    if conflicts.stdout.iter().any(|byte| *byte != 0) {
        return Ok(SyncResult {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        });
    }
    let stderr = output.stderr_lossy().trim().to_string();
    let stdout = output.stdout_lossy().trim().to_string();
    Err(AppError::GitFailed {
        command: format!("git stash {subcommand} {reference}"),
        stderr: if !stderr.is_empty() { stderr } else { stdout },
        exit_code: Some(output.exit_code),
    })
}

pub async fn drop_stash(repo: &Path, reference: &str) -> AppResult<()> {
    validate_stash_ref(reference)?;
    GitRunner::run(
        repo,
        &["stash", "drop", reference],
        GitRunOptions::default(),
    )
    .await?;
    Ok(())
}

pub async fn get_stash_detail(repo: &Path, reference: &str) -> AppResult<StashDetail> {
    let index = validate_stash_ref(reference)?;
    let list = list_stashes(repo).await?;
    let entry = list
        .into_iter()
        .find(|item| item.reference == reference)
        .ok_or_else(|| AppError::InvalidRequest(format!("Stash {reference} not found")))?;

    let base_ref = format!("{reference}^1");
    let tracked = GitRunner::run(
        repo,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-M",
            "-z",
            &base_ref,
            reference,
            "--",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let mut files = parse_name_status_z(&tracked.stdout)?;

    let untracked_tree = format!("{reference}^3^{{tree}}");
    let has_untracked = GitRunner::run(
        repo,
        &["rev-parse", "--verify", "--quiet", &untracked_tree],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if has_untracked.exit_code == 0 {
        let untracked_ref = format!("{reference}^3");
        let ls = GitRunner::run(
            repo,
            &["ls-tree", "-r", "--name-only", "-z", &untracked_ref],
            GitRunOptions {
                read_only: true,
                ..Default::default()
            },
        )
        .await?;
        for raw_path in ls.stdout.split(|byte| *byte == 0) {
            if raw_path.is_empty() {
                continue;
            }
            files.push(CommitFileChange {
                path: String::from_utf8_lossy(raw_path).into_owned(),
                old_path: None,
                status: 'A',
            });
        }
    }

    Ok(StashDetail {
        index,
        reference: entry.reference,
        hash: entry.hash,
        message: entry.message,
        timestamp: entry.timestamp,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn git(repo: &Path, args: &[&str]) {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .expect("git command should succeed");
    }

    #[test]
    fn parses_stash_subjects_and_validates_refs() {
        assert_eq!(
            parse_stash_subject("WIP on main: abc123 initial"),
            ("main".into(), "abc123 initial".into())
        );
        assert_eq!(
            parse_stash_subject("On feature/x: save work"),
            ("feature/x".into(), "save work".into())
        );
        assert_eq!(validate_stash_ref("stash@{0}").unwrap(), 0);
        assert_eq!(validate_stash_ref("stash@{12}").unwrap(), 12);
        assert!(validate_stash_ref("HEAD").is_err());
        assert!(validate_stash_ref("stash@{-1}").is_err());
    }

    #[tokio::test]
    async fn stash_create_list_detail_apply_pop_drop() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "test@example.com"]).await;
        std::fs::write(repo.join("tracked.txt"), "base\n").unwrap();
        git(repo, &["add", "tracked.txt"]).await;
        git(repo, &["commit", "-m", "init"]).await;

        assert!(create_stash(repo, Some("empty"), false).await.is_err());

        std::fs::write(repo.join("tracked.txt"), "edited\n").unwrap();
        std::fs::write(repo.join("new.txt"), "untracked\n").unwrap();
        create_stash(repo, Some("wip msg"), true).await.unwrap();

        let list = list_stashes(repo).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].reference, "stash@{0}");
        assert_eq!(list[0].branch, "main");
        assert_eq!(list[0].message, "wip msg");

        let detail = get_stash_detail(repo, "stash@{0}").await.unwrap();
        let paths: Vec<&str> = detail.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"tracked.txt"));
        assert!(paths.contains(&"new.txt"));

        apply_stash(repo, "stash@{0}", false).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.join("tracked.txt")).unwrap(),
            "edited\n"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("new.txt")).unwrap(),
            "untracked\n"
        );
        assert_eq!(list_stashes(repo).await.unwrap().len(), 1);

        drop_stash(repo, "stash@{0}").await.unwrap();
        assert!(list_stashes(repo).await.unwrap().is_empty());
    }
}
