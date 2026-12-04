use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::fs::file::{is_binary_bytes, MAX_TEXT_FILE_BYTES};
use crate::git::runner::{GitRunOptions, GitRunner};

const MAX_INDEXED_FILES: usize = 25_000;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatchItem {
    pub path: String,
    pub line_number: usize,
    pub column: usize,
    pub match_length: usize,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchFilesResponse {
    pub matches: Vec<SearchMatchItem>,
    pub truncated: bool,
    pub files_searched: usize,
}

fn should_skip_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | "build" | "dist" | ".gradle" | ".idea" | ".pnpm-store"
    )
}

fn collect_non_git_files(root: &Path) -> Vec<String> {
    let mut results = Vec::new();
    let mut stack = vec![PathBuf::new()];
    while let Some(rel_dir) = stack.pop() {
        let abs_dir = if rel_dir.as_os_str().is_empty() {
            root.to_path_buf()
        } else {
            root.join(&rel_dir)
        };
        let Ok(read_dir) = std::fs::read_dir(&abs_dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if file_type.is_dir() {
                if !should_skip_dir(&name) {
                    stack.push(if rel_dir.as_os_str().is_empty() {
                        PathBuf::from(&name)
                    } else {
                        rel_dir.join(&name)
                    });
                }
            } else if file_type.is_file() {
                let rel_path = if rel_dir.as_os_str().is_empty() {
                    name
                } else {
                    format!("{}/{name}", rel_dir.to_string_lossy().replace('\\', "/"))
                };
                results.push(rel_path);
                if results.len() >= MAX_INDEXED_FILES {
                    results.sort();
                    return results;
                }
            }
        }
    }
    results.sort();
    results
}

