use std::path::Path;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::log::{self, CommitFileChange, CommitLogItem, LOG_FORMAT};
use crate::git::runner::{GitRunOptions, GitRunner};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchCompareResult {
    pub base_ref: String,
    pub target_ref: String,
    pub merge_base: String,
    pub ahead: usize,
    pub behind: usize,
    pub commits_ahead: Vec<CommitLogItem>,
    pub commits_behind: Vec<CommitLogItem>,
    pub files: Vec<CommitFileChange>,
}

fn validate_ref(value: &str, label: &str) -> AppResult<()> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.chars().any(|c| c == '\0' || c == '\n' || c == '\r')
    {
        return Err(AppError::InvalidRequest(format!("Invalid {label}")));
    }
    Ok(())
}

async fn verify_commit(repo: &Path, reference: &str) -> AppResult<()> {
    GitRunner::run(
        repo,
        &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(())
}

pub async fn compare_refs(
    repo: &Path,
    base_ref: &str,
    target_ref: &str,
) -> AppResult<BranchCompareResult> {
    let base_ref = base_ref.trim();
    let target_ref = target_ref.trim();
    validate_ref(base_ref, "base revision")?;
    validate_ref(target_ref, "target revision")?;
    verify_commit(repo, base_ref).await?;
    verify_commit(repo, target_ref).await?;

    let merge_base_out = GitRunner::run(
        repo,
        &["merge-base", base_ref, target_ref],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let merge_base = merge_base_out.stdout_lossy().trim().to_string();

    let counts_out = GitRunner::run(
        repo,
        &[
            "rev-list",
            "--count",
            "--left-right",
            &format!("{base_ref}...{target_ref}"),
            "--",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let counts_str = counts_out.stdout_lossy();
    let mut parts = counts_str.split_whitespace();
    let behind = parts
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let ahead = parts
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);

    let ahead_out = GitRunner::run(
        repo,
        &[
            "log",
            "-n",
            "200",
            LOG_FORMAT,
            &format!("{base_ref}..{target_ref}"),
            "--",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let commits_ahead = log::parse_log_page(&ahead_out.stdout)?;

    let behind_out = GitRunner::run(
        repo,
        &[
            "log",
            "-n",
            "200",
            LOG_FORMAT,
            &format!("{target_ref}..{base_ref}"),
            "--",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let commits_behind = log::parse_log_page(&behind_out.stdout)?;

    let diff_out = GitRunner::run(
        repo,
        &[
            "diff",
            "-z",
            "--name-status",
            "-M",
            &merge_base,
            target_ref,
            "--",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let files = log::parse_name_status_z(&diff_out.stdout)?;

    Ok(BranchCompareResult {
        base_ref: base_ref.to_string(),
        target_ref: target_ref.to_string(),
        merge_base,
        ahead,
        behind,
        commits_ahead,
        commits_behind,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn git(repo: &Path, args: &[&str]) -> String {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .expect("git command should succeed")
            .stdout_lossy()
            .trim()
            .to_string()
    }

    #[tokio::test]
    async fn compares_diverged_branches_with_merge_base_and_files() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "test@example.com"]).await;
        std::fs::write(repo.join("shared.txt"), "base\n").unwrap();
        git(repo, &["add", "shared.txt"]).await;
        git(repo, &["commit", "-m", "base commit"]).await;
        let base_oid = git(repo, &["rev-parse", "HEAD"]).await;

        git(repo, &["switch", "-c", "feature"]).await;
        std::fs::write(repo.join("feature.txt"), "hello\n").unwrap();
        git(repo, &["add", "feature.txt"]).await;
        git(repo, &["commit", "-m", "feature commit"]).await;

        git(repo, &["switch", "main"]).await;
        std::fs::write(repo.join("main.txt"), "main\n").unwrap();
        git(repo, &["add", "main.txt"]).await;
        git(repo, &["commit", "-m", "main commit"]).await;

        let res = compare_refs(repo, "main", "feature").await.unwrap();
        assert_eq!(res.merge_base, base_oid);
        assert_eq!(res.ahead, 1);
        assert_eq!(res.behind, 1);
        assert_eq!(res.commits_ahead.len(), 1);
        assert_eq!(res.commits_ahead[0].subject, "feature commit");
        assert_eq!(res.commits_behind.len(), 1);
        assert_eq!(res.commits_behind[0].subject, "main commit");
        assert_eq!(res.files.len(), 1);
        assert_eq!(res.files[0].path, "feature.txt");
        assert_eq!(res.files[0].status, 'A');
    }

    #[tokio::test]
    async fn rejects_flag_like_refs() {
        let dir = tempfile::tempdir().unwrap();
        assert!(compare_refs(dir.path(), "--all", "HEAD").await.is_err());
        assert!(compare_refs(dir.path(), "HEAD", "-x").await.is_err());
    }
}
