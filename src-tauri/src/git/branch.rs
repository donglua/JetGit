use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::log::{self, CommitLogItem, LOG_FORMAT};
use crate::git::runner::{GitOutput, GitRunOptions, GitRunner};
use crate::git::status;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushPreview {
    pub branch: String,
    pub remote: String,
    pub remote_branch: String,
    pub has_upstream: bool,
    pub ahead: usize,
    pub behind: usize,
    pub commits: Vec<CommitLogItem>,
}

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

    branches.sort_by_cached_key(|branch| {
        (
            !branch.is_current,
            branch.is_remote,
            branch.name.to_lowercase(),
            branch.name.clone(),
        )
    });
    Ok(branches)
}

pub async fn checkout_branch(repo: &Path, name: &str) -> AppResult<()> {
    validate_revision(name, "Branch name")?;
    let local_ref = format!("refs/heads/{name}");
    if reference_exists(repo, &local_ref).await? {
        GitRunner::run(repo, &["switch", "--", name], GitRunOptions::default()).await?;
        log::invalidate_log_cache(repo);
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
        log::invalidate_log_cache(repo);
        return Ok(());
    }

    // Preserve Git's unique-remote DWIM behavior for an unqualified name.
    GitRunner::run(repo, &["switch", "--", name], GitRunOptions::default()).await?;
    log::invalidate_log_cache(repo);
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
    log::invalidate_log_cache(repo);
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
    log::invalidate_log_cache(repo);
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
        log::invalidate_log_cache(repo);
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
        log::invalidate_log_cache(repo);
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
    log::invalidate_log_cache(repo);
    Ok(())
}

pub async fn git_fetch(repo: &Path) -> AppResult<SyncResult> {
    let result = GitRunner::run(
        repo,
        &["fetch", "--prune"],
        GitRunOptions {
            timeout: Some(Duration::from_secs(180)),
            ..Default::default()
        },
    )
    .await;
    // Fetch can update some remote-tracking refs before a later ref fails.
    log::invalidate_log_cache(repo);
    let output = result?;
    Ok(SyncResult::from_output(&output))
}

