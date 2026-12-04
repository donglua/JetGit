use std::path::Path;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::fs::file::resolve_safe_path;
use crate::git::runner::{GitRunOptions, GitRunner};

const ZERO_HASH: &str = "0000000000000000000000000000000000000000";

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

fn parse_line_porcelain(raw: &[u8]) -> AppResult<Vec<BlameLine>> {
    let text = String::from_utf8_lossy(raw);
    let mut result = Vec::new();
    let mut lines = text.lines();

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

        let mut author = String::new();
        let mut author_mail = String::new();
        let mut author_time = 0_i64;
        let mut summary = String::new();

        for meta in lines.by_ref() {
            if meta.starts_with('\t') {
                break;
            }
            if let Some(value) = meta.strip_prefix("author ") {
                author = value.to_string();
            } else if let Some(value) = meta.strip_prefix("author-mail ") {
                author_mail = value.trim_matches(|c| c == '<' || c == '>').to_string();
            } else if let Some(value) = meta.strip_prefix("author-time ") {
                author_time = value.parse::<i64>().unwrap_or(0);
            } else if let Some(value) = meta.strip_prefix("summary ") {
                summary = value.to_string();
            }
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
            author,
            author_mail,
            author_time,
            summary,
            is_uncommitted,
        });
    }
    Ok(result)
}

pub async fn get_file_blame(repo: &Path, path: &str) -> AppResult<Vec<BlameLine>> {
    resolve_safe_path(repo, path)?;
    let output = GitRunner::run(
        repo,
        &["blame", "--line-porcelain", "--", path],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    parse_line_porcelain(&output.stdout)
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
        let parsed = parse_line_porcelain(sample.as_bytes()).unwrap();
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
        std::fs::write(repo.join("hello.rs"), "fn main() {}\n").unwrap();
        GitRunner::run(repo, &["add", "hello.rs"], GitRunOptions::default()).await.unwrap();
        GitRunner::run(repo, &["commit", "-m", "add hello"], GitRunOptions::default()).await.unwrap();
        std::fs::write(repo.join("hello.rs"), "fn main() {}\n// local\n").unwrap();

        let lines = get_file_blame(repo, "hello.rs").await.unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].author, "Bob");
        assert_eq!(lines[0].summary, "add hello");
        assert!(!lines[0].is_uncommitted);
        assert!(lines[1].is_uncommitted);
    }
}
