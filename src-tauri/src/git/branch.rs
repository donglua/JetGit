use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::runner::{GitOutput, GitRunOptions, GitRunner};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit_subject: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub stdout: String,
    pub stderr: String,
}

impl SyncResult {
    fn from_output(output: &GitOutput) -> Self {
        Self {
            stdout: output.stdout_lossy(),
            stderr: output.stderr_lossy(),
        }
    }
}

fn invalid_argument(message: impl Into<String>) -> AppError {
    AppError::InvalidRequest(message.into())
}

fn validate_revision(value: &str, label: &str) -> AppResult<()> {
    if value.is_empty() {
        return Err(invalid_argument(format!("{label} cannot be empty")));
    }
    if value.starts_with('-') {
        return Err(invalid_argument(format!("{label} cannot start with '-'")));
    }
    if value.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return Err(invalid_argument(format!(
            "{label} contains invalid characters"
        )));
    }
    Ok(())
}

async fn validate_local_branch_name(repo: &Path, name: &str) -> AppResult<()> {
    validate_revision(name, "Branch name")?;
    let reference = format!("refs/heads/{name}");
    GitRunner::run(
        repo,
        &["check-ref-format", &reference],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(())
}

fn output_error(command: &str, output: &GitOutput) -> AppError {
    AppError::GitFailed {
        command: command.to_string(),
        stderr: output.stderr_lossy().trim().to_string(),
        exit_code: Some(output.exit_code),
    }
}

async fn reference_exists(repo: &Path, reference: &str) -> AppResult<bool> {
    let output = GitRunner::run(
        repo,
        &["show-ref", "--verify", "--quiet", reference],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(output.exit_code == 0)
}

fn parse_tracking(track: &str) -> (u32, u32) {
    let mut ahead = 0;
    let mut behind = 0;
    let words: Vec<&str> = track
        .trim_matches(|c| c == '[' || c == ']')
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|word| !word.is_empty())
        .collect();
    let mut index = 0;
    while index + 1 < words.len() {
        match words[index] {
            "ahead" => ahead = words[index + 1].parse().unwrap_or(0),
            "behind" => behind = words[index + 1].parse().unwrap_or(0),
            _ => {}
        }
        index += 1;
    }
    (ahead, behind)
}

pub async fn list_branches(repo: &Path) -> AppResult<Vec<BranchInfo>> {
    // NUL terminates every field. `subject` is last in the fixed-width record so
    // the record framing never depends on whitespace or ref-name quoting.
    let format = "--format=%(HEAD)%00%(refname:short)%00%(refname)%00%(upstream:short)%00%(upstream:track)%00%(subject)%00%(symref)%00";
    let output = GitRunner::run(
        repo,
        &["for-each-ref", format, "refs/heads", "refs/remotes"],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;

    let fields: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    let mut branches = Vec::new();
    let mut offset = 0;
    while offset + 7 <= fields.len() {
        let record = &fields[offset..offset + 7];
        offset += 7;
        if record.len() != 7 {
            break;
        }

        // for-each-ref writes a newline after each formatted ref. It belongs
        // to the framing, not to the next record's HEAD field.
        let head = String::from_utf8_lossy(record[0]);
        let head = head.trim_start_matches('\n');
        if head.is_empty() && record.iter().all(|field| field.is_empty()) {
            continue;
        }
        if record.iter().all(|field| field.is_empty()) {
            continue;
        }
        // The final split item contains only the newline after the final NUL.
        if record[1].is_empty() && record[2].is_empty() {
            continue;
        }

        let full_name = String::from_utf8_lossy(record[2]).into_owned();
        let is_remote = full_name.starts_with("refs/remotes/");
        let symref = String::from_utf8_lossy(record[6]);
        if !symref.trim().is_empty() {
            continue; // Hide origin/HEAD and other symbolic remote aliases.
        }
        let upstream = String::from_utf8_lossy(record[3]).into_owned();
        let (ahead, behind) = parse_tracking(&String::from_utf8_lossy(record[4]));
        branches.push(BranchInfo {
            name: String::from_utf8_lossy(record[1]).into_owned(),
            is_current: head == "*",
            is_remote,
            upstream: if upstream.is_empty() {
                None
            } else {
                Some(upstream)
            },
            ahead,
            behind,
            last_commit_subject: String::from_utf8_lossy(record[5]).into_owned(),
        });
    }

    branches.sort_by(|left, right| {
        right
            .is_current
            .cmp(&left.is_current)
            .then_with(|| left.is_remote.cmp(&right.is_remote))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(branches)
}

pub async fn checkout_branch(repo: &Path, name: &str) -> AppResult<()> {
    validate_revision(name, "Branch name")?;
    let local_ref = format!("refs/heads/{name}");
    if reference_exists(repo, &local_ref).await? {
        GitRunner::run(repo, &["switch", "--", name], GitRunOptions::default()).await?;
        return Ok(());
    }

    let remote_ref = format!("refs/remotes/{name}");
    if reference_exists(repo, &remote_ref).await? {
        let local_name = name.split_once('/').map(|(_, rest)| rest).unwrap_or(name);
        validate_local_branch_name(repo, local_name).await?;
        if reference_exists(repo, &format!("refs/heads/{local_name}")).await? {
            GitRunner::run(
                repo,
                &["switch", "--", local_name],
                GitRunOptions::default(),
            )
            .await?;
        } else {
            GitRunner::run(
                repo,
                &["switch", "--track", "-c", local_name, name],
                GitRunOptions::default(),
            )
            .await?;
        }
        return Ok(());
    }

    // Preserve Git's unique-remote DWIM behavior for an unqualified name.
    GitRunner::run(repo, &["switch", "--", name], GitRunOptions::default()).await?;
    Ok(())
}

pub async fn create_branch(
    repo: &Path,
    name: &str,
    start_point: Option<&str>,
    checkout: bool,
) -> AppResult<()> {
    validate_local_branch_name(repo, name).await?;
    if let Some(start) = start_point {
        validate_revision(start, "Start point")?;
    }

    let mut args = if checkout {
        vec!["switch", "-c", name]
    } else {
        vec!["branch", name]
    };
    if let Some(start) = start_point.filter(|start| !start.is_empty()) {
        args.push(start);
    }
    GitRunner::run(repo, &args, GitRunOptions::default()).await?;
    Ok(())
}

pub async fn delete_branch(repo: &Path, name: &str, force: bool) -> AppResult<()> {
    validate_local_branch_name(repo, name).await?;
    GitRunner::run(
        repo,
        &["branch", if force { "-D" } else { "-d" }, "--", name],
        GitRunOptions::default(),
    )
    .await?;
    Ok(())
}

pub async fn merge_branch(repo: &Path, name: &str) -> AppResult<SyncResult> {
    validate_revision(name, "Merge branch")?;
    let output = GitRunner::run(
        repo,
        &["merge", "--no-edit", "--", name],
        GitRunOptions {
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    if output.exit_code == 0 {
        return Ok(SyncResult::from_output(&output));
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
        return Ok(SyncResult::from_output(&output));
    }
    Err(output_error("git merge", &output))
}

pub async fn abort_operation(repo: &Path) -> AppResult<()> {
    let git_dir: PathBuf = GitRunner::resolve_git_dir(repo).await?;
    let operation =
        if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
            ["rebase", "--abort"]
        } else if git_dir.join("MERGE_HEAD").exists() {
            ["merge", "--abort"]
        } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
            ["cherry-pick", "--abort"]
        } else if git_dir.join("REVERT_HEAD").exists() {
            ["revert", "--abort"]
        } else {
            return Err(invalid_argument(
                "No merge, rebase, cherry-pick, or revert is in progress",
            ));
        };
    GitRunner::run(repo, &operation, GitRunOptions::default()).await?;
    Ok(())
}

pub async fn git_fetch(repo: &Path) -> AppResult<SyncResult> {
    let output = GitRunner::run(repo, &["fetch", "--prune"], GitRunOptions::default()).await?;
    Ok(SyncResult::from_output(&output))
}

pub async fn git_pull(repo: &Path, rebase: bool) -> AppResult<SyncResult> {
    let output = GitRunner::run(
        repo,
        &["pull", if rebase { "--rebase" } else { "--no-rebase" }],
        GitRunOptions::default(),
    )
    .await?;
    Ok(SyncResult::from_output(&output))
}

pub async fn has_upstream(repo: &Path) -> bool {
    GitRunner::run(
        repo,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await
    .is_ok_and(|out| out.exit_code == 0)
}

pub(crate) async fn default_remote(repo: &Path) -> String {
    let Ok(output) = GitRunner::run(
        repo,
        &["remote"],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await
    else {
        return "origin".into();
    };
    let stdout = output.stdout_lossy();
    let remotes: Vec<&str> = stdout.lines().map(str::trim).filter(|s| !s.is_empty()).collect();
    if remotes.contains(&"origin") {
        "origin".into()
    } else {
        remotes.first().copied().unwrap_or("origin").to_string()
    }
}

pub async fn git_push(repo: &Path, set_upstream: bool) -> AppResult<SyncResult> {
    let remote = if set_upstream {
        Some(default_remote(repo).await)
    } else {
        None
    };
    let args: Vec<&str> = match remote.as_deref() {
        Some(remote) => vec!["push", "--set-upstream", remote, "HEAD"],
        None => vec!["push"],
    };
    let output = GitRunner::run(repo, &args, GitRunOptions::default()).await?;
    Ok(SyncResult::from_output(&output))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::status::get_status;
    use tempfile::TempDir;

    async fn git(repo: &Path, args: &[&str]) {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?} failed: {error}"));
    }

    #[tokio::test]
    async fn lists_creates_checkouts_merges_and_deletes_branches() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "JetGit Tests"]).await;
        git(repo, &["config", "user.email", "jetgit@example.invalid"]).await;
        tokio::fs::write(repo.join("a.txt"), "base\n")
            .await
            .unwrap();
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "base"]).await;
        create_branch(repo, "topic", None, true).await.unwrap();
        assert_eq!(
            get_status(repo).await.unwrap().branch.as_deref(),
            Some("topic")
        );
        tokio::fs::write(repo.join("a.txt"), "topic\n")
            .await
            .unwrap();
        git(repo, &["commit", "--quiet", "-am", "topic change"]).await;
        checkout_branch(repo, "main").await.unwrap();
        merge_branch(repo, "topic").await.unwrap();
        assert_eq!(
            tokio::fs::read_to_string(repo.join("a.txt")).await.unwrap(),
            "topic\n"
        );
        let branches = list_branches(repo).await.unwrap();
        assert!(branches
            .iter()
            .any(|branch| branch.name == "main" && branch.is_current));
        assert!(branches
            .iter()
            .any(|branch| branch.name == "topic" && branch.last_commit_subject == "topic change"));
        delete_branch(repo, "topic", false).await.unwrap();
        assert!(!list_branches(repo)
            .await
            .unwrap()
            .iter()
            .any(|branch| branch.name == "topic"));
    }

    #[tokio::test]
    async fn pushes_fetches_and_pulls_against_local_bare_remote() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path().join("work");
        let remote = temp.path().join("remote.git");
        tokio::fs::create_dir(&repo).await.unwrap();
        git(&repo, &["init", "--quiet", "-b", "main"]).await;
        git(&repo, &["config", "user.name", "JetGit Tests"]).await;
        git(&repo, &["config", "user.email", "jetgit@example.invalid"]).await;
        tokio::fs::write(repo.join("a.txt"), "base\n")
            .await
            .unwrap();
        git(&repo, &["add", "-A"]).await;
        git(&repo, &["commit", "--quiet", "-m", "base"]).await;
        git(
            temp.path(),
            &["init", "--quiet", "--bare", remote.to_str().unwrap()],
        )
        .await;
        git(
            &repo,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )
        .await;
        git_push(&repo, true).await.unwrap();
        git_fetch(&repo).await.unwrap();
        git_pull(&repo, false).await.unwrap();
        let branches = list_branches(&repo).await.unwrap();
        assert!(branches.iter().any(
            |branch| branch.name == "main" && branch.upstream.as_deref() == Some("origin/main")
        ));
    }
}
