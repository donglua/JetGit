//! Selection-aware diff context assembly and change fingerprinting.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};

use crate::error::{AppError, AppResult};
use crate::fs::file::{is_binary_bytes, is_image_extension, read_repo_file, MAX_TEXT_FILE_BYTES};
use crate::git::partial_commit::{
    synthesize_partial_content, FileCommitSelection, FileSelectionMode,
};
use crate::git::runner::{GitRunOptions, GitRunner};
use crate::git::status::get_status;

/// Commit messages only need the shape of the change, so the budget is tight.
pub const COMMIT_DIFF_CHAR_BUDGET: usize = 24_000;
/// Reviews cite `path:line`, so they get the roomier budget from the spec.
pub const REVIEW_DIFF_CHAR_BUDGET: usize = 64_000;

const DIFF_CONTEXT_RADIUS: usize = 3;
/// Below this many characters a fragment keeps at most one hunk header and two
/// lines, which cannot support a review finding; spending budget on it is
/// worse than reporting the file as skipped.
const MIN_FILE_BUDGET: usize = 160;
/// Room kept free for the `[... truncated N lines ...]` marker so the marker
/// can never push a file past its share of the budget.
const TRUNCATION_MARKER_RESERVE: usize = 40;

const LOCKFILE_NAMES: &[&str] = &[
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "cargo.lock",
    "podfile.lock",
    "poetry.lock",
    "uv.lock",
    "pipfile.lock",
    "gemfile.lock",
    "composer.lock",
    "go.sum",
    "flake.lock",
    "mix.lock",
    "pubspec.lock",
];

const GENERATED_SUFFIXES: &[&str] = &[".min.js", ".min.mjs", ".min.css", ".map"];

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AiSkippedReason {
    Binary,
    Image,
    Lockfile,
    Generated,
    TooLarge,
    BudgetExceeded,
}

