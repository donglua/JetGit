use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use similar::{DiffTag, TextDiff};

use crate::error::{AppError, AppResult};
use crate::git::runner::{GitRunOptions, GitRunner};

const MAX_TEXT_FILE_BYTES: usize = 5 * 1024 * 1024;
static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MergeRegion {
    Resolved {
        text: String,
    },
    Conflict {
        id: usize,
        base: String,
        ours: String,
        theirs: String,
        ours_start_line: usize,
        ours_end_line: usize,
        theirs_start_line: usize,
        theirs_end_line: usize,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MergeConflictData {
    pub path: String,
    pub base: String,
    pub ours: String,
    pub theirs: String,
    pub regions: Vec<MergeRegion>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Edit {
    base_start: usize,
    base_end: usize,
    side_start: usize,
    side_end: usize,
}

fn collect_edits(diff: &TextDiff<'_, '_, '_, str>) -> Vec<Edit> {
    let mut edits = Vec::new();
    let mut current: Option<Edit> = None;
    for operation in diff.ops() {
        let (tag, base_range, side_range) = operation.as_tag_tuple();
        if tag == DiffTag::Equal {
            if let Some(edit) = current.take() {
                edits.push(edit);
            }
            continue;
        }
        match &mut current {
            Some(edit) => {
                // Consecutive delete/insert operations form one replacement.
                edit.base_start = edit.base_start.min(base_range.start);
                edit.base_end = edit.base_end.max(base_range.end);
                edit.side_start = edit.side_start.min(side_range.start);
                edit.side_end = edit.side_end.max(side_range.end);
            }
            None => {
                current = Some(Edit {
                    base_start: base_range.start,
                    base_end: base_range.end,
                    side_start: side_range.start,
                    side_end: side_range.end,
                });
            }
        }
    }
    if let Some(edit) = current {
        edits.push(edit);
    }
    edits
}

fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

fn push_resolved(regions: &mut Vec<MergeRegion>, text: String) {
    if text.is_empty() {
        return;
    }
    if let Some(MergeRegion::Resolved { text: previous }) = regions.last_mut() {
        previous.push_str(&text);
    } else {
        regions.push(MergeRegion::Resolved { text });
    }
}

fn resolved(text: &str) -> Vec<MergeRegion> {
    vec![MergeRegion::Resolved {
        text: text.to_string(),
    }]
}

fn side_range(edits: &[Edit], base_start: usize, base_end: usize) -> (usize, usize) {
    let first = edits.first().expect("a diff3 cluster has a side edit");
    let last = edits.last().expect("a diff3 cluster has a side edit");
    let unchanged_prefix = first.base_start - base_start;
    let unchanged_suffix = base_end - last.base_end;
    (
        first.side_start - unchanged_prefix,
        last.side_end + unchanged_suffix,
    )
}

/// Builds deterministic, zero-based/half-open diff3 regions. Touching edit
/// intervals are coalesced so a divergent insertion at a changed boundary is
/// not silently discarded. Identical results and one-sided-only changes are
/// emitted as resolved text rather than false conflicts.
pub fn build_three_way_regions(base: &str, ours: &str, theirs: &str) -> Vec<MergeRegion> {
    if ours == theirs {
        return resolved(ours);
    }
    if ours == base {
        return resolved(theirs);
    }
    if theirs == base {
        return resolved(ours);
    }

    let base_lines = lines(base);
    let ours_lines = lines(ours);
    let theirs_lines = lines(theirs);
    let ours_diff = TextDiff::from_slices(&base_lines, &ours_lines);
    let theirs_diff = TextDiff::from_slices(&base_lines, &theirs_lines);
    let ours_edits = collect_edits(&ours_diff);
    let theirs_edits = collect_edits(&theirs_diff);

    let mut regions = Vec::new();
    let mut base_position = 0;
    let mut ours_index = 0;
    let mut theirs_index = 0;
    let mut conflict_id = 0;

    while ours_index < ours_edits.len() || theirs_index < theirs_edits.len() {
        if ours_index >= ours_edits.len() {
            let edit = &theirs_edits[theirs_index];
            push_resolved(
                &mut regions,
                base_lines[base_position..edit.base_start].concat(),
            );
            push_resolved(
                &mut regions,
                theirs_lines[edit.side_start..edit.side_end].concat(),
            );
            base_position = edit.base_end;
            theirs_index += 1;
            continue;
        }
        if theirs_index >= theirs_edits.len() {
            let edit = &ours_edits[ours_index];
            push_resolved(
                &mut regions,
                base_lines[base_position..edit.base_start].concat(),
            );
            push_resolved(
                &mut regions,
                ours_lines[edit.side_start..edit.side_end].concat(),
            );
            base_position = edit.base_end;
            ours_index += 1;
            continue;
        }

        let ours_edit = &ours_edits[ours_index];
        let theirs_edit = &theirs_edits[theirs_index];
        if ours_edit.base_end < theirs_edit.base_start {
            push_resolved(
                &mut regions,
                base_lines[base_position..ours_edit.base_start].concat(),
            );
            push_resolved(
                &mut regions,
                ours_lines[ours_edit.side_start..ours_edit.side_end].concat(),
            );
            base_position = ours_edit.base_end;
            ours_index += 1;
            continue;
        }
        if theirs_edit.base_end < ours_edit.base_start {
            push_resolved(
                &mut regions,
                base_lines[base_position..theirs_edit.base_start].concat(),
            );
            push_resolved(
                &mut regions,
                theirs_lines[theirs_edit.side_start..theirs_edit.side_end].concat(),
            );
            base_position = theirs_edit.base_end;
            theirs_index += 1;
            continue;
        }

        // Grow transitively: one broad edit can overlap several smaller edits
        // on the other side, including zero-width insertions at its boundaries.
        let cluster_start = ours_edit.base_start.min(theirs_edit.base_start);
        let mut cluster_end = ours_edit.base_end.max(theirs_edit.base_end);
        let ours_cluster_start = ours_index;
        let theirs_cluster_start = theirs_index;
        loop {
            let mut grew = false;
            while ours_index < ours_edits.len() && ours_edits[ours_index].base_start <= cluster_end
            {
                cluster_end = cluster_end.max(ours_edits[ours_index].base_end);
                ours_index += 1;
                grew = true;
            }
            while theirs_index < theirs_edits.len()
                && theirs_edits[theirs_index].base_start <= cluster_end
            {
                cluster_end = cluster_end.max(theirs_edits[theirs_index].base_end);
                theirs_index += 1;
                grew = true;
            }
            if !grew {
                break;
            }
        }

        push_resolved(
            &mut regions,
            base_lines[base_position..cluster_start].concat(),
        );
        let ours_cluster = &ours_edits[ours_cluster_start..ours_index];
        let theirs_cluster = &theirs_edits[theirs_cluster_start..theirs_index];
        let (ours_start, ours_end) = side_range(ours_cluster, cluster_start, cluster_end);
        let (theirs_start, theirs_end) = side_range(theirs_cluster, cluster_start, cluster_end);
        let base_text = base_lines[cluster_start..cluster_end].concat();
        let ours_text = ours_lines[ours_start..ours_end].concat();
        let theirs_text = theirs_lines[theirs_start..theirs_end].concat();

        if ours_text == theirs_text {
            push_resolved(&mut regions, ours_text);
        } else if ours_text == base_text {
            push_resolved(&mut regions, theirs_text);
        } else if theirs_text == base_text {
            push_resolved(&mut regions, ours_text);
        } else {
            regions.push(MergeRegion::Conflict {
                id: conflict_id,
                base: base_text,
                ours: ours_text,
                theirs: theirs_text,
                ours_start_line: ours_start,
                ours_end_line: ours_end,
                theirs_start_line: theirs_start,
                theirs_end_line: theirs_end,
            });
            conflict_id += 1;
        }
        base_position = cluster_end;
    }

    push_resolved(&mut regions, base_lines[base_position..].concat());
    if regions.is_empty() {
        resolved("")
    } else {
        regions
    }
}

fn validate_relative_path(path: &str) -> AppResult<PathBuf> {
    if path.is_empty() || path.contains('\0') {
        return Err(AppError::InvalidRequest(
            "Invalid empty or NUL-containing path".into(),
        ));
    }
    let mut relative = PathBuf::new();
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => {
                if part.to_string_lossy().eq_ignore_ascii_case(".git") {
                    return Err(AppError::InvalidRequest(
                        "Git metadata paths are not allowed".into(),
                    ));
                }
                relative.push(part);
            }
            Component::CurDir => {
                return Err(AppError::InvalidRequest(
                    "Path must be repository-relative".into(),
                ));
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::InvalidRequest(format!(
                    "Path escapes the repository: {path}"
                )));
            }
        }
    }
    if relative.as_os_str().is_empty() {
        return Err(AppError::InvalidRequest("Path cannot be empty".into()));
    }
    Ok(relative)
}

