use std::path::Path;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::runner::{GitRunOptions, GitRunner};

pub(crate) const LOG_FORMAT: &str = "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e%x00";
const DETAIL_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%B%x00";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitLogItem {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub refs: Vec<String>,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitFileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: char,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub hash: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub full_message: String,
    pub files: Vec<CommitFileChange>,
}

fn parse_error(message: impl Into<String>) -> AppError {
    AppError::InvalidRequest(message.into())
}

fn validate_revision(revision: &str) -> AppResult<()> {
    if revision.is_empty()
        || revision.starts_with('-')
        || revision
            .chars()
            .any(|c| c == '\0' || c == '\n' || c == '\r')
    {
        return Err(parse_error("Invalid Git revision or branch filter"));
    }
    Ok(())
}

fn without_git_record_newline(mut record: &[u8]) -> &[u8] {
    // git-log places a newline after each explicitly formatted NUL record.
    // Remove one framing newline, never whitespace from the commit itself.
    if record.first() == Some(&b'\n') {
        record = &record[1..];
    }
    record
}

pub(crate) fn parse_log_page(raw: &[u8]) -> AppResult<Vec<CommitLogItem>> {
    let mut commits = Vec::new();
    for record in raw.split(|byte| *byte == 0) {
        let record = without_git_record_newline(record);
        if record.is_empty() || record == b"\n" {
            continue;
        }
        let record = record.strip_suffix(b"\x1e").unwrap_or(record);
        let fields: Vec<&[u8]> = record.splitn(8, |byte| *byte == 0x1f).collect();
        if fields.len() != 8 {
            return Err(parse_error(format!(
                "Unexpected git log record: expected 8 fields, got {}",
                fields.len()
            )));
        }
        let timestamp = String::from_utf8_lossy(fields[5])
            .parse::<i64>()
            .map_err(|_| parse_error("Invalid timestamp in git log output"))?;
        let refs = String::from_utf8_lossy(fields[6]);
        commits.push(CommitLogItem {
            hash: String::from_utf8_lossy(fields[0]).into_owned(),
            short_hash: String::from_utf8_lossy(fields[1]).into_owned(),
            parents: String::from_utf8_lossy(fields[2])
                .split_whitespace()
                .map(ToOwned::to_owned)
                .collect(),
            author_name: String::from_utf8_lossy(fields[3]).into_owned(),
            author_email: String::from_utf8_lossy(fields[4]).into_owned(),
            timestamp,
            refs: if refs.trim().is_empty() {
                Vec::new()
            } else {
                refs.split(',')
                    .map(|reference| reference.trim().to_string())
                    .collect()
            },
            // split is bounded by the fixed field count in practice: %s is
            // the last field, and record framing is NUL rather than whitespace.
            subject: String::from_utf8_lossy(fields[7]).into_owned(),
        });
    }
    Ok(commits)
}

pub async fn get_log_page(
    repo: &Path,
    branch_filter: Option<&str>,
    search: Option<&str>,
    path_filter: Option<&str>,
    skip: usize,
    limit: usize,
) -> AppResult<Vec<CommitLogItem>> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    if let Some(branch) = branch_filter {
        validate_revision(branch)?;
    }
    if search.is_some_and(|query| query.contains('\0')) {
        return Err(parse_error("Search query cannot contain NUL"));
    }
    let clean_path = path_filter.map(str::trim).filter(|p| !p.is_empty());
    if let Some(path) = clean_path {
        if path.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
            return Err(parse_error("Invalid path filter"));
        }
    }
    // `--follow` only works for a single path, and git rejects it for directories.
    let is_dir = match clean_path {
        Some(path) => tokio::fs::metadata(repo.join(path))
            .await
            .map(|meta| meta.is_dir())
            .unwrap_or(false),
        None => false,
    };

    let max_count = format!("--max-count={}", limit.min(1000));
    let skip = format!("--skip={skip}");
    let grep = search.map(|query| format!("--grep={query}"));
    let mut args = vec!["log", "--date-order", LOG_FORMAT, &max_count, &skip];
    if let Some(grep) = grep.as_deref() {
        args.push(grep);
    }
    if clean_path.is_some() && !is_dir {
        args.push("--follow");
    }
    if let Some(branch) = branch_filter {
        args.push(branch);
    } else {
        args.push("--all");
    }
    args.push("--");
    if let Some(path) = clean_path {
        args.push(path);
    }

    let output = GitRunner::run(
        repo,
        &args,
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    parse_log_page(&output.stdout)
}