pub async fn list_repo_files(repo: &Path) -> AppResult<Vec<String>> {
    let root = tokio::fs::canonicalize(repo).await?;
    if GitRunner::resolve_git_dir(&root).await.is_ok() {
        let output = GitRunner::run(
            &root,
            &["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
            GitRunOptions {
                read_only: true,
                ..Default::default()
            },
        )
        .await?;
        let raw = output.stdout;
        let files = tokio::task::spawn_blocking(move || {
            let mut set = BTreeSet::new();
            for chunk in raw.split(|byte| *byte == 0) {
                if chunk.is_empty() {
                    continue;
                }
                let rel = String::from_utf8_lossy(chunk).into_owned();
                if set.len() >= MAX_INDEXED_FILES {
                    break;
                }
                set.insert(rel);
            }
            set.into_iter()
                .filter(|rel| {
                    std::fs::symlink_metadata(root.join(rel))
                        .is_ok_and(|meta| meta.file_type().is_file())
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|e| AppError::InvalidRequest(format!("File index task failed: {e}")))?;
        return Ok(files);
    }

    tokio::task::spawn_blocking(move || collect_non_git_files(&root))
        .await
        .map_err(|e| AppError::InvalidRequest(format!("File index task failed: {e}")))
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some((pi, ti));
            pi += 1;
        } else if let Some((star_pi, star_ti)) = star {
            pi = star_pi + 1;
            let next_ti = star_ti + 1;
            star = Some((star_pi, next_ti));
            ti = next_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn matches_single_pattern(rel_lower: &str, file_lower: &str, pattern: &str) -> bool {
    if pattern.ends_with('/') {
        return rel_lower.starts_with(pattern) || rel_lower.contains(&format!("/{pattern}"));
    }
    if pattern.contains('*') || pattern.contains('?') {
        let target = if pattern.contains('/') {
            rel_lower
        } else {
            file_lower
        };
        return glob_match(pattern, target);
    }
    rel_lower.contains(pattern)
}

pub(crate) fn matches_file_filter(rel_path: &str, filter: Option<&str>) -> bool {
    let Some(raw) = filter.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let rel_lower = rel_path.to_lowercase();
    let file_lower = rel_lower.rsplit('/').next().unwrap_or(&rel_lower);
    let mut positives = Vec::new();
    for token in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let lower = token.to_lowercase();
        if let Some(neg) = lower.strip_prefix('!').map(str::trim) {
            if !neg.is_empty() && matches_single_pattern(&rel_lower, file_lower, neg) {
                return false;
            }
        } else {
            positives.push(lower);
        }
    }
    if positives.is_empty() {
        return true;
    }
    positives
        .iter()
        .any(|pat| matches_single_pattern(&rel_lower, file_lower, pat))
}

pub async fn search_in_files(
    repo: &Path,
    query: &str,
    case_sensitive: bool,
    file_pattern: Option<&str>,
    max_results: Option<usize>,
) -> AppResult<SearchFilesResponse> {
    if query.is_empty() {
        return Ok(SearchFilesResponse {
            matches: Vec::new(),
            truncated: false,
            files_searched: 0,
        });
    }
    if query.contains('\0') {
        return Err(AppError::InvalidRequest("Search query cannot contain NUL".into()));
    }
    let files = list_repo_files(repo).await?;
    let root = tokio::fs::canonicalize(repo).await?;
    let limit = max_results.unwrap_or(500).clamp(1, 2000);
    let query = query.to_string();
    let pattern = file_pattern.map(ToOwned::to_owned);

    tokio::task::spawn_blocking(move || {
        let query_lower = if case_sensitive {
            String::new()
        } else {
            query.to_lowercase()
        };
        let query_char_len = query.chars().count();
        let query_lower_char_len = query_lower.chars().count();
        let mut matches = Vec::new();
        let mut truncated = false;
        let mut files_searched = 0usize;

        'outer: for rel_path in files {
            if !matches_file_filter(&rel_path, pattern.as_deref()) {
                continue;
            }
            let full_path = root.join(&rel_path);
            let Ok(meta) = std::fs::symlink_metadata(&full_path) else {
                continue;
            };
            if !meta.file_type().is_file() || meta.len() > MAX_TEXT_FILE_BYTES as u64 {
                continue;
            }
            let Ok(bytes) = std::fs::read(&full_path) else {
                continue;
            };
            if is_binary_bytes(&bytes) {
                continue;
            }
            let Ok(content) = std::str::from_utf8(&bytes) else {
                continue;
            };
            files_searched += 1;

            for (idx, raw_line) in content.lines().enumerate() {
                let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
                if case_sensitive {
                    for (byte_idx, _) in line.match_indices(&query) {
                        let column = line[..byte_idx].chars().count() + 1;
                        matches.push(SearchMatchItem {
                            path: rel_path.clone(),
                            line_number: idx + 1,
                            column,
                            match_length: query_char_len,
                            line_text: line.chars().take(300).collect(),
                        });
                        if matches.len() >= limit {
                            truncated = true;
                            break 'outer;
                        }
                    }
                } else {
                    let lower = line.to_lowercase();
                    for (byte_idx, _) in lower.match_indices(&query_lower) {
                        let column = lower[..byte_idx].chars().count() + 1;
                        matches.push(SearchMatchItem {
                            path: rel_path.clone(),
                            line_number: idx + 1,
                            column,
                            match_length: query_lower_char_len,
                            line_text: line.chars().take(300).collect(),
                        });
                        if matches.len() >= limit {
                            truncated = true;
                            break 'outer;
                        }
                    }
                }
            }
        }

        SearchFilesResponse {
            matches,
            truncated,
            files_searched,
        }
    })
    .await
    .map_err(|e| AppError::InvalidRequest(format!("Search task failed: {e}")))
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
    fn file_filter_supports_globs_and_exclusions() {
        assert!(matches_file_filter("src/App.tsx", None));
        assert!(matches_file_filter("src/App.tsx", Some("*.ts, *.tsx, !*.test.ts")));
        assert!(!matches_file_filter("src/App.test.ts", Some("*.ts, *.tsx, !*.test.ts")));
        assert!(matches_file_filter("src/features/a.rs", Some("src/")));
        assert!(!matches_file_filter("docs/a.rs", Some("src/")));
    }

    #[tokio::test]
    async fn lists_tracked_and_untracked_excluding_gitignored_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        std::fs::write(repo.join(".gitignore"), "*.log\n").unwrap();
        std::fs::write(repo.join("tracked.rs"), "fn a() {}\n").unwrap();
        git(repo, &["add", ".gitignore", "tracked.rs"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "t@e.com"]).await;
        git(repo, &["commit", "-m", "init"]).await;

        std::fs::write(repo.join("new.rs"), "fn b() {}\n").unwrap();
        std::fs::write(repo.join("ignored.log"), "secret\n").unwrap();
        std::fs::remove_file(repo.join("tracked.rs")).unwrap();

        let files = list_repo_files(repo).await.unwrap();
        assert!(files.contains(&"new.rs".to_string()));
        assert!(!files.contains(&"ignored.log".to_string()));
        assert!(!files.contains(&"tracked.rs".to_string()));
    }

    #[tokio::test]
    async fn lists_non_git_directory_skipping_build_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("src/main.ts"), "console.log(1)\n").unwrap();
        std::fs::write(root.join("node_modules/pkg/index.js"), "ignored\n").unwrap();

        let files = list_repo_files(root).await.unwrap();
        assert_eq!(files, vec!["src/main.ts".to_string()]);
    }

    #[tokio::test]
    async fn searches_text_respecting_case_filter_binary_and_limit() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        std::fs::write(repo.join("a.rs"), "Hello world\nhello again\n").unwrap();
        std::fs::write(repo.join("a_test.rs"), "hello test\n").unwrap();
        std::fs::write(repo.join("bin.dat"), b"\x00hello\x00").unwrap();

        let insensitive = search_in_files(repo, "HELLO", false, Some("*.rs, !*test*"), None)
            .await
            .unwrap();
        assert_eq!(insensitive.files_searched, 1);
        assert_eq!(insensitive.matches.len(), 2);
        assert!(!insensitive.truncated);
        assert_eq!(insensitive.matches[0].line_number, 1);
        assert_eq!(insensitive.matches[0].column, 1);

        let sensitive = search_in_files(repo, "Hello", true, Some("*.rs, !*test*"), Some(1))
            .await
            .unwrap();
        assert_eq!(sensitive.matches.len(), 1);
        assert!(sensitive.truncated);
    }
}