impl AiSkippedReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Binary => "binary",
            Self::Image => "image",
            Self::Lockfile => "lockfile",
            Self::Generated => "generated",
            Self::TooLarge => "tooLarge",
            Self::BudgetExceeded => "budgetExceeded",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSkippedFile {
    pub path: String,
    pub reason: AiSkippedReason,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDiffStats {
    pub included_files: usize,
    pub total_files: usize,
    pub truncated_files: Vec<String>,
    pub skipped_files: Vec<AiSkippedFile>,
    pub diff_hash: String,
    pub char_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltDiffContext {
    pub summary_table: String,
    pub diff_text: String,
    pub stats: AiDiffStats,
}

/// Lockfiles and compiled artifacts describe their generator, not the intent of
/// the change; the paths are still reported to the model through the summary.
pub fn is_lockfile_or_generated(path: &str) -> Option<AiSkippedReason> {
    let name = Path::new(path)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(path)
        .to_ascii_lowercase();
    if LOCKFILE_NAMES.contains(&name.as_str()) {
        return Some(AiSkippedReason::Lockfile);
    }
    if GENERATED_SUFFIXES
        .iter()
        .any(|suffix| name.ends_with(suffix))
    {
        return Some(AiSkippedReason::Generated);
    }
    None
}

/// Streaming FNV-1a 64 over `parts`, each terminated by a NUL separator so that
/// `["ab", "c"]` and `["a", "bc"]` fingerprint differently. Rendered as 16
/// lowercase hex characters.
pub fn fnv1a_hex(parts: &[&str]) -> String {
    let mut hasher = Fnv1a64::new();
    for part in parts {
        hasher.update_field(part);
    }
    hasher.finish_hex()
}

struct Fnv1a64 {
    state: u64,
}

impl Fnv1a64 {
    fn new() -> Self {
        Self {
            state: FNV_OFFSET_BASIS,
        }
    }

    fn update(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.state ^= u64::from(*byte);
            self.state = self.state.wrapping_mul(FNV_PRIME);
        }
    }

    fn update_field(&mut self, value: &str) {
        self.update(value.as_bytes());
        self.update(&[0]);
    }

    fn finish_hex(&self) -> String {
        format!("{:016x}", self.state)
    }
}

struct FileEntry {
    path: String,
    added: usize,
    deleted: usize,
    diff: String,
}

pub async fn build_diff_context(
    repo: &Path,
    selections: &[FileCommitSelection],
    amend: bool,
    char_budget: usize,
) -> AppResult<BuiltDiffContext> {
    if selections.is_empty() {
        return Err(AppError::AiEmptySelection);
    }
    let status = get_status(repo).await?;
    if !status.is_git_repo {
        return Err(AppError::NotAGitRepo(repo.display().to_string()));
    }
    let base_rev = if status.is_unborn_head {
        None
    } else if amend {
        // Amending rewrites HEAD, so the model must see everything the rewritten
        // commit will contain: HEAD's own change plus the working tree.
        if head_has_parent(repo).await? {
            Some("HEAD~1")
        } else {
            None
        }
    } else {
        Some("HEAD")
    };

    let mut ordered: Vec<&FileCommitSelection> = selections.iter().collect();
    ordered.sort_by(|left, right| left.path.cmp(&right.path));

    let mut entries: Vec<FileEntry> = Vec::new();
    let mut skipped: Vec<AiSkippedFile> = Vec::new();
    let mut fingerprint = Fnv1a64::new();

    for selection in ordered {
        let path = selection.path.as_str();
        let base_path = selection
            .old_path
            .as_deref()
            .filter(|old| *old != path)
            .unwrap_or(path);

        let ignored = is_lockfile_or_generated(path)
            .or_else(|| selection.old_path.as_deref().and_then(is_lockfile_or_generated));
        if let Some(reason) = ignored {
            record_skip(&mut fingerprint, &mut skipped, path, base_path, reason);
            continue;
        }
        if is_image_extension(path)
            || selection
                .old_path
                .as_deref()
                .map(is_image_extension)
                .unwrap_or(false)
        {
            record_skip(
                &mut fingerprint,
                &mut skipped,
                path,
                base_path,
                AiSkippedReason::Image,
            );
            continue;
        }

        let base_bytes = match base_rev {
            Some(rev) => blob_at(repo, rev, base_path).await?,
            None => Vec::new(),
        };
        let working_bytes = match read_repo_file(repo, path).await? {
            Some(file) => file.bytes,
            None => Vec::new(),
        };
        let (base_text, working_text) = match text_content(base_bytes, working_bytes) {
            Ok(pair) => pair,
            Err(reason) => {
                record_skip(&mut fingerprint, &mut skipped, path, base_path, reason);
                continue;
            }
        };

        let target_text = match &selection.mode {
            FileSelectionMode::Full => working_text,
            FileSelectionMode::Partial {
                selected_line_indices,
            } => {
                let selected: HashSet<usize> = selected_line_indices.iter().copied().collect();
                // Frontend `selected_line_indices` are always computed against HEAD;
                // under `amend`, `base_text` is `HEAD~1`, so synthesize against
                // HEAD first and then diff the result against `HEAD~1`.
                let partial_base = if amend && !status.is_unborn_head && base_rev != Some("HEAD") {
                    let head_bytes = blob_at(repo, "HEAD", base_path).await?;
                    match text_content(head_bytes, Vec::new()) {
                        Ok((head_text, _)) => head_text,
                        Err(reason) => {
                            record_skip(&mut fingerprint, &mut skipped, path, base_path, reason);
                            continue;
                        }
                    }
                } else {
                    base_text.clone()
                };
                synthesize_partial_content(&partial_base, &working_text, &selected)
            }
        };

        let diff = TextDiff::from_lines(&base_text, &target_text);
        let mut added = 0usize;
        let mut deleted = 0usize;
        for change in diff.iter_all_changes() {
            match change.tag() {
                ChangeTag::Insert => added += 1,
                ChangeTag::Delete => deleted += 1,
                ChangeTag::Equal => {}
            }
        }
        let old_header = format!("a/{base_path}");
        let new_header = format!("b/{path}");
        let mut unified = diff.unified_diff();
        unified
            .context_radius(DIFF_CONTEXT_RADIUS)
            .header(&old_header, &new_header);
        let unified = unified.to_string();

        // Fingerprinted before truncation so a change in a dropped tail still
        // invalidates a cached review.
        fingerprint.update_field(path);
        fingerprint.update_field(base_path);
        fingerprint.update_field(&unified);
        entries.push(FileEntry {
            path: path.to_string(),
            added,
            deleted,
            diff: unified,
        });
    }

    let per_file_cap = char_budget / 4;
    let mut remaining = char_budget;
    let mut diff_text = String::new();
    let mut truncated_files: Vec<String> = Vec::new();
    let mut fill_order: Vec<usize> = (0..entries.len()).collect();
    fill_order.sort_by(|&left, &right| {
        let left_size = entries[left].added + entries[left].deleted;
        let right_size = entries[right].added + entries[right].deleted;
        left_size
            .cmp(&right_size)
            .then_with(|| entries[left].path.cmp(&entries[right].path))
    });
    let mut non_empty_left = fill_order
        .iter()
        .filter(|&&index| !entries[index].diff.is_empty())
        .count();

    // Smallest changes first: one huge generated file must not crowd out the
    // small, review-relevant ones, while small commit sets can still use up to
    // the full remaining budget instead of wasting 75% at a static quarter cap.
    for index in fill_order {
        let entry = &entries[index];
        if entry.diff.is_empty() {
            continue;
        }
        let files_left = non_empty_left.max(1);
        non_empty_left = non_empty_left.saturating_sub(1);
        if remaining < MIN_FILE_BUDGET {
            skipped.push(AiSkippedFile {
                path: entry.path.clone(),
                reason: AiSkippedReason::BudgetExceeded,
            });
            continue;
        }
        let allowed = per_file_cap.max(remaining / files_left).min(remaining);
        let needed = entry.diff.chars().count();
        if needed <= allowed {
            diff_text.push_str(&entry.diff);
            remaining -= needed;
            continue;
        }
        let (kept, dropped) = truncate_diff(&entry.diff, allowed);
        if kept.is_empty() {
            skipped.push(AiSkippedFile {
                path: entry.path.clone(),
                reason: AiSkippedReason::BudgetExceeded,
            });
            continue;
        }
        let marker = format!("\n[... truncated {dropped} lines ...]\n");
        remaining = remaining.saturating_sub(kept.chars().count() + marker.chars().count());
        diff_text.push_str(&kept);
        diff_text.push_str(&marker);
        truncated_files.push(entry.path.clone());
    }

    truncated_files.sort();
    skipped.sort_by(|left, right| left.path.cmp(&right.path));

    let mut rows: BTreeMap<&str, String> = BTreeMap::new();
    for entry in &entries {
        rows.insert(
            entry.path.as_str(),
            format!("{} | +{}/-{}", entry.path, entry.added, entry.deleted),
        );
    }
    for skip in &skipped {
        rows.insert(
            skip.path.as_str(),
            format!("{} (skipped: {})", skip.path, skip.reason.as_str()),
        );
    }
    let summary_table = rows.into_values().collect::<Vec<_>>().join("\n");

    let stats = AiDiffStats {
        included_files: selections.len().saturating_sub(skipped.len()),
        total_files: selections.len(),
        truncated_files,
        skipped_files: skipped,
        diff_hash: fingerprint.finish_hex(),
        char_count: diff_text.chars().count(),
    };
    Ok(BuiltDiffContext {
        summary_table,
        diff_text,
        stats,
    })
}

fn record_skip(
    fingerprint: &mut Fnv1a64,
    skipped: &mut Vec<AiSkippedFile>,
    path: &str,
    base_path: &str,
    reason: AiSkippedReason,
) {
    // Skipped files still feed the fingerprint: adding a lockfile to the
    // selection must invalidate a cached review of the same diff text.
    fingerprint.update_field(path);
    fingerprint.update_field(base_path);
    fingerprint.update_field(reason.as_str());
    skipped.push(AiSkippedFile {
        path: path.to_string(),
        reason,
    });
}

fn text_content(
    base: Vec<u8>,
    working: Vec<u8>,
) -> Result<(String, String), AiSkippedReason> {
    for bytes in [&base, &working] {
        if bytes.len() > MAX_TEXT_FILE_BYTES {
            return Err(AiSkippedReason::TooLarge);
        }
        if is_binary_bytes(bytes) {
            return Err(AiSkippedReason::Binary);
        }
    }
    let base = String::from_utf8(base).map_err(|_| AiSkippedReason::Binary)?;
    let working = String::from_utf8(working).map_err(|_| AiSkippedReason::Binary)?;
    Ok((base, working))
}

/// Cuts `text` to at most `limit` characters on a line boundary, keeping room
/// for the marker, and reports how many lines were dropped.
fn truncate_diff(text: &str, limit: usize) -> (String, usize) {
    let total_lines = text.lines().count();
    let mut kept: String = text
        .chars()
        .take(limit.saturating_sub(TRUNCATION_MARKER_RESERVE))
        .collect();
    match kept.rfind('\n') {
        Some(index) => kept.truncate(index + 1),
        None => kept.clear(),
    }
    let dropped = total_lines.saturating_sub(kept.lines().count());
    (kept, dropped)
}

async fn head_has_parent(repo: &Path) -> AppResult<bool> {
    let output = GitRunner::run(
        repo,
        &["rev-list", "--parents", "-n", "1", "HEAD"],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(output.exit_code == 0 && output.stdout_lossy().split_whitespace().count() > 1)
}

async fn blob_at(repo: &Path, rev: &str, path: &str) -> AppResult<Vec<u8>> {
    let object = format!("{rev}:{path}");
    let output = GitRunner::run(
        repo,
        &["cat-file", "blob", &object],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            ..Default::default()
        },
    )
    .await?;
    // A path absent from the baseline is an addition, not a failure.
    if output.exit_code != 0 {
        return Ok(Vec::new());
    }
    Ok(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    async fn git(repo: &Path, args: &[&str]) -> Vec<u8> {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?}: {error}"))
            .stdout
    }

    async fn init() -> TempDir {
        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init", "--quiet"]).await;
        git(temp.path(), &["config", "user.name", "JetGit Tests"]).await;
        git(
            temp.path(),
            &["config", "user.email", "jetgit@example.invalid"],
        )
        .await;
        temp
    }

    async fn write(repo: &Path, rel_path: &str, content: &str) {
        let target = repo.join(rel_path);
        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent).await.unwrap();
        }
        tokio::fs::write(target, content).await.unwrap();
    }

    async fn commit_all(repo: &Path, message: &str) {
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", message]).await;
    }

    fn full(path: &str) -> FileCommitSelection {
        FileCommitSelection {
            path: path.into(),
            old_path: None,
            mode: FileSelectionMode::Full,
        }
    }

    fn bulk(label: &str) -> String {
        (0..120)
            .map(|index| format!("{label} line {index:03} padding padding padding\n"))
            .collect()
    }

    #[test]
    fn skips_lockfiles_and_minified_assets() {
        assert_eq!(
            is_lockfile_or_generated("pnpm-lock.yaml"),
            Some(AiSkippedReason::Lockfile)
        );
        assert_eq!(
            is_lockfile_or_generated("Cargo.lock"),
            Some(AiSkippedReason::Lockfile)
        );
        assert_eq!(
            is_lockfile_or_generated("web/pnpm-lock.yaml"),
            Some(AiSkippedReason::Lockfile)
        );
        assert_eq!(
            is_lockfile_or_generated("dist/app.min.js"),
            Some(AiSkippedReason::Generated)
        );
        assert_eq!(
            is_lockfile_or_generated("app.js.map"),
            Some(AiSkippedReason::Generated)
        );
        assert_eq!(is_lockfile_or_generated("src/main.rs"), None);
        assert_eq!(
            serde_json::to_string(&AiSkippedReason::TooLarge).unwrap(),
            "\"tooLarge\""
        );
        assert_eq!(
            serde_json::to_string(&AiSkippedReason::BudgetExceeded).unwrap(),
            "\"budgetExceeded\""
        );
    }

    #[test]
    fn fnv1a_hex_uses_the_64_bit_offset_basis_and_separates_parts() {
        assert_eq!(fnv1a_hex(&[]), "cbf29ce484222325");
        let hash = fnv1a_hex(&["src/main.rs", "diff"]);
        assert_eq!(hash.len(), 16);
        assert!(hash
            .chars()
            .all(|value| value.is_ascii_hexdigit() && !value.is_ascii_uppercase()));
        assert_eq!(hash, fnv1a_hex(&["src/main.rs", "diff"]));
        assert_ne!(hash, fnv1a_hex(&["src/main.rs", "difF"]));
        assert_ne!(fnv1a_hex(&["ab", "c"]), fnv1a_hex(&["a", "bc"]));
    }

    #[tokio::test]
    async fn builds_partial_selection_unified_diff_with_real_line_numbers() {
        let temp = init().await;
        let base: String = (1..=24).map(|index| format!("line{index:02}\n")).collect();
        write(temp.path(), "app.txt", &base).await;
        commit_all(temp.path(), "base").await;

        let working = base
            .replace("line02\n", "changed02\n")
            .replace("line20\n", "changed20\n");
        write(temp.path(), "app.txt", &working).await;

        let selected: Vec<usize> = TextDiff::from_lines(&base, &working)
            .iter_all_changes()
            .enumerate()
            .filter_map(|(index, change)| {
                (change.value() == "line02\n" || change.value() == "changed02\n").then_some(index)
            })
            .collect();
        assert_eq!(selected.len(), 2);

        let context = build_diff_context(
            temp.path(),
            &[FileCommitSelection {
                path: "app.txt".into(),
                old_path: None,
                mode: FileSelectionMode::Partial {
                    selected_line_indices: selected,
                },
            }],
            false,
            REVIEW_DIFF_CHAR_BUDGET,
        )
        .await
        .unwrap();

        assert!(
            context.diff_text.contains("+changed02"),
            "selected line missing: {}",
            context.diff_text
        );
        assert!(
            !context.diff_text.contains("changed20"),
            "unselected line leaked: {}",
            context.diff_text
        );
        assert!(
            context.diff_text.contains("@@ -1,5 +1,5 @@"),
            "hunk header must carry real line numbers: {}",
            context.diff_text
        );
        assert!(context.diff_text.contains("--- a/app.txt"));
        assert!(context.diff_text.contains("+++ b/app.txt"));
        assert_eq!(context.summary_table, "app.txt | +1/-1");
        assert_eq!(context.stats.total_files, 1);
        assert_eq!(context.stats.included_files, 1);
        assert_eq!(context.stats.diff_hash.len(), 16);
    }

    #[tokio::test]
    async fn amend_mode_diffs_against_head_parent() {
        let temp = init().await;
        write(temp.path(), "a.txt", "first\n").await;
        commit_all(temp.path(), "one").await;
        write(temp.path(), "a.txt", "first\nsecond\n").await;
        commit_all(temp.path(), "two").await;
        write(temp.path(), "a.txt", "first\nsecond\nthird\n").await;

        let amended = build_diff_context(
            temp.path(),
            &[full("a.txt")],
            true,
            REVIEW_DIFF_CHAR_BUDGET,
        )
        .await
        .unwrap();
        assert!(
            amended.diff_text.contains("+second"),
            "amend must include HEAD's own change: {}",
            amended.diff_text
        );
        assert!(
            amended.diff_text.contains("+third"),
            "amend must include working tree changes: {}",
            amended.diff_text
        );

        let plain = build_diff_context(
            temp.path(),
            &[full("a.txt")],
            false,
            REVIEW_DIFF_CHAR_BUDGET,
        )
        .await
        .unwrap();
        assert!(
            !plain.diff_text.contains("+second"),
            "non-amend must diff against HEAD only: {}",
            plain.diff_text
        );
        assert!(plain.diff_text.contains("+third"));
    }

    #[tokio::test]
    async fn truncates_large_diff_respecting_budget_and_tracks_hash() {
        let temp = init().await;
        let names = ["alpha.txt", "beta.txt", "gamma.txt"];
        for name in names {
            write(temp.path(), name, &bulk("base")).await;
        }
        commit_all(temp.path(), "base").await;
        for name in names {
            write(temp.path(), name, &bulk("work")).await;
        }
        let selections: Vec<FileCommitSelection> = names.iter().map(|name| full(name)).collect();

        let context = build_diff_context(temp.path(), &selections, false, 600)
            .await
            .unwrap();
        assert!(
            !context.stats.truncated_files.is_empty(),
            "expected truncation with a 600 char budget: {:?}",
            context.stats
        );
        assert!(
            context.diff_text.contains("[... truncated"),
            "truncated diff must be marked: {}",
            context.diff_text
        );
        assert!(
            context.diff_text.len() <= 600 + 400,
            "budget overshot: {} chars",
            context.diff_text.len()
        );
        assert_eq!(context.stats.total_files, 3);
        let first_hash = context.stats.diff_hash.clone();

        let again = build_diff_context(temp.path(), &selections, false, 600)
            .await
            .unwrap();
        assert_eq!(again.stats.diff_hash, first_hash);

        // One byte differs, and it sits past the truncation point of every file.
        write(temp.path(), "gamma.txt", &bulk("wirk")).await;
        let changed = build_diff_context(temp.path(), &selections, false, 600)
            .await
            .unwrap();
        assert_ne!(changed.stats.diff_hash, first_hash);
    }

    #[tokio::test]
    async fn amend_partial_selection_synthesizes_against_head() {
        let temp = init().await;
        let base: String = (1..=10).map(|index| format!("line{index:02}\n")).collect();
        write(temp.path(), "app.txt", &base).await;
        commit_all(temp.path(), "one").await;

        let head = base.replace("line02\n", "head02\n");
        write(temp.path(), "app.txt", &head).await;
        commit_all(temp.path(), "two").await;

        let working = head
            .replace("line05\n", "work05\n")
            .replace("line09\n", "work09\n");
        write(temp.path(), "app.txt", &working).await;

        let selected: Vec<usize> = TextDiff::from_lines(&head, &working)
            .iter_all_changes()
            .enumerate()
            .filter_map(|(index, change)| {
                (change.value() == "line05\n" || change.value() == "work05\n").then_some(index)
            })
            .collect();

        let context = build_diff_context(
            temp.path(),
            &[FileCommitSelection {
                path: "app.txt".into(),
                old_path: None,
                mode: FileSelectionMode::Partial {
                    selected_line_indices: selected,
                },
            }],
            true,
            REVIEW_DIFF_CHAR_BUDGET,
        )
        .await
        .unwrap();

        assert!(context.diff_text.contains("+head02"));
        assert!(context.diff_text.contains("+work05"));
        assert!(!context.diff_text.contains("work09"));
    }

    #[tokio::test]
    async fn single_large_file_uses_full_budget_beyond_quarter_cap() {
        let temp = init().await;
        write(temp.path(), "solo.txt", &bulk("base")).await;
        commit_all(temp.path(), "base").await;
        write(temp.path(), "solo.txt", &bulk("work")).await;

        let context = build_diff_context(
            temp.path(),
            &[full("solo.txt")],
            false,
            COMMIT_DIFF_CHAR_BUDGET,
        )
        .await
        .unwrap();

        assert!(context.stats.truncated_files.is_empty());
        assert!(context.stats.char_count > COMMIT_DIFF_CHAR_BUDGET / 4);
    }

    #[tokio::test]
    async fn empty_selections_returns_ai_empty_selection() {
        let temp = init().await;
        let result = build_diff_context(temp.path(), &[], false, COMMIT_DIFF_CHAR_BUDGET).await;
        assert!(matches!(result, Err(AppError::AiEmptySelection)));
    }
}