fn literal_pathspec(path: &str) -> String {
    format!(":(literal){path}")
}

async fn unmerged_stages(repo: &Path, path: &str) -> AppResult<[bool; 4]> {
    let output = GitRunner::run(
        repo,
        &["ls-files", "-u", "-z", "--", &literal_pathspec(path)],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let mut stages = [false; 4];
    for record in output.stdout.split(|byte| *byte == 0) {
        if record.is_empty() {
            continue;
        }
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(|| AppError::InvalidRequest("Malformed git ls-files output".into()))?;
        if String::from_utf8_lossy(&record[tab + 1..]) != path {
            continue;
        }
        let metadata = String::from_utf8_lossy(&record[..tab]);
        let stage = metadata
            .split_whitespace()
            .nth(2)
            .and_then(|stage| stage.parse::<usize>().ok())
            .ok_or_else(|| {
                AppError::InvalidRequest("Missing stage in git ls-files output".into())
            })?;
        if (1..=3).contains(&stage) {
            stages[stage] = true;
        }
    }
    if !stages[1..].iter().any(|present| *present) {
        return Err(AppError::InvalidRequest(format!(
            "Path is not an unmerged repository path: {path}"
        )));
    }
    Ok(stages)
}

fn decode_stage(bytes: Vec<u8>, path: &str) -> AppResult<String> {
    if bytes.len() > MAX_TEXT_FILE_BYTES || bytes[..bytes.len().min(8192)].contains(&0) {
        return Err(AppError::BinaryOrLargeFile(path.to_string()));
    }
    String::from_utf8(bytes).map_err(|_| AppError::InvalidUtf8(path.to_string()))
}

async fn read_stage(repo: &Path, path: &str, stage: usize, present: bool) -> AppResult<String> {
    if !present {
        return Ok(String::new());
    }
    let object = format!(":{stage}:{path}");
    let size_out = GitRunner::run(
        repo,
        &["cat-file", "-s", &object],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    let size = size_out
        .stdout_lossy()
        .trim()
        .parse::<u64>()
        .map_err(|_| AppError::InvalidRequest("Invalid stage blob size from Git".into()))?;
    if size > MAX_TEXT_FILE_BYTES as u64 {
        return Err(AppError::BinaryOrLargeFile(path.to_string()));
    }

    let output = GitRunner::run(
        repo,
        &["cat-file", "blob", &object],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    decode_stage(output.stdout, path)
}

pub async fn get_merge_conflict(repo: &Path, path: &str) -> AppResult<MergeConflictData> {
    validate_relative_path(path)?;
    let repo = GitRunner::resolve_repo_root(repo).await?;
    let stages = unmerged_stages(&repo, path).await?;
    let (base, ours, theirs) = tokio::try_join!(
        read_stage(&repo, path, 1, stages[1]),
        read_stage(&repo, path, 2, stages[2]),
        read_stage(&repo, path, 3, stages[3]),
    )?;
    let (base, ours, theirs, regions) = tokio::task::spawn_blocking(move || {
        let regions = build_three_way_regions(&base, &ours, &theirs);
        (base, ours, theirs, regions)
    })
    .await
    .map_err(|e| AppError::InvalidRequest(format!("Merge conflict computation failed: {e}")))?;
    Ok(MergeConflictData {
        path: path.to_string(),
        base,
        ours,
        theirs,
        regions,
    })
}

async fn atomic_write(repo: &Path, relative: &Path, content: &str) -> AppResult<PathBuf> {
    let canonical_repo = tokio::fs::canonicalize(repo).await?;
    let target = repo.join(relative);
    let parent = target
        .parent()
        .ok_or_else(|| AppError::InvalidRequest("Invalid merge target".into()))?;
    tokio::fs::create_dir_all(parent).await?;
    let canonical_parent = tokio::fs::canonicalize(parent).await?;
    if !canonical_parent.starts_with(&canonical_repo) {
        return Err(AppError::InvalidRequest(
            "Merge target escapes the repository through a symlink".into(),
        ));
    }

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(
        ".jetgit-merge-{}-{nonce}-{sequence}.tmp",
        std::process::id()
    ));
    tokio::fs::write(&temp, content.as_bytes()).await?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = tokio::fs::metadata(&target).await {
            tokio::fs::set_permissions(
                &temp,
                std::fs::Permissions::from_mode(metadata.permissions().mode()),
            )
            .await?;
        }
    }

    if let Err(error) = tokio::fs::rename(&temp, &target).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(AppError::Io(error));
    }
    Ok(target)
}

