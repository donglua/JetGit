use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::fs::file::{is_binary_bytes, MAX_TEXT_FILE_BYTES};
use crate::git::runner::{GitRunOptions, GitRunner};

const MAX_INDEXED_FILES: usize = 25_000;
const FILE_INDEX_TTL: Duration = Duration::from_secs(30);
const MAX_LINE_TEXT_CHARS: usize = 300;
const HEAD_PROBE_BYTES: usize = 8192;

static REPO_FILE_INDEX_CACHE: OnceLock<RwLock<HashMap<PathBuf, CachedFileIndex>>> =
    OnceLock::new();

struct CachedFileIndex {
    files: Vec<String>,
    expires_at: Instant,
}

fn file_index_cache() -> &'static RwLock<HashMap<PathBuf, CachedFileIndex>> {
    REPO_FILE_INDEX_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

pub(crate) fn invalidate_file_index_cache(repo: &Path) {
    let canonical = std::fs::canonicalize(repo).ok();
    let mut cache = file_index_cache().write().unwrap_or_else(|e| e.into_inner());
    cache.remove(repo);
    if let Some(ref canon) = canonical {
        cache.remove(canon);
    }
}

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
        ".git"
            | "node_modules"
            | "target"
            | "build"
            | "dist"
            | ".gradle"
            | ".idea"
            | ".next"
            | ".turbo"
            | ".pnpm-store"
            | ".venv"
            | "__pycache__"
            | "Pods"
            | "DerivedData"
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
    {
        let now = Instant::now();
        let cache = file_index_cache().read().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = cache.get(&root) {
            if entry.expires_at > now {
                return Ok(entry.files.clone());
            }
        }
    }

    let files = if GitRunner::resolve_git_dir(&root).await.is_ok() {
        let opts = GitRunOptions {
            read_only: true,
            ..Default::default()
        };
        let (all_output, deleted_output) = tokio::try_join!(
            GitRunner::run(
                &root,
                &["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
                opts.clone(),
            ),
            GitRunner::run(&root, &["ls-files", "--deleted", "-z"], opts),
        )?;
        let all_raw = all_output.stdout;
        let deleted_raw = deleted_output.stdout;
        tokio::task::spawn_blocking(move || {
            let deleted: HashSet<&[u8]> = deleted_raw
                .split(|byte| *byte == 0)
                .filter(|chunk| !chunk.is_empty())
                .collect();
            let mut set = BTreeSet::new();
            for chunk in all_raw.split(|byte| *byte == 0) {
                if chunk.is_empty() || deleted.contains(chunk) {
                    continue;
                }
                set.insert(String::from_utf8_lossy(chunk).into_owned());
                if set.len() >= MAX_INDEXED_FILES {
                    break;
                }
            }
            set.into_iter().collect::<Vec<_>>()
        })
        .await
        .map_err(|e| AppError::InvalidRequest(format!("File index task failed: {e}")))?
    } else {
        let scan_root = root.clone();
        tokio::task::spawn_blocking(move || collect_non_git_files(&scan_root))
            .await
            .map_err(|e| AppError::InvalidRequest(format!("File index task failed: {e}")))?
    };

    let now = Instant::now();
    let mut cache = file_index_cache().write().unwrap_or_else(|e| e.into_inner());
    cache.retain(|_, entry| entry.expires_at > now);
    cache.insert(
        root,
        CachedFileIndex {
            files: files.clone(),
            expires_at: now + FILE_INDEX_TTL,
        },
    );

    Ok(files)
}

