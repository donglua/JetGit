use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use tokio::io::AsyncReadExt;

use crate::error::{AppError, AppResult};
use crate::fs::file::{is_binary_bytes, resolve_existing_path};
use crate::git::runner::{GitRunOptions, GitRunner};

const ZERO_HASH: &str = "0000000000000000000000000000000000000000";
const MAX_BLAME_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub line_number: usize,
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub author_mail: String,
    pub author_time: i64,
    pub summary: String,
    pub is_uncommitted: bool,
}

#[derive(Debug, Default, Clone)]
struct BlameCommitMeta {
    author: String,
    author_mail: String,
    author_time: i64,
    summary: String,
}

fn parse_porcelain(raw: &[u8]) -> AppResult<Vec<BlameLine>> {
    let text = String::from_utf8_lossy(raw);
    let mut result = Vec::new();
    let mut lines = text.lines();
    let mut commit_cache: HashMap<String, BlameCommitMeta> = HashMap::new();

    while let Some(header) = lines.next() {
        if header.is_empty() {
            continue;
        }
        let mut parts = header.split_whitespace();
        let hash = parts
            .next()
            .ok_or_else(|| AppError::InvalidRequest("Malformed git blame header".into()))?
            .to_string();
        let _orig_line = parts.next();
        let final_line = parts
            .next()
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or_else(|| AppError::InvalidRequest("Malformed git blame line number".into()))?;

        let mut meta = commit_cache.get(&hash).cloned().unwrap_or_default();
        let mut updated_meta = false;

        for line in lines.by_ref() {
            if line.starts_with('\t') {
                break;
            }
            if let Some(value) = line.strip_prefix("author ") {
                meta.author = value.to_string();
                updated_meta = true;
            } else if let Some(value) = line.strip_prefix("author-mail ") {
                meta.author_mail = value.trim_matches(|c| c == '<' || c == '>').to_string();
                updated_meta = true;
            } else if let Some(value) = line.strip_prefix("author-time ") {
                meta.author_time = value.parse::<i64>().unwrap_or(0);
                updated_meta = true;
            } else if let Some(value) = line.strip_prefix("summary ") {
                meta.summary = value.to_string();
                updated_meta = true;
            }
        }

        if updated_meta || !commit_cache.contains_key(&hash) {
            commit_cache.insert(hash.clone(), meta.clone());
        }

        let is_uncommitted = hash == ZERO_HASH;
        let short_hash = if is_uncommitted {
            String::new()
        } else {
            hash.chars().take(8).collect()
        };
        result.push(BlameLine {
            line_number: final_line,
            hash,
            short_hash,
            author: meta.author,
            author_mail: meta.author_mail,
            author_time: meta.author_time,
            summary: meta.summary,
            is_uncommitted,
        });
    }
    Ok(result)
}

async fn validate_blame_target(repo: &Path, path: &str) -> AppResult<()> {
    let resolved = resolve_existing_path(repo, path).await?;
    let metadata = tokio::fs::metadata(&resolved).await?;
    if metadata.len() > MAX_BLAME_FILE_BYTES {
        return Err(AppError::BinaryOrLargeFile(path.into()));
    }
    let mut file = tokio::fs::File::open(&resolved).await?;
    let mut head = [0u8; 8192];
    let mut read_len = 0usize;
    while read_len < head.len() {
        let n = file.read(&mut head[read_len..]).await?;
        if n == 0 {
            break;
        }
        read_len += n;
    }
    if is_binary_bytes(&head[..read_len]) {
        return Err(AppError::BinaryOrLargeFile(path.into()));
    }
    Ok(())
}