pub(crate) fn parse_name_status_z(raw: &[u8]) -> AppResult<Vec<CommitFileChange>> {
    let tokens: Vec<&[u8]> = raw.split(|byte| *byte == 0).collect();
    let mut changes = Vec::new();
    let mut index = 0;
    while index < tokens.len() {
        let token = tokens[index];
        index += 1;
        if token.is_empty() || token == b"\n" {
            continue;
        }

        let (status_token, inline_path) = match token.iter().position(|byte| *byte == b'\t') {
            Some(tab) => (&token[..tab], Some(&token[tab + 1..])),
            None => (token, None),
        };
        let status = String::from_utf8_lossy(status_token)
            .chars()
            .next()
            .ok_or_else(|| parse_error("Missing status in git diff-tree output"))?;
        if status == 'R' || status == 'C' {
            let old_path = match inline_path {
                Some(path) => path,
                None => {
                    let path = tokens.get(index).copied().ok_or_else(|| {
                        parse_error("Missing old path in git diff-tree rename record")
                    })?;
                    index += 1;
                    path
                }
            };
            let new_path = tokens
                .get(index)
                .copied()
                .ok_or_else(|| parse_error("Missing new path in git diff-tree rename record"))?;
            index += 1;
            changes.push(CommitFileChange {
                path: String::from_utf8_lossy(new_path).into_owned(),
                old_path: Some(String::from_utf8_lossy(old_path).into_owned()),
                status,
            });
        } else {
            let path = match inline_path {
                Some(path) => path,
                None => {
                    let path = tokens
                        .get(index)
                        .copied()
                        .ok_or_else(|| parse_error("Missing path in git diff-tree record"))?;
                    index += 1;
                    path
                }
            };
            changes.push(CommitFileChange {
                path: String::from_utf8_lossy(path).into_owned(),
                old_path: None,
                status,
            });
        }
    }
    Ok(changes)
}

pub async fn get_commit_files(repo: &Path, hash: &str) -> AppResult<Vec<CommitFileChange>> {
    validate_revision(hash)?;
    let output = GitRunner::run(
        repo,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-M",
            "-z",
            "--root",
            hash,
            "--",
        ],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    parse_name_status_z(&output.stdout)
}