fn glob_match_chars(p: &[char], text: &str) -> bool {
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

#[derive(Clone)]
enum CompiledPattern {
    DirPrefix { prefix: String, slash_prefix: String },
    Glob { chars: Vec<char>, match_full_path: bool },
    Substring(String),
}

impl CompiledPattern {
    fn compile(pattern: &str) -> Self {
        if pattern.ends_with('/') {
            Self::DirPrefix {
                prefix: pattern.to_string(),
                slash_prefix: format!("/{pattern}"),
            }
        } else if pattern.contains('*') || pattern.contains('?') {
            Self::Glob {
                chars: pattern.chars().collect(),
                match_full_path: pattern.contains('/'),
            }
        } else {
            Self::Substring(pattern.to_string())
        }
    }

    fn matches(&self, rel_lower: &str, file_lower: &str) -> bool {
        match self {
            Self::DirPrefix {
                prefix,
                slash_prefix,
            } => rel_lower.starts_with(prefix) || rel_lower.contains(slash_prefix),
            Self::Glob {
                chars,
                match_full_path,
            } => {
                let target = if *match_full_path {
                    rel_lower
                } else {
                    file_lower
                };
                glob_match_chars(chars, target)
            }
            Self::Substring(sub) => rel_lower.contains(sub),
        }
    }
}

#[derive(Clone)]
struct CompiledFileFilter {
    positives: Vec<CompiledPattern>,
    negatives: Vec<CompiledPattern>,
}

impl CompiledFileFilter {
    fn compile(filter: Option<&str>) -> Self {
        let Some(raw) = filter.map(str::trim).filter(|s| !s.is_empty()) else {
            return Self {
                positives: Vec::new(),
                negatives: Vec::new(),
            };
        };
        let mut positives = Vec::new();
        let mut negatives = Vec::new();
        for token in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let lower = token.to_lowercase();
            if let Some(neg) = lower.strip_prefix('!').map(str::trim) {
                if !neg.is_empty() {
                    negatives.push(CompiledPattern::compile(neg));
                }
            } else {
                positives.push(CompiledPattern::compile(&lower));
            }
        }
        Self {
            positives,
            negatives,
        }
    }

    fn matches(&self, rel_path: &str) -> bool {
        if self.positives.is_empty() && self.negatives.is_empty() {
            return true;
        }
        let rel_lower = rel_path.to_lowercase();
        let file_lower = rel_lower.rsplit('/').next().unwrap_or(&rel_lower);
        if self
            .negatives
            .iter()
            .any(|pat| pat.matches(&rel_lower, file_lower))
        {
            return false;
        }
        if self.positives.is_empty() {
            return true;
        }
        self.positives
            .iter()
            .any(|pat| pat.matches(&rel_lower, file_lower))
    }
}

#[cfg(test)]
pub(crate) fn matches_file_filter(rel_path: &str, filter: Option<&str>) -> bool {
    CompiledFileFilter::compile(filter).matches(rel_path)
}

struct QueryMatcher {
    query: String,
    query_lower: String,
    match_len: usize,
    case_sensitive: bool,
    is_ascii: bool,
}

impl QueryMatcher {
    fn new(query: &str, case_sensitive: bool) -> Self {
        let query_lower = if case_sensitive {
            String::new()
        } else {
            query.to_lowercase()
        };
        let match_len = if case_sensitive {
            query.chars().count()
        } else {
            query_lower.chars().count()
        };
        let is_ascii = query.is_ascii() && query_lower.is_ascii();
        Self {
            query: query.to_string(),
            query_lower,
            match_len,
            case_sensitive,
            is_ascii,
        }
    }
}

fn truncate_line_text(line: &str) -> String {
    line.chars().take(MAX_LINE_TEXT_CHARS).collect()
}

fn collect_line_matches(
    rel_path: &str,
    line_number: usize,
    raw_line: &str,
    matcher: &QueryMatcher,
    matches: &mut Vec<SearchMatchItem>,
    limit: usize,
) -> bool {
    let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
    let mut line_text: Option<String> = None;

    if matcher.case_sensitive {
        for (byte_idx, _) in line.match_indices(&matcher.query) {
            let column = line[..byte_idx].chars().count() + 1;
            let preview = line_text.get_or_insert_with(|| truncate_line_text(line));
            matches.push(SearchMatchItem {
                path: rel_path.to_string(),
                line_number,
                column,
                match_length: matcher.match_len,
                line_text: preview.clone(),
            });
            if matches.len() >= limit {
                return true;
            }
        }
        return false;
    }

    if matcher.is_ascii && line.is_ascii() {
        let q_bytes = matcher.query_lower.as_bytes();
        let l_bytes = line.as_bytes();
        if l_bytes.len() < q_bytes.len() {
            return false;
        }
        let mut i = 0usize;
        while i + q_bytes.len() <= l_bytes.len() {
            if l_bytes[i..i + q_bytes.len()].eq_ignore_ascii_case(q_bytes) {
                let preview = line_text.get_or_insert_with(|| truncate_line_text(line));
                matches.push(SearchMatchItem {
                    path: rel_path.to_string(),
                    line_number,
                    column: i + 1,
                    match_length: matcher.match_len,
                    line_text: preview.clone(),
                });
                if matches.len() >= limit {
                    return true;
                }
                i += q_bytes.len();
            } else {
                i += 1;
            }
        }
        return false;
    }

    let lower = line.to_lowercase();
    for (byte_idx, _) in lower.match_indices(&matcher.query_lower) {
        let column = lower[..byte_idx].chars().count() + 1;
        let preview = line_text.get_or_insert_with(|| truncate_line_text(line));
        matches.push(SearchMatchItem {
            path: rel_path.to_string(),
            line_number,
            column,
            match_length: matcher.match_len,
            line_text: preview.clone(),
        });
        if matches.len() >= limit {
            return true;
        }
    }
    false
}