pub async fn get_file_blame(repo: &Path, path: &str) -> AppResult<Vec<BlameLine>> {
    validate_blame_target(repo, path).await?;
    let output = GitRunner::run(
        repo,
        &["blame", "--porcelain", "--", path],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let stdout = output.stdout;
    tokio::task::spawn_blocking(move || parse_porcelain(&stdout))
        .await
        .map_err(|e| AppError::InvalidRequest(format!("Blame parse task failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_committed_and_uncommitted_lines() {
        let sample = concat!(
            "1111111111111111111111111111111111111111 1 1 1\n",
            "author Alice\n",
            "author-mail <alice@example.com>\n",
            "author-time 1700000000\n",
            "summary Initial commit\n",
            "filename a.txt\n",
            "\tline one\n",
            "0000000000000000000000000000000000000000 2 2 1\n",
            "author Not Committed Yet\n",
            "author-mail <not.committed.yet>\n",
            "author-time 1700000100\n",
            "summary Version of a.txt from index\n",
            "filename a.txt\n",
            "\tline two\n",
        );
        let parsed = parse_porcelain(sample.as_bytes()).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].line_number, 1);
        assert_eq!(parsed[0].short_hash, "11111111");
        assert_eq!(parsed[0].author, "Alice");
        assert_eq!(parsed[0].author_mail, "alice@example.com");
        assert!(!parsed[0].is_uncommitted);

        assert_eq!(parsed[1].line_number, 2);
        assert!(parsed[1].is_uncommitted);
        assert_eq!(parsed[1].short_hash, "");
    }

    #[tokio::test]
    async fn blames_real_file_in_temp_repo() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        for args in [
            vec!["init", "--quiet", "-b", "main"],
            vec!["config", "user.name", "Bob"],
            vec!["config", "user.email", "bob@example.com"],
        ] {
            GitRunner::run(repo, &args, GitRunOptions::default()).await.unwrap();
        }
        std::fs::write(repo.join("hello.rs"), "fn main() {}\nlet a = 1;\n").unwrap();
        GitRunner::run(repo, &["add", "hello.rs"], GitRunOptions::default()).await.unwrap();
        GitRunner::run(repo, &["commit", "-m", "add hello"], GitRunOptions::default()).await.unwrap();
        std::fs::write(
            repo.join("hello.rs"),
            "fn main() {}\nlet a = 1;\n// local 1\n// local 2\n",
        )
        .unwrap();

        let lines = get_file_blame(repo, "hello.rs").await.unwrap();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].author, "Bob");
        assert_eq!(lines[0].summary, "add hello");
        assert!(!lines[0].is_uncommitted);
        assert_eq!(lines[1].author, "Bob");
        assert_eq!(lines[1].summary, "add hello");
        assert!(!lines[1].is_uncommitted);
        assert!(lines[2].is_uncommitted);
        assert!(lines[3].is_uncommitted);
        assert_eq!(lines[2].author, lines[3].author);
    }

    #[test]
    fn parses_compact_porcelain_reusing_cached_commit_headers() {
        let sample = concat!(
            "1111111111111111111111111111111111111111 1 1 2\n",
            "author Alice\n",
            "author-mail <alice@example.com>\n",
            "author-time 1700000000\n",
            "summary Initial commit\n",
            "filename a.txt\n",
            "\tline one\n",
            "1111111111111111111111111111111111111111 2 2\n",
            "\tline two\n",
        );
        let parsed = parse_porcelain(sample.as_bytes()).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[1].author, "Alice");
        assert_eq!(parsed[1].author_mail, "alice@example.com");
        assert_eq!(parsed[1].author_time, 1700000000);
        assert_eq!(parsed[1].summary, "Initial commit");
        assert_eq!(parsed[1].line_number, 2);
    }

    #[tokio::test]
    async fn rejects_oversized_and_binary_files_before_blame() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        for args in [
            vec!["init", "--quiet", "-b", "main"],
            vec!["config", "user.name", "Bob"],
            vec!["config", "user.email", "bob@example.com"],
        ] {
            GitRunner::run(repo, &args, GitRunOptions::default()).await.unwrap();
        }

        let big_data = vec![b'a'; 2 * 1024 * 1024 + 1];
        std::fs::write(repo.join("large.txt"), big_data).unwrap();
        let large_err = get_file_blame(repo, "large.txt").await.unwrap_err();
        assert!(matches!(large_err, AppError::BinaryOrLargeFile(_)));

        std::fs::write(repo.join("bin.dat"), b"abc\x00def\n").unwrap();
        let bin_err = get_file_blame(repo, "bin.dat").await.unwrap_err();
        assert!(matches!(bin_err, AppError::BinaryOrLargeFile(_)));
    }
}