pub async fn apply_merge_resolution(
    repo: &Path,
    path: &str,
    resolved_content: &str,
) -> AppResult<()> {
    let relative = validate_relative_path(path)?;
    decode_stage(resolved_content.as_bytes().to_vec(), path)?;
    let repo = GitRunner::resolve_repo_root(repo).await?;
    // This also prevents an IPC caller from using the resolver as an arbitrary
    // file writer for paths that are not active conflict stages.
    unmerged_stages(&repo, path).await?;
    atomic_write(&repo, &relative, resolved_content).await?;
    GitRunner::run(
        &repo,
        &["add", "--", &literal_pathspec(path)],
        GitRunOptions::default(),
    )
    .await?;
    crate::git::log::invalidate_log_cache(&repo);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::partial_commit::{execute_commit, CommitRequest};
    use crate::git::status::get_status;
    use tempfile::TempDir;

    #[test]
    fn auto_merges_non_overlapping_changes_and_detects_overlapping_conflicts() {
        let regions = build_three_way_regions(
            "one\ntwo\nthree\n",
            "ONE\ntwo\nthree\n",
            "one\ntwo\nTHREE\n",
        );
        assert_eq!(
            regions,
            vec![MergeRegion::Resolved {
                text: "ONE\ntwo\nTHREE\n".into()
            }]
        );

        let conflict = build_three_way_regions("one\n", "ours\n", "theirs\n");
        assert!(
            matches!(&conflict[..], [MergeRegion::Conflict { id: 0, base, ours, theirs, .. }]
            if base == "one\n" && ours == "ours\n" && theirs == "theirs\n")
        );

        assert_eq!(
            build_three_way_regions("a\n", "same\n", "same\n"),
            resolved("same\n")
        );
        assert!(matches!(
            &build_three_way_regions("", "ours\n", "theirs\n")[..],
            [MergeRegion::Conflict { .. }]
        ));
    }

    async fn git(repo: &Path, args: &[&str]) {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?} failed: {error}"));
    }

    #[tokio::test]
    async fn real_git_merge_conflict_extracts_stages_and_applies_resolution() {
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
        git(repo, &["switch", "-c", "topic"]).await;
        tokio::fs::write(repo.join("a.txt"), "theirs\n")
            .await
            .unwrap();
        git(repo, &["commit", "--quiet", "-am", "theirs"]).await;
        git(repo, &["switch", "main"]).await;
        tokio::fs::write(repo.join("a.txt"), "ours\n")
            .await
            .unwrap();
        git(repo, &["commit", "--quiet", "-am", "ours"]).await;
        let output = GitRunner::run(
            repo,
            &["merge", "--no-edit", "topic"],
            GitRunOptions {
                allow_nonzero: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_ne!(output.exit_code, 0);

        let conflict = get_merge_conflict(repo, "a.txt").await.unwrap();
        assert_eq!(conflict.base, "base\n");
        assert_eq!(conflict.ours, "ours\n");
        assert_eq!(conflict.theirs, "theirs\n");
        apply_merge_resolution(repo, "a.txt", "resolved\n")
            .await
            .unwrap();
        assert!(get_status(repo).await.unwrap().conflicts.is_empty());
        execute_commit(
            repo,
            CommitRequest {
                message: "merge".into(),
                amend: false,
                selections: Vec::new(),
            },
        )
        .await
        .unwrap();
        let parents = GitRunner::run(
            repo,
            &["rev-list", "--parents", "-n", "1", "HEAD"],
            GitRunOptions::default(),
        )
        .await
        .unwrap();
        assert_eq!(parents.stdout_lossy().split_whitespace().count(), 3);
        assert_eq!(
            tokio::fs::read_to_string(repo.join("a.txt")).await.unwrap(),
            "resolved\n"
        );
    }
}