fn parse_git_grep_output(
    raw: &[u8],
    matcher: &QueryMatcher,
    filter: &CompiledFileFilter,
    limit: usize,
) -> SearchFilesResponse {
    let mut matches = Vec::new();
    let mut seen_files: HashSet<String> = HashSet::new();
    let mut truncated = false;

    for record in raw.split(|byte| *byte == b'\n') {
        if record.is_empty() {
            continue;
        }
        let Some(first_nul) = record.iter().position(|byte| *byte == 0) else {
            continue;
        };
        let path_bytes = &record[..first_nul];
        let rest = &record[first_nul + 1..];
        let Some(second_nul) = rest.iter().position(|byte| *byte == 0) else {
            continue;
        };
        let line_no_bytes = &rest[..second_nul];
        let line_bytes = &rest[second_nul + 1..];

        let Ok(rel_path) = std::str::from_utf8(path_bytes) else {
            continue;
        };
        if !filter.matches(rel_path) {
            continue;
        }
        let Ok(line_no_str) = std::str::from_utf8(line_no_bytes) else {
            continue;
        };
        let Ok(line_number) = line_no_str.parse::<usize>() else {
            continue;
        };
        let Ok(raw_line) = std::str::from_utf8(line_bytes) else {
            continue;
        };

        let prev_len = matches.len();
        let hit_limit =
            collect_line_matches(rel_path, line_number, raw_line, matcher, &mut matches, limit);
        if matches.len() > prev_len && !seen_files.contains(rel_path) {
            seen_files.insert(rel_path.to_string());
        }
        if hit_limit {
            truncated = true;
            break;
        }
    }

    SearchFilesResponse {
        matches,
        truncated,
        files_searched: seen_files.len(),
    }
}

fn read_text_file_if_searchable(full_path: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(full_path).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_TEXT_FILE_BYTES as u64 {
        return None;
    }
    let mut file = std::fs::File::open(full_path).ok()?;
    let mut head = [0u8; HEAD_PROBE_BYTES];
    let mut head_len = 0usize;
    let mut eof = false;
    while head_len < head.len() {
        match file.read(&mut head[head_len..]) {
            Ok(0) => {
                eof = true;
                break;
            }
            Ok(n) => head_len += n,
            Err(_) => return None,
        }
    }
    if is_binary_bytes(&head[..head_len]) {
        return None;
    }
    let mut buf = Vec::with_capacity(meta.len().min(MAX_TEXT_FILE_BYTES as u64) as usize);
    buf.extend_from_slice(&head[..head_len]);
    if !eof {
        file.read_to_end(&mut buf).ok()?;
        if buf.len() > MAX_TEXT_FILE_BYTES {
            return None;
        }
    }
    String::from_utf8(buf).ok()
}

