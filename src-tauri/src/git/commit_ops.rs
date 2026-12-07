use std::path::Path;

use serde::Deserialize;

use crate::error::{AppError, AppResult};
use crate::git::branch::SyncResult;
use crate::git::runner::{GitOutput, GitRunOptions, GitRunner};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}

impl ResetMode {
    fn flag(self) -> &'static str {
        match self {
            ResetMode::Soft => "--soft",
            ResetMode::Mixed => "--mixed",
            ResetMode::Hard => "--hard",
        }
    }
}

fn validate_revision(revision: &str) -> AppResult<()> {
    if revision.is_empty()
        || revision.starts_with('-')
        || revision.chars().any(|c| c == '\0' || c == '\n' || c == '\r')
    {
        return Err(AppError::InvalidRequest("Invalid commit revision".into()));
    }
    Ok(())
}

fn output_error(command: &str, output: &GitOutput) -> AppError {
    let stderr = output.stderr_lossy().trim().to_string();
    let stdout = output.stdout_lossy().trim().to_string();
    AppError::GitFailed {
        command: command.to_string(),
        stderr: if !stderr.is_empty() { stderr } else { stdout },
        exit_code: Some(output.exit_code),
    }
}

async fn has_unmerged_conflicts(repo: &Path) -> AppResult<bool> {
    let conflicts = GitRunner::run(
        repo,
        &["diff", "--name-only", "--diff-filter=U", "-z", "--"],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(conflicts.stdout.iter().any(|byte| *byte != 0))
}

pub async fn cherry_pick(repo: &Path, hash: &str) -> AppResult<SyncResult> {
    validate_revision(hash)?;
    let output = GitRunner::run(
        repo,
        &["cherry-pick", hash],
        GitRunOptions {
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code == 0 || has_unmerged_conflicts(repo).await? {
        crate::git::log::invalidate_log_cache(repo);
        return Ok(SyncResult {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        });
    }
    Err(output_error("git cherry-pick", &output))
}

pub async fn revert_commit(
    repo: &Path,
    hash: &str,
    mainline: Option<u32>,
) -> AppResult<SyncResult> {
    validate_revision(hash)?;
    let mainline_str = mainline.map(|m| m.to_string());
    let mut args = vec!["revert", "--no-edit"];
    if let Some(ref m) = mainline_str {
        args.push("-m");
        args.push(m);
    }
    args.push(hash);

    let output = GitRunner::run(
        repo,
        &args,
        GitRunOptions {
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code == 0 || has_unmerged_conflicts(repo).await? {
        crate::git::log::invalidate_log_cache(repo);
        return Ok(SyncResult {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        });
    }
    Err(output_error("git revert", &output))
}

pub async fn reset_to_commit(repo: &Path, hash: &str, mode: ResetMode) -> AppResult<()> {
    validate_revision(hash)?;
    GitRunner::run(repo, &["reset", mode.flag(), hash], GitRunOptions::default()).await?;
    crate::git::log::invalidate_log_cache(repo);
    Ok(())
}

pub async fn rebase_branch(repo: &Path, onto: &str) -> AppResult<SyncResult> {
    validate_revision(onto)?;
    let output = GitRunner::run(
        repo,
        &["rebase", onto],
        GitRunOptions {
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code == 0 || has_unmerged_conflicts(repo).await? {
        crate::git::log::invalidate_log_cache(repo);
        return Ok(SyncResult {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        });
    }
    Err(output_error("git rebase", &output))
}

pub async fn continue_rebase(repo: &Path) -> AppResult<SyncResult> {
    if has_unmerged_conflicts(repo).await? {
        return Err(AppError::InvalidRequest(
            "Resolve all merge conflicts before continuing rebase".into(),
        ));
    }
    let output = GitRunner::run(
        repo,
        &["-c", "core.editor=true", "rebase", "--continue"],
        GitRunOptions {
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code == 0 || has_unmerged_conflicts(repo).await? {
        crate::git::log::invalidate_log_cache(repo);
        return Ok(SyncResult {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        });
    }
    Err(output_error("git rebase --continue", &output))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::branch::abort_operation;
    use crate::git::status::{get_status, RepoState};

    async fn git(repo: &Path, args: &[&str]) -> String {
        let out = GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .expect("git command should succeed");
        out.stdout_lossy().trim().to_string()
    }

    async fn init_repo_with_commits() -> (tempfile::TempDir, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "test@example.com"]).await;
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(repo, &["add", "a.txt"]).await;
        git(repo, &["commit", "-m", "first"]).await;
        let first = git(repo, &["rev-parse", "HEAD"]).await;

        std::fs::write(repo.join("a.txt"), "two\n").unwrap();
        git(repo, &["add", "a.txt"]).await;
        git(repo, &["commit", "-m", "second"]).await;
        let second = git(repo, &["rev-parse", "HEAD"]).await;
        (dir, first, second)
    }

    #[tokio::test]
    async fn cherry_pick_applies_commit_from_other_branch() {
        let (dir, first, _) = init_repo_with_commits().await;
        let repo = dir.path();
        git(repo, &["switch", "-c", "feature", &first]).await;
        std::fs::write(repo.join("b.txt"), "feat\n").unwrap();
        git(repo, &["add", "b.txt"]).await;
        git(repo, &["commit", "-m", "add b"]).await;
        let feat_hash = git(repo, &["rev-parse", "HEAD"]).await;

        git(repo, &["switch", "main"]).await;
        cherry_pick(repo, &feat_hash).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.join("b.txt")).unwrap(),
            "feat\n"
        );
    }

    #[tokio::test]
    async fn revert_conflict_enters_reverting_state_and_aborts() {
        let (dir, first, _) = init_repo_with_commits().await;
        let repo = dir.path();
        std::fs::write(repo.join("a.txt"), "three\n").unwrap();
        git(repo, &["add", "a.txt"]).await;
        git(repo, &["commit", "-m", "third"]).await;

        let second = git(repo, &["rev-parse", "HEAD~1"]).await;
        assert_ne!(first, second);
        revert_commit(repo, &second, None).await.unwrap();
        let status = get_status(repo).await.unwrap();
        assert_eq!(status.state, RepoState::Reverting);
        assert!(!status.conflicts.is_empty());

        abort_operation(repo).await.unwrap();
        let after = get_status(repo).await.unwrap();
        assert_eq!(after.state, RepoState::Normal);
    }

    #[tokio::test]
    async fn reset_soft_mixed_hard() {
        let (dir, first, second) = init_repo_with_commits().await;
        let repo = dir.path();

        reset_to_commit(repo, &first, ResetMode::Soft).await.unwrap();
        assert_eq!(git(repo, &["rev-parse", "HEAD"]).await, first);
        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "two\n"
        );

        reset_to_commit(repo, &second, ResetMode::Hard).await.unwrap();
        reset_to_commit(repo, &first, ResetMode::Hard).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "one\n"
        );
    }

    #[tokio::test]
    async fn rebase_branch_replays_cleanly() {
        let (dir, first, _) = init_repo_with_commits().await;
        let repo = dir.path();
        git(repo, &["switch", "-c", "feature", &first]).await;
        std::fs::write(repo.join("b.txt"), "feat\n").unwrap();
        git(repo, &["add", "b.txt"]).await;
        git(repo, &["commit", "-m", "feat commit"]).await;

        rebase_branch(repo, "main").await.unwrap();
        let status = get_status(repo).await.unwrap();
        assert_eq!(status.state, RepoState::Normal);
        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "two\n"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("b.txt")).unwrap(),
            "feat\n"
        );
    }

    #[tokio::test]
    async fn rebase_conflict_enters_rebasing_and_continues() {
        let (dir, first, _) = init_repo_with_commits().await;
        let repo = dir.path();
        git(repo, &["switch", "-c", "feature", &first]).await;
        std::fs::write(repo.join("a.txt"), "feature change\n").unwrap();
        git(repo, &["add", "a.txt"]).await;
        git(repo, &["commit", "-m", "feature edit"]).await;

        rebase_branch(repo, "main").await.unwrap();
        let status = get_status(repo).await.unwrap();
        assert_eq!(status.state, RepoState::Rebasing);
        assert!(!status.conflicts.is_empty());

        assert!(continue_rebase(repo).await.is_err());

        std::fs::write(repo.join("a.txt"), "resolved\n").unwrap();
        git(repo, &["add", "a.txt"]).await;
        continue_rebase(repo).await.unwrap();

        let after = get_status(repo).await.unwrap();
        assert_eq!(after.state, RepoState::Normal);
        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "resolved\n"
        );
    }

    #[tokio::test]
    async fn rejects_flag_like_revisions() {
        let (dir, _, _) = init_repo_with_commits().await;
        assert!(cherry_pick(dir.path(), "--abort").await.is_err());
        assert!(revert_commit(dir.path(), "-x", None).await.is_err());
        assert!(reset_to_commit(dir.path(), "--hard", ResetMode::Soft)
            .await
            .is_err());
        assert!(rebase_branch(dir.path(), "--onto").await.is_err());
    }
}