pub async fn git_pull(repo: &Path, rebase: bool) -> AppResult<SyncResult> {
    let result = GitRunner::run(
        repo,
        &["pull", if rebase { "--rebase" } else { "--no-rebase" }],
        GitRunOptions {
            timeout: Some(Duration::from_secs(180)),
            ..Default::default()
        },
    )
    .await;
    // A conflicting pull still updates remote-tracking refs during its fetch.
    log::invalidate_log_cache(repo);
    let output = result?;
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

pub async fn list_remotes(repo: &Path) -> AppResult<Vec<String>> {
    let output = GitRunner::run(
        repo,
        &["remote"],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(output
        .stdout_lossy()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect())
}

pub async fn get_push_preview(repo: &Path, remote: Option<&str>) -> AppResult<PushPreview> {
    let status_out = GitRunner::run(
        repo,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=no",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let parsed = status::parse_porcelain_v2_z(&status_out.stdout);
    let branch = parsed
        .branch
        .filter(|_| !parsed.is_detached && !parsed.is_unborn_head)
        .ok_or_else(|| invalid_argument("Cannot preview push on detached or unborn HEAD"))?;

    let remote = match remote.map(str::trim).filter(|s| !s.is_empty()) {
        Some(value) => {
            validate_revision(value, "Remote name")?;
            value.to_string()
        }
        None => match parsed
            .upstream
            .as_deref()
            .and_then(|up| up.split_once('/').map(|(r, _)| r.to_string()))
        {
            Some(r) => r,
            None => default_remote(repo).await,
        },
    };

    let (has_upstream, remote_branch, compare_base) = match parsed.upstream.as_deref() {
        Some(up) if up.starts_with(&format!("{remote}/")) => {
            let rest = up.trim_start_matches(&format!("{remote}/"));
            (true, rest.to_string(), Some(up.to_string()))
        }
        _ => {
            let candidate = format!("refs/remotes/{remote}/{branch}");
            if reference_exists(repo, &candidate).await? {
                (false, branch.clone(), Some(format!("{remote}/{branch}")))
            } else {
                (false, branch.clone(), None)
            }
        }
    };

    let (ahead, behind, commits) = if let Some(base) = compare_base {
        let count_range = format!("{base}...HEAD");
        let log_range = format!("{base}..HEAD");
        let read_only = GitRunOptions {
            read_only: true,
            ..Default::default()
        };
        let count_args = ["rev-list", "--count", "--left-right", &count_range, "--"];
        let log_args = ["log", "-n", "100", LOG_FORMAT, &log_range, "--"];
        let (counts, log_out) = tokio::try_join!(
            GitRunner::run(repo, &count_args, read_only.clone()),
            GitRunner::run(repo, &log_args, read_only),
        )?;
        let count_str = counts.stdout_lossy();
        let mut parts = count_str.split_whitespace();
        let behind = parts
            .next()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        let ahead = parts
            .next()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);

        let commits = log::parse_log_page(&log_out.stdout)?;
        (ahead, behind, commits)
    } else {
        let log_out = GitRunner::run(
            repo,
            &["log", "-n", "100", LOG_FORMAT, "HEAD", "--"],
            GitRunOptions {
                read_only: true,
                ..Default::default()
            },
        )
        .await?;
        let commits = log::parse_log_page(&log_out.stdout)?;
        (commits.len(), 0, commits)
    };

    Ok(PushPreview {
        branch,
        remote,
        remote_branch,
        has_upstream,
        ahead,
        behind,
        commits,
    })
}

pub async fn git_push(
    repo: &Path,
    set_upstream: bool,
    remote: Option<&str>,
    force_with_lease: bool,
) -> AppResult<SyncResult> {
    let explicit_remote = match remote.map(str::trim).filter(|s| !s.is_empty()) {
        Some(value) => {
            validate_revision(value, "Remote name")?;
            Some(value.to_string())
        }
        None => None,
    };

    let target_remote = if set_upstream || explicit_remote.is_some() {
        Some(match explicit_remote {
            Some(r) => r,
            None => default_remote(repo).await,
        })
    } else {
        None
    };

    let current_branch = if target_remote.is_some() {
        let out = GitRunner::run(
            repo,
            &["symbolic-ref", "--short", "HEAD"],
            GitRunOptions {
                read_only: true,
                allow_nonzero: true,
                ..Default::default()
            },
        )
        .await?;
        let trimmed = out.stdout_lossy().trim().to_string();
        if out.exit_code == 0 && !trimmed.is_empty() {
            trimmed
        } else {
            "HEAD".to_string()
        }
    } else {
        String::new()
    };

    let mut args = vec!["push"];
    if force_with_lease {
        args.push("--force-with-lease");
    }
    if set_upstream {
        args.push("--set-upstream");
    }
    if let Some(ref r) = target_remote {
        args.push(r);
        args.push(&current_branch);
    }
    let output = GitRunner::run(
        repo,
        &args,
        GitRunOptions {
            timeout: Some(Duration::from_secs(180)),
            ..Default::default()
        },
    )
    .await?;
    log::invalidate_log_cache(repo);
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
            &["init", "--quiet", "--bare", "-b", "main", remote.to_str().unwrap()],
        )
        .await;
        git(
            &repo,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )
        .await;
        git_push(&repo, true, None, false).await.unwrap();
        git_fetch(&repo).await.unwrap();
        git_pull(&repo, false).await.unwrap();
        let branches = list_branches(&repo).await.unwrap();
        assert!(branches.iter().any(
            |branch| branch.name == "main" && branch.upstream.as_deref() == Some("origin/main")
        ));

        let remotes = list_remotes(&repo).await.unwrap();
        assert_eq!(remotes, vec!["origin"]);

        tokio::fs::write(repo.join("b.txt"), "second\n")
            .await
            .unwrap();
        git(&repo, &["add", "b.txt"]).await;
        git(&repo, &["commit", "--quiet", "-m", "second commit"]).await;

        let preview = get_push_preview(&repo, Some("origin")).await.unwrap();
        assert_eq!(preview.branch, "main");
        assert_eq!(preview.remote, "origin");
        assert!(preview.has_upstream);
        assert_eq!(preview.ahead, 1);
        assert_eq!(preview.behind, 0);
        assert_eq!(preview.commits.len(), 1);
        assert_eq!(preview.commits[0].subject, "second commit");

        git_push(&repo, false, Some("origin"), false).await.unwrap();
        git(&repo, &["commit", "--amend", "--quiet", "-m", "amended second commit"]).await;

        let amended_preview = get_push_preview(&repo, None).await.unwrap();
        assert_eq!(amended_preview.ahead, 1);
        assert_eq!(amended_preview.behind, 1);

        git_push(&repo, false, Some("origin"), true).await.unwrap();
        let clean_preview = get_push_preview(&repo, None).await.unwrap();
        assert_eq!(clean_preview.ahead, 0);
        assert_eq!(clean_preview.behind, 0);
    }

    #[tokio::test]
    async fn conflicting_pull_invalidates_cached_remote_tracking_history() {
        let temp = TempDir::new().unwrap();
        let seed = temp.path().join("seed");
        let local = temp.path().join("local");
        let remote = temp.path().join("remote.git");
        tokio::fs::create_dir(&seed).await.unwrap();
        git(&seed, &["init", "--quiet", "-b", "main"]).await;
        git(&seed, &["config", "user.name", "JetGit Tests"]).await;
        git(&seed, &["config", "user.email", "jetgit@example.invalid"]).await;
        tokio::fs::write(seed.join("a.txt"), "base\n")
            .await
            .unwrap();
        git(&seed, &["add", "-A"]).await;
        git(&seed, &["commit", "--quiet", "-m", "base"]).await;
        git(
            temp.path(),
            &["init", "--quiet", "--bare", "-b", "main", remote.to_str().unwrap()],
        )
        .await;
        git(
            &seed,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )
        .await;
        git_push(&seed, true, None, false).await.unwrap();
        git(
            temp.path(),
            &[
                "clone",
                "--quiet",
                remote.to_str().unwrap(),
                local.to_str().unwrap(),
            ],
        )
        .await;
        git(&local, &["config", "user.name", "JetGit Tests"]).await;
        git(&local, &["config", "user.email", "jetgit@example.invalid"]).await;

        assert_eq!(
            log::get_log_page(&local, None, None, None, 0, 20)
                .await
                .unwrap()
                .len(),
            1
        );

        tokio::fs::write(seed.join("a.txt"), "remote\n")
            .await
            .unwrap();
        git(&seed, &["commit", "--quiet", "-am", "remote change"]).await;
        git_push(&seed, false, None, false).await.unwrap();

        tokio::fs::write(local.join("a.txt"), "local\n")
            .await
            .unwrap();
        git(&local, &["commit", "--quiet", "-am", "local change"]).await;
        git_pull(&local, false).await.unwrap_err();

        let items = log::get_log_page(&local, None, None, None, 0, 20)
            .await
            .unwrap();
        let subjects: Vec<&str> = items.iter().map(|item| item.subject.as_str()).collect();
        assert!(
            subjects.contains(&"remote change"),
            "stale log after pull: {subjects:?}"
        );
        assert!(
            subjects.contains(&"local change"),
            "missing local commit: {subjects:?}"
        );
    }
}