async fn search_with_parallel_scan(
    root: PathBuf,
    query: String,
    case_sensitive: bool,
    filter: CompiledFileFilter,
    limit: usize,
) -> AppResult<SearchFilesResponse> {
    let files = list_repo_files(&root).await?;
    tokio::task::spawn_blocking(move || {
        let candidate_files: Vec<String> = files
            .into_iter()
            .filter(|rel_path| filter.matches(rel_path))
            .collect();
        if candidate_files.is_empty() {
            return SearchFilesResponse {
                matches: Vec::new(),
                truncated: false,
                files_searched: 0,
            };
        }

        let matcher = QueryMatcher::new(&query, case_sensitive);
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(candidate_files.len());
        let chunk_size = candidate_files.len().div_ceil(worker_count);
        let found_count = AtomicUsize::new(0);

        let chunk_results: Vec<(Vec<SearchMatchItem>, usize)> = std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(worker_count);
            for chunk in candidate_files.chunks(chunk_size) {
                let root_ref = &root;
                let matcher_ref = &matcher;
                let found_ref = &found_count;
                handles.push(scope.spawn(move || {
                    let mut local_matches = Vec::new();
                    let mut local_files_searched = 0usize;
                    'chunk: for rel_path in chunk {
                        if found_ref.load(Ordering::Relaxed) >= limit {
                            break;
                        }
                        let Some(content) = read_text_file_if_searchable(&root_ref.join(rel_path))
                        else {
                            continue;
                        };
                        local_files_searched += 1;
                        for (idx, raw_line) in content.lines().enumerate() {
                            let before = local_matches.len();
                            let hit_limit = collect_line_matches(
                                rel_path,
                                idx + 1,
                                raw_line,
                                matcher_ref,
                                &mut local_matches,
                                limit,
                            );
                            let added = local_matches.len() - before;
                            if added > 0 {
                                found_ref.fetch_add(added, Ordering::Relaxed);
                            }
                            if hit_limit || found_ref.load(Ordering::Relaxed) >= limit {
                                break 'chunk;
                            }
                        }
                    }
                    (local_matches, local_files_searched)
                }));
            }
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap_or_default())
                .collect()
        });

        let mut matches = Vec::new();
        let mut files_searched = 0usize;
        let mut truncated = false;
        for (chunk_matches, chunk_files) in chunk_results {
            files_searched += chunk_files;
            for item in chunk_matches {
                matches.push(item);
                if matches.len() >= limit {
                    truncated = true;
                    break;
                }
            }
            if truncated {
                break;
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

    let root = tokio::fs::canonicalize(repo).await?;
    let limit = max_results.unwrap_or(500).clamp(1, 2000);
    let filter = CompiledFileFilter::compile(file_pattern);

    if GitRunner::resolve_git_dir(&root).await.is_ok()
        && !query.contains('\n')
        && !query.contains('\r')
    {
        let mut args = vec!["grep", "-n", "-I", "-F", "-z", "--untracked"];
        if !case_sensitive {
            args.push("-i");
        }
        args.push("-e");
        args.push(query);

        if let Ok(output) = GitRunner::run(
            &root,
            &args,
            GitRunOptions {
                read_only: true,
                allow_nonzero: true,
                ..Default::default()
            },
        )
        .await
        {
            if output.exit_code == 1 {
                return Ok(SearchFilesResponse {
                    matches: Vec::new(),
                    truncated: false,
                    files_searched: 0,
                });
            }
            if output.exit_code == 0 {
                let raw = output.stdout;
                let matcher = QueryMatcher::new(query, case_sensitive);
                let filter_clone = filter.clone();
                return tokio::task::spawn_blocking(move || {
                    parse_git_grep_output(&raw, &matcher, &filter_clone, limit)
                })
                .await
                .map_err(|e| AppError::InvalidRequest(format!("Search task failed: {e}")));
            }
        }
    }

    search_with_parallel_scan(root, query.to_string(), case_sensitive, filter, limit).await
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

    #[tokio::test]
    async fn git_grep_matches_fallback_scan_parity_and_handles_dash_queries() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "t@e.com"]).await;
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::write(repo.join(".gitignore"), "ignored.rs\n").unwrap();
        std::fs::write(repo.join("src/app.rs"), "-flag Hello\nhello again\n-flag two\n").unwrap();
        std::fs::write(repo.join("src/app_test.rs"), "-flag hello test\n").unwrap();
        std::fs::write(repo.join("ignored.rs"), "-flag hello ignored\n").unwrap();
        std::fs::write(repo.join("bin.dat"), b"\x00-flag hello\x00").unwrap();
        git(repo, &["add", ".gitignore", "src/app.rs", "src/app_test.rs", "bin.dat"]).await;
        git(repo, &["commit", "-m", "init"]).await;

        let root = tokio::fs::canonicalize(repo).await.unwrap();

        for (query, case_sensitive, filter_pat, limit) in [
            ("HELLO", false, Some("*.rs, !*test*"), None),
            ("Hello", true, Some("*.rs, !*test*"), Some(1)),
            ("-flag", true, Some("*.rs, !*test*"), None),
            ("nonexistent_needle", false, None, None),
        ] {
            let grep_res = search_in_files(repo, query, case_sensitive, filter_pat, limit)
                .await
                .unwrap();
            let fallback_res = search_with_parallel_scan(
                root.clone(),
                query.to_string(),
                case_sensitive,
                CompiledFileFilter::compile(filter_pat),
                limit.unwrap_or(500).clamp(1, 2000),
            )
            .await
            .unwrap();
            assert_eq!(grep_res.matches, fallback_res.matches, "query={query}");
            assert_eq!(grep_res.truncated, fallback_res.truncated, "query={query}");
        }
    }

    #[tokio::test]
    async fn list_repo_files_caches_excludes_deleted_and_invalidates() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "t@e.com"]).await;
        std::fs::write(repo.join("a.rs"), "fn a() {}\n").unwrap();
        std::fs::write(repo.join("deleted.rs"), "fn d() {}\n").unwrap();
        git(repo, &["add", "a.rs", "deleted.rs"]).await;
        git(repo, &["commit", "-m", "init"]).await;
        std::fs::remove_file(repo.join("deleted.rs")).unwrap();

        let first = list_repo_files(repo).await.unwrap();
        assert_eq!(first, vec!["a.rs".to_string()]);

        std::fs::write(repo.join("new_file.rs"), "fn n() {}\n").unwrap();
        let cached = list_repo_files(repo).await.unwrap();
        assert_eq!(cached, vec!["a.rs".to_string()]);

        invalidate_file_index_cache(repo);
        let refreshed = list_repo_files(repo).await.unwrap();
        assert_eq!(refreshed, vec!["a.rs".to_string(), "new_file.rs".to_string()]);
    }
}