pub async fn get_commit_detail(repo: &Path, hash: &str) -> AppResult<CommitDetail> {
    validate_revision(hash)?;
    let output = GitRunner::run(
        repo,
        &["show", "--no-patch", DETAIL_FORMAT, hash, "--"],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let record = output
        .stdout
        .split(|byte| *byte == 0)
        .next()
        .ok_or_else(|| parse_error("Missing git show output"))?;
    // The full message is last and may itself contain unit/record separators.
    let fields: Vec<&[u8]> = record.splitn(6, |byte| *byte == 0x1f).collect();
    if fields.len() != 6 {
        return Err(parse_error(format!(
            "Unexpected git show record: expected 6 fields, got {}",
            fields.len()
        )));
    }
    let timestamp = String::from_utf8_lossy(fields[4])
        .parse::<i64>()
        .map_err(|_| parse_error("Invalid timestamp in git show output"))?;
    let full_message = String::from_utf8_lossy(fields[5])
        .trim_end_matches('\n')
        .to_string();
    let files = get_commit_files(repo, hash).await?;
    Ok(CommitDetail {
        hash: String::from_utf8_lossy(fields[0]).into_owned(),
        parents: String::from_utf8_lossy(fields[1])
            .split_whitespace()
            .map(ToOwned::to_owned)
            .collect(),
        author_name: String::from_utf8_lossy(fields[2]).into_owned(),
        author_email: String::from_utf8_lossy(fields[3]).into_owned(),
        timestamp,
        full_message,
        files,
    })
}

fn parse_commit_messages(raw: &[u8]) -> Vec<String> {
    raw.split(|byte| *byte == 0)
        .filter_map(|record| {
            let record = without_git_record_newline(record);
            if record.is_empty() || record == b"\n" {
                None
            } else {
                Some(
                    String::from_utf8_lossy(record)
                        .trim_end_matches('\n')
                        .to_string(),
                )
            }
        })
        .collect()
}

pub async fn get_recent_commit_messages(repo: &Path, limit: usize) -> AppResult<Vec<String>> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let max_count = format!("--max-count={}", limit.min(1000));
    let output = GitRunner::run(
        repo,
        &["log", "--format=%B%x00", &max_count, "--"],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(parse_commit_messages(&output.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    async fn git(repo: &Path, args: &[&str]) {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?} failed: {error}"));
    }

    #[tokio::test]
    async fn fetches_paginated_log_and_commit_detail_including_root_commit() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "JetGit Tests"]).await;
        git(repo, &["config", "user.email", "jetgit@example.invalid"]).await;
        tokio::fs::write(repo.join("a file.txt"), "root\n")
            .await
            .unwrap();
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "root message"]).await;
        tokio::fs::write(repo.join("a file.txt"), "second\n")
            .await
            .unwrap();
        git(repo, &["commit", "--quiet", "-am", "needle second"]).await;

        let page = get_log_page(repo, None, None, None, 0, 1).await.unwrap();
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].subject, "needle second");
        assert_eq!(page[0].parents.len(), 1);
        let root_page = get_log_page(repo, Some("main"), None, None, 1, 100)
            .await
            .unwrap();
        assert_eq!(root_page.len(), 1);
        assert_eq!(root_page[0].subject, "root message");
        assert!(root_page[0].parents.is_empty());
        let filtered = get_log_page(repo, None, Some("needle"), None, 0, 100)
            .await
            .unwrap();
        assert_eq!(filtered.len(), 1);

        let root = get_commit_detail(repo, &root_page[0].hash).await.unwrap();
        assert_eq!(root.full_message, "root message");
        assert_eq!(root.files.len(), 1);
        assert_eq!(root.files[0].path, "a file.txt");
        assert_eq!(root.files[0].status, 'A');
        assert_eq!(
            get_recent_commit_messages(repo, 20).await.unwrap(),
            vec!["needle second", "root message"]
        );
    }

    async fn git_at(repo: &Path, args: &[&str], timestamp: i64) {
        let date = format!("{timestamp} +0000");
        let output = tokio::process::Command::new("git")
            .current_dir(repo)
            .args(args)
            .env("LC_ALL", "C")
            .env("GIT_AUTHOR_DATE", &date)
            .env("GIT_COMMITTER_DATE", &date)
            .output()
            .await
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[tokio::test]
    async fn interleaves_repeated_merges_with_date_order() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path();
        git(repo, &["init", "--quiet", "-b", "master"]).await;
        git(repo, &["config", "user.name", "JetGit Tests"]).await;
        git(repo, &["config", "user.email", "jetgit@example.invalid"]).await;
        let mut ts = 1_700_000_000i64;
        git_at(repo, &["commit", "--allow-empty", "-m", "root"], ts).await;
        git(repo, &["checkout", "--quiet", "-b", "sit"]).await;
        ts += 10;
        git_at(repo, &["commit", "--allow-empty", "-m", "sit-0"], ts).await;

        for i in 1..=4 {
            git(repo, &["checkout", "--quiet", "master"]).await;
            ts += 10;
            git_at(
                repo,
                &["commit", "--allow-empty", "-m", &format!("master-{i}")],
                ts,
            )
            .await;
            git(repo, &["checkout", "--quiet", "sit"]).await;
            ts += 10;
            git_at(
                repo,
                &["commit", "--allow-empty", "-m", &format!("sit-{i}")],
                ts,
            )
            .await;
            ts += 10;
            git_at(
                repo,
                &[
                    "merge",
                    "--quiet",
                    "--no-ff",
                    "master",
                    "-m",
                    &format!("Merge branch 'master' into sit ({i})"),
                ],
                ts,
            )
            .await;
        }

        git(repo, &["checkout", "--quiet", "master"]).await;
        ts += 10;
        git_at(repo, &["commit", "--allow-empty", "-m", "master-unmerged"], ts).await;
        git(repo, &["checkout", "--quiet", "sit"]).await;
        ts += 100;
        git_at(repo, &["commit", "--allow-empty", "-m", "sit-latest"], ts).await;

        let subjects: Vec<String> = get_log_page(repo, None, None, None, 0, 100)
            .await
            .unwrap()
            .into_iter()
            .map(|item| item.subject)
            .collect();
        let merge4 = subjects
            .iter()
            .position(|s| s == "Merge branch 'master' into sit (4)")
            .unwrap();
        let master4 = subjects.iter().position(|s| s == "master-4").unwrap();
        let merge3 = subjects
            .iter()
            .position(|s| s == "Merge branch 'master' into sit (3)")
            .unwrap();
        assert!(
            merge4 < master4 && master4 < merge3,
            "expected master-4 between merge 4 and merge 3, got {subjects:?}"
        );
    }

    #[tokio::test]
    async fn filters_log_by_file_and_follows_renames() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "JetGit Tests"]).await;
        git(repo, &["config", "user.email", "jetgit@example.invalid"]).await;
        tokio::fs::write(repo.join("old.txt"), "one\n").await.unwrap();
        tokio::fs::write(repo.join("other.txt"), "a\n").await.unwrap();
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "add both"]).await;
        git(repo, &["mv", "old.txt", "new.txt"]).await;
        git(repo, &["commit", "--quiet", "-m", "rename old to new"]).await;
        tokio::fs::write(repo.join("other.txt"), "b\n").await.unwrap();
        git(repo, &["commit", "--quiet", "-am", "touch other"]).await;

        let subjects: Vec<String> = get_log_page(repo, None, None, Some("new.txt"), 0, 50)
            .await
            .unwrap()
            .into_iter()
            .map(|item| item.subject)
            .collect();
        assert_eq!(subjects.len(), 2, "expected rename-followed history, got {subjects:?}");
        assert!(subjects.contains(&"rename old to new".to_string()));
        assert!(subjects.contains(&"add both".to_string()));
        assert!(!subjects.contains(&"touch other".to_string()));
    }

    #[tokio::test]
    async fn filters_log_by_directory() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "JetGit Tests"]).await;
        git(repo, &["config", "user.email", "jetgit@example.invalid"]).await;
        tokio::fs::create_dir_all(repo.join("sub")).await.unwrap();
        tokio::fs::write(repo.join("sub/a.txt"), "one\n").await.unwrap();
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "add sub"]).await;
        tokio::fs::write(repo.join("top.txt"), "one\n").await.unwrap();
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", "add top"]).await;

        let subjects: Vec<String> = get_log_page(repo, None, None, Some("sub"), 0, 50)
            .await
            .unwrap()
            .into_iter()
            .map(|item| item.subject)
            .collect();
        assert_eq!(subjects, vec!["add sub".to_string()]);
    }
}
