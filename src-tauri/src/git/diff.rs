use std::collections::HashSet;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use similar::{ChangeTag, DiffTag, TextDiff};

use crate::error::{AppError, AppResult};
use crate::fs::file::{
    is_binary_bytes, is_image_extension, read_image_data_url, read_repo_file, ensure_existing_parent,
    resolve_safe_path, write_text_file, MAX_TEXT_FILE_BYTES,
};
use crate::git::runner::{GitRunOptions, GitRunner};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineTag {
    Equal,
    Delete,
    Insert,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub line_index: usize,
    pub tag: DiffLineTag,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub id: usize,
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileDiffKind {
    Text,
    Image,
    Binary,
    TooLarge,
    InvalidUtf8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub kind: FileDiffKind,
    pub base_content: Option<String>,
    pub modified_content: Option<String>,
    pub base_image_url: Option<String>,
    pub modified_image_url: Option<String>,
    pub base_size: u64,
    pub modified_size: u64,
    pub hunks: Vec<DiffHunk>,
    pub modified_mtime_ms: Option<u64>,
    pub is_read_only: bool,
}

/// Computes three-context-line hunks without renumbering the similar changes.
///
/// In particular, `line_index` is the exact enumeration index in
/// `TextDiff::from_lines(base, modified).iter_all_changes()`, including changes
/// which are outside every displayed hunk. Partial commits rely on this invariant.
pub fn compute_hunks(base: &str, modified: &str) -> Vec<DiffHunk> {
    let diff = TextDiff::from_lines(base, modified);
    compute_hunks_from_diff(&diff)
}

fn compute_hunks_from_diff(diff: &TextDiff<'_, '_, '_, str>) -> Vec<DiffHunk> {
    let ops = diff.ops();
    let mut op_global_starts = Vec::with_capacity(ops.len());
    let mut global_idx = 0usize;
    for op in ops {
        op_global_starts.push(global_idx);
        let (tag, old_range, new_range) = op.as_tag_tuple();
        global_idx += match tag {
            DiffTag::Equal | DiffTag::Delete => old_range.len(),
            DiffTag::Insert => new_range.len(),
            DiffTag::Replace => old_range.len() + new_range.len(),
        };
    }

    let old_slices = diff.old_slices();
    let new_slices = diff.new_slices();
    let mut op_idx = 0usize;

    diff.grouped_ops(3)
        .into_iter()
        .enumerate()
        .map(|(id, group)| {
            let mut lines = Vec::new();
            let mut old_start = None;
            let mut old_count = 0;
            let mut new_start = None;
            let mut new_count = 0;

            for op in &group {
                let (tag, old_range, new_range) = op.as_tag_tuple();
                old_start.get_or_insert(old_range.start + 1);
                new_start.get_or_insert(new_range.start + 1);
                old_count += old_range.len();
                new_count += new_range.len();

                if old_range.is_empty() && new_range.is_empty() {
                    continue;
                }

                while op_idx < ops.len() {
                    let (t, o, n) = ops[op_idx].as_tag_tuple();
                    if t == tag
                        && o.start <= old_range.start
                        && old_range.end <= o.end
                        && n.start <= new_range.start
                        && new_range.end <= n.end
                    {
                        break;
                    }
                    op_idx += 1;
                }

                let (_, op_old, op_new) = ops[op_idx].as_tag_tuple();
                let op_global_start = op_global_starts[op_idx];

                match tag {
                    DiffTag::Equal => {
                        for offset in 0..old_range.len() {
                            let old_idx = old_range.start + offset;
                            let new_idx = new_range.start + offset;
                            lines.push(DiffLine {
                                line_index: op_global_start + (old_idx - op_old.start),
                                tag: DiffLineTag::Equal,
                                old_line: Some(old_idx + 1),
                                new_line: Some(new_idx + 1),
                                text: old_slices[old_idx].to_string(),
                            });
                        }
                    }
                    DiffTag::Delete => {
                        for old_idx in old_range {
                            lines.push(DiffLine {
                                line_index: op_global_start + (old_idx - op_old.start),
                                tag: DiffLineTag::Delete,
                                old_line: Some(old_idx + 1),
                                new_line: None,
                                text: old_slices[old_idx].to_string(),
                            });
                        }
                    }
                    DiffTag::Insert => {
                        for new_idx in new_range {
                            lines.push(DiffLine {
                                line_index: op_global_start + (new_idx - op_new.start),
                                tag: DiffLineTag::Insert,
                                old_line: None,
                                new_line: Some(new_idx + 1),
                                text: new_slices[new_idx].to_string(),
                            });
                        }
                    }
                    DiffTag::Replace => {
                        // similar emits all deletions before all insertions for Replace.
                        for old_idx in old_range.clone() {
                            lines.push(DiffLine {
                                line_index: op_global_start + (old_idx - op_old.start),
                                tag: DiffLineTag::Delete,
                                old_line: Some(old_idx + 1),
                                new_line: None,
                                text: old_slices[old_idx].to_string(),
                            });
                        }
                        let insert_base = op_global_start + op_old.len();
                        for new_idx in new_range {
                            lines.push(DiffLine {
                                line_index: insert_base + (new_idx - op_new.start),
                                tag: DiffLineTag::Insert,
                                old_line: None,
                                new_line: Some(new_idx + 1),
                                text: new_slices[new_idx].to_string(),
                            });
                        }
                    }
                }
            }

            DiffHunk {
                id,
                old_start: old_start.unwrap_or(1),
                old_count,
                new_start: new_start.unwrap_or(1),
                new_count,
                lines,
            }
        })
        .collect()
}

fn read_only_options(allow_nonzero: bool) -> GitRunOptions {
    GitRunOptions {
        read_only: true,
        allow_nonzero,
        ..Default::default()
    }
}

async fn head_exists(repo: &Path) -> AppResult<bool> {
    let output = GitRunner::run(
        repo,
        &["rev-parse", "--verify", "HEAD"],
        read_only_options(true),
    )
    .await?;
    Ok(output.exit_code == 0)
}

async fn read_blob(repo: &Path, revision: &str, path: &str) -> AppResult<Option<Vec<u8>>> {
    let object = format!("{revision}:{path}");
    let output = GitRunner::run(
        repo,
        &["cat-file", "blob", &object],
        read_only_options(true),
    )
    .await?;
    if output.exit_code == 0 {
        Ok(Some(output.stdout))
    } else {
        Ok(None)
    }
}

async fn blob_size(repo: &Path, revision: &str, path: &str) -> AppResult<Option<u64>> {
    let object = format!("{revision}:{path}");
    let output = GitRunner::run(
        repo,
        &["cat-file", "-s", &object],
        read_only_options(true),
    )
    .await?;
    if output.exit_code != 0 {
        return Ok(None);
    }
    let size = output
        .stdout_lossy()
        .trim()
        .parse::<u64>()
        .map_err(|_| AppError::InvalidRequest("Invalid blob size from Git".into()))?;
    Ok(Some(size))
}

async fn first_parent(repo: &Path, commit_hash: &str) -> AppResult<Option<String>> {
    let output = GitRunner::run(
        repo,
        &["rev-list", "--parents", "-n", "1", commit_hash],
        read_only_options(false),
    )
    .await?;
    let line = output.stdout_lossy();
    Ok(line.split_whitespace().nth(1).map(str::to_owned))
}

#[allow(clippy::too_many_arguments)]
fn make_file_diff(
    path: &str,
    old_path: Option<&str>,
    base: Vec<u8>,
    modified: Vec<u8>,
    modified_mtime_ms: Option<u64>,
    is_read_only: bool,
) -> FileDiff {
    let base_size = base.len() as u64;
    let modified_size = modified.len() as u64;
    let too_large = base.len() > MAX_TEXT_FILE_BYTES || modified.len() > MAX_TEXT_FILE_BYTES;
    let is_image =
        is_image_extension(path) || old_path.is_some_and(is_image_extension);

    let mut result = FileDiff {
        path: path.to_string(),
        old_path: old_path.map(str::to_owned),
        kind: FileDiffKind::Text,
        base_content: None,
        modified_content: None,
        base_image_url: None,
        modified_image_url: None,
        base_size,
        modified_size,
        hunks: Vec::new(),
        modified_mtime_ms,
        is_read_only,
    };

    if too_large {
        result.kind = FileDiffKind::TooLarge;
        return result;
    }

    if is_image {
        result.kind = FileDiffKind::Image;
        result.base_image_url = read_image_data_url(&base, old_path.unwrap_or(path));
        result.modified_image_url = read_image_data_url(&modified, path);
        return result;
    }

    if is_binary_bytes(&base) || is_binary_bytes(&modified) {
        result.kind = FileDiffKind::Binary;
        return result;
    }

    match (String::from_utf8(base), String::from_utf8(modified)) {
        (Ok(base_text), Ok(modified_text)) => {
            result.hunks = compute_hunks(&base_text, &modified_text);
            result.base_content = Some(base_text);
            result.modified_content = Some(modified_text);
        }
        _ => result.kind = FileDiffKind::InvalidUtf8,
    }
    result
}

async fn build_file_diff(
    path: &str,
    old_path: Option<&str>,
    base: Vec<u8>,
    modified: Vec<u8>,
    modified_mtime_ms: Option<u64>,
    is_read_only: bool,
) -> AppResult<FileDiff> {
    if base.len() > MAX_TEXT_FILE_BYTES || modified.len() > MAX_TEXT_FILE_BYTES {
        return Ok(too_large_diff(
            path,
            old_path,
            base.len() as u64,
            modified.len() as u64,
            modified_mtime_ms,
            is_read_only,
        ));
    }
    let path_owned = path.to_string();
    let old_path_owned = old_path.map(str::to_owned);
    tokio::task::spawn_blocking(move || {
        make_file_diff(
            &path_owned,
            old_path_owned.as_deref(),
            base,
            modified,
            modified_mtime_ms,
            is_read_only,
        )
    })
    .await
    .map_err(|e| AppError::InvalidRequest(format!("Diff computation task failed: {e}")))
}

fn too_large_diff(
    path: &str,
    old_path: Option<&str>,
    base_size: u64,
    modified_size: u64,
    modified_mtime_ms: Option<u64>,
    is_read_only: bool,
) -> FileDiff {
    FileDiff {
        path: path.to_string(),
        old_path: old_path.map(str::to_owned),
        kind: FileDiffKind::TooLarge,
        base_content: None,
        modified_content: None,
        base_image_url: None,
        modified_image_url: None,
        base_size,
        modified_size,
        hunks: Vec::new(),
        modified_mtime_ms,
        is_read_only,
    }
}

async fn read_working_diff_inputs(
    repo: &Path,
    path: &str,
    old_path: Option<&str>,
) -> AppResult<(u64, u64, Option<u64>, Option<(Vec<u8>, Vec<u8>)>)> {
    let safe_path = resolve_safe_path(repo, path)?;
    let base_path = old_path.unwrap_or(path);
    let (has_head, metadata) = tokio::try_join!(head_exists(repo), async {
        match tokio::fs::symlink_metadata(&safe_path).await {
            Ok(metadata) => Ok(Some(metadata)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(AppError::Io(error)),
        }
    })?;
    let base_size = if has_head {
        blob_size(repo, "HEAD", base_path).await?.unwrap_or(0)
    } else {
        0
    };
    let modified_size = metadata.as_ref().map(|value| value.len()).unwrap_or(0);
    let modified_mtime_ms = metadata
        .as_ref()
        .and_then(|value| value.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64);
    if base_size > MAX_TEXT_FILE_BYTES as u64 || modified_size > MAX_TEXT_FILE_BYTES as u64 {
        return Ok((base_size, modified_size, modified_mtime_ms, None));
    }

    let (base, modified) = tokio::try_join!(
        async {
            if has_head {
                Ok(read_blob(repo, "HEAD", base_path).await?.unwrap_or_default())
            } else {
                Ok(Vec::new())
            }
        },
        read_repo_file(repo, path),
    )?;
    Ok((
        base_size,
        modified_size,
        modified_mtime_ms,
        Some((base, modified.map(|file| file.bytes).unwrap_or_default())),
    ))
}

pub async fn get_working_diff(
    repo: &Path,
    path: &str,
    old_path: Option<&str>,
) -> AppResult<FileDiff> {
    let (base_size, modified_size, modified_mtime_ms, contents) =
        read_working_diff_inputs(repo, path, old_path).await?;
    let Some((base, modified)) = contents else {
        return Ok(too_large_diff(
            path,
            old_path,
            base_size,
            modified_size,
            modified_mtime_ms,
            false,
        ));
    };
    build_file_diff(path, old_path, base, modified, modified_mtime_ms, false).await
}

pub async fn get_commit_diff(
    repo: &Path,
    commit_hash: &str,
    path: &str,
    old_path: Option<&str>,
) -> AppResult<FileDiff> {
    // Validate the revision first: an absent blob in a deleted file is normal,
    // but an absent/invalid commit must not silently become an empty diff.
    let object = format!("{commit_hash}^{{commit}}");
    let verify_args = ["rev-parse", "--verify", &object];
    let (_, parent) = tokio::try_join!(
        GitRunner::run(repo, &verify_args, read_only_options(false)),
        first_parent(repo, commit_hash),
    )?;

    let base_path = old_path.unwrap_or(path);
    let (base_size, modified_size) = tokio::try_join!(
        async {
            match parent.as_deref() {
                Some(parent) => Ok::<u64, AppError>(blob_size(repo, parent, base_path).await?.unwrap_or(0)),
                None => Ok(0),
            }
        },
        async { Ok::<u64, AppError>(blob_size(repo, commit_hash, path).await?.unwrap_or(0)) },
    )?;
    if base_size > MAX_TEXT_FILE_BYTES as u64 || modified_size > MAX_TEXT_FILE_BYTES as u64 {
        return Ok(too_large_diff(
            path,
            old_path,
            base_size,
            modified_size,
            None,
            true,
        ));
    }

    let (base, modified) = tokio::try_join!(
        async {
            match parent.as_deref() {
                Some(parent) => Ok::<Vec<u8>, AppError>(read_blob(repo, parent, base_path).await?.unwrap_or_default()),
                None => Ok(Vec::new()),
            }
        },
        async { Ok::<Vec<u8>, AppError>(read_blob(repo, commit_hash, path).await?.unwrap_or_default()) },
    )?;

    build_file_diff(path, old_path, base, modified, None, true).await
}

pub async fn get_stash_diff(
    repo: &Path,
    reference: &str,
    path: &str,
    old_path: Option<&str>,
) -> AppResult<FileDiff> {
    crate::git::stash::validate_stash_ref(reference)?;
    let object = format!("{reference}^{{commit}}");
    GitRunner::run(
        repo,
        &["rev-parse", "--verify", &object],
        read_only_options(false),
    )
    .await?;

    let base_ref = format!("{reference}^1");
    let base_path = old_path.unwrap_or(path);
    let (base_size, tracked_size) = tokio::try_join!(
        blob_size(repo, &base_ref, base_path),
        blob_size(repo, reference, path),
    )?;

    // Files saved via `--include-untracked` live in the stash's 3rd parent (`^3`).
    let (resolved_base_ref, resolved_mod_ref, mod_size) =
        if base_size.is_none() && tracked_size.is_none() {
            let untracked_ref = format!("{reference}^3");
            let untracked_size = blob_size(repo, &untracked_ref, path).await?.unwrap_or(0);
            (None, untracked_ref, untracked_size)
        } else {
            (Some(base_ref), reference.to_string(), tracked_size.unwrap_or(0))
        };

    let base_bytes_len = base_size.unwrap_or(0);
    if base_bytes_len > MAX_TEXT_FILE_BYTES as u64 || mod_size > MAX_TEXT_FILE_BYTES as u64 {
        return Ok(too_large_diff(
            path,
            old_path,
            base_bytes_len,
            mod_size,
            None,
            true,
        ));
    }

    let (base, modified) = tokio::try_join!(
        async {
            match resolved_base_ref.as_deref() {
                Some(parent) => Ok::<Vec<u8>, AppError>(read_blob(repo, parent, base_path).await?.unwrap_or_default()),
                None => Ok(Vec::new()),
            }
        },
        async {
            Ok::<Vec<u8>, AppError>(
                read_blob(repo, &resolved_mod_ref, path)
                    .await?
                    .unwrap_or_default(),
            )
        },
    )?;

    build_file_diff(path, old_path, base, modified, None, true).await
}

pub async fn get_range_diff(
    repo: &Path,
    base_ref: &str,
    target_ref: &str,
    path: &str,
    old_path: Option<&str>,
) -> AppResult<FileDiff> {
    let base_ref = base_ref.trim();
    let target_ref = target_ref.trim();
    for (reference, label) in [(base_ref, "base"), (target_ref, "target")] {
        if reference.is_empty()
            || reference.starts_with('-')
            || reference.chars().any(|c| c == '\0' || c == '\n' || c == '\r')
        {
            return Err(AppError::InvalidRequest(format!("Invalid {label} revision")));
        }
    }
    let base_commit_obj = format!("{base_ref}^{{commit}}");
    let target_commit_obj = format!("{target_ref}^{{commit}}");
    let base_verify_args = ["rev-parse", "--verify", &base_commit_obj];
    let target_verify_args = ["rev-parse", "--verify", &target_commit_obj];
    tokio::try_join!(
        GitRunner::run(repo, &base_verify_args, read_only_options(false)),
        GitRunner::run(repo, &target_verify_args, read_only_options(false)),
    )?;

    let base_path = old_path.unwrap_or(path);
    let (base_size, mod_size) = tokio::try_join!(
        async { Ok::<u64, AppError>(blob_size(repo, base_ref, base_path).await?.unwrap_or(0)) },
        async { Ok::<u64, AppError>(blob_size(repo, target_ref, path).await?.unwrap_or(0)) },
    )?;
    if base_size > MAX_TEXT_FILE_BYTES as u64 || mod_size > MAX_TEXT_FILE_BYTES as u64 {
        return Ok(too_large_diff(
            path, old_path, base_size, mod_size, None, true,
        ));
    }

    let (base, modified) = tokio::try_join!(
        async { Ok::<Vec<u8>, AppError>(read_blob(repo, base_ref, base_path).await?.unwrap_or_default()) },
        async { Ok::<Vec<u8>, AppError>(read_blob(repo, target_ref, path).await?.unwrap_or_default()) },
    )?;

    build_file_diff(path, old_path, base, modified, None, true).await
}

pub async fn rollback_file(repo: &Path, path: &str, is_untracked: bool) -> AppResult<()> {
    let safe_path = resolve_safe_path(repo, path)?;
    if is_untracked {
        ensure_existing_parent(repo, &safe_path).await?;
        match tokio::fs::remove_file(&safe_path).await {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    } else {
        let literal = format!(":(literal){path}");
        let in_head = head_exists(repo).await? && blob_size(repo, "HEAD", path).await?.is_some();
        if in_head {
            GitRunner::run(
                repo,
                &["checkout", "HEAD", "--", &literal],
                GitRunOptions::default(),
            )
            .await?;
        } else {
            GitRunner::run(
                repo,
                &["update-index", "--force-remove", "--", path],
                GitRunOptions::default(),
            )
            .await?;
            ensure_existing_parent(repo, &safe_path).await?;
            match tokio::fs::remove_file(&safe_path).await {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }
}

pub async fn rollback_hunk(repo: &Path, path: &str, hunk_id: usize) -> AppResult<String> {
    let (_, _, _, contents) = read_working_diff_inputs(repo, path, None).await?;
    let Some((base_bytes, working_bytes)) = contents else {
        return Err(AppError::BinaryOrLargeFile(path.to_string()));
    };
    if base_bytes.len() > MAX_TEXT_FILE_BYTES || working_bytes.len() > MAX_TEXT_FILE_BYTES {
        return Err(AppError::BinaryOrLargeFile(path.to_string()));
    }
    if is_image_extension(path) {
        return Err(AppError::InvalidRequest(format!(
            "Cannot rollback a text hunk in image: {path}"
        )));
    }
    if is_binary_bytes(&base_bytes) || is_binary_bytes(&working_bytes) {
        return Err(AppError::BinaryOrLargeFile(path.to_string()));
    }
    let base = String::from_utf8(base_bytes)
        .map_err(|_| AppError::InvalidUtf8(path.to_string()))?;
    let working = String::from_utf8(working_bytes)
        .map_err(|_| AppError::InvalidUtf8(path.to_string()))?;

    let updated = tokio::task::spawn_blocking(move || -> AppResult<String> {
        let text_diff = TextDiff::from_lines(&base, &working);
        let hunks = compute_hunks_from_diff(&text_diff);
        let hunk = hunks
            .iter()
            .find(|hunk| hunk.id == hunk_id)
            .ok_or_else(|| AppError::InvalidRequest(format!("Unknown diff hunk: {hunk_id}")))?;
        let rollback_indices: HashSet<usize> =
            hunk.lines.iter().map(|line| line.line_index).collect();

        let mut updated = String::with_capacity(working.len());
        for (index, change) in text_diff.iter_all_changes().enumerate() {
            let selected = rollback_indices.contains(&index);
            match change.tag() {
                ChangeTag::Equal => updated.push_str(change.value()),
                ChangeTag::Delete if selected => updated.push_str(change.value()),
                ChangeTag::Delete => {}
                ChangeTag::Insert if selected => {}
                ChangeTag::Insert => updated.push_str(change.value()),
            }
        }
        Ok(updated)
    })
    .await
    .map_err(|e| AppError::InvalidRequest(format!("Hunk rollback task failed: {e}")))??;

    write_text_file(repo, path, &updated).await?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use tempfile::TempDir;

    use super::*;

    async fn git(repo: &Path, args: &[&str]) -> Vec<u8> {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?} failed: {error}"))
            .stdout
    }

    async fn init_repo() -> TempDir {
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

    async fn commit_all(repo: &Path, message: &str) {
        git(repo, &["add", "-A"]).await;
        git(repo, &["commit", "--quiet", "-m", message]).await;
    }

    #[test]
    fn computes_hunks_with_stable_line_indices() {
        let base = "zero\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n";
        let modified = "zero\nONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\neleven\n";
        let hunks = compute_hunks(base, modified);
        assert_eq!(hunks.len(), 2);

        let all_changes: Vec<(usize, ChangeTag, String)> = TextDiff::from_lines(base, modified)
            .iter_all_changes()
            .enumerate()
            .map(|(index, change)| (index, change.tag(), change.value().to_string()))
            .collect();
        for hunk in &hunks {
            for line in &hunk.lines {
                let (index, tag, text) = &all_changes[line.line_index];
                assert_eq!(*index, line.line_index);
                assert_eq!(line.text, *text);
                assert_eq!(
                    line.tag,
                    match tag {
                        ChangeTag::Equal => DiffLineTag::Equal,
                        ChangeTag::Delete => DiffLineTag::Delete,
                        ChangeTag::Insert => DiffLineTag::Insert,
                    }
                );
            }
        }
        let changed: Vec<usize> = hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .filter(|line| line.tag != DiffLineTag::Equal)
            .map(|line| line.line_index)
            .collect();
        let expected: Vec<usize> = all_changes
            .iter()
            .filter(|(_, tag, _)| *tag != ChangeTag::Equal)
            .map(|(index, _, _)| *index)
            .collect();
        assert_eq!(changed, expected);

        let crlf = compute_hunks("a\r\nb", "a\r\nc");
        assert_eq!(crlf[0].lines[0].text, "a\r\n");
        assert!(crlf[0].lines.iter().any(|line| line.text == "b"));
        assert!(crlf[0].lines.iter().any(|line| line.text == "c"));
    }

    #[tokio::test]
    async fn working_diff_handles_modified_untracked_deleted_and_unborn_head() {
        let temp = init_repo().await;
        tokio::fs::write(temp.path().join("new file.txt"), "new\n")
            .await
            .unwrap();
        let unborn = get_working_diff(temp.path(), "new file.txt", None)
            .await
            .unwrap();
        assert_eq!(unborn.base_content.as_deref(), Some(""));
        assert_eq!(unborn.modified_content.as_deref(), Some("new\n"));
        assert_eq!(unborn.hunks.len(), 1);

        commit_all(temp.path(), "initial").await;
        tokio::fs::write(temp.path().join("new file.txt"), "new\nchanged\n")
            .await
            .unwrap();
        let modified = get_working_diff(temp.path(), "new file.txt", None)
            .await
            .unwrap();
        assert_eq!(modified.base_content.as_deref(), Some("new\n"));
        assert_eq!(modified.modified_content.as_deref(), Some("new\nchanged\n"));
        assert!(modified.modified_mtime_ms.is_some());
        assert!(!modified.is_read_only);

        tokio::fs::remove_file(temp.path().join("new file.txt"))
            .await
            .unwrap();
        let deleted = get_working_diff(temp.path(), "new file.txt", None)
            .await
            .unwrap();
        assert_eq!(deleted.base_content.as_deref(), Some("new\n"));
        assert_eq!(deleted.modified_content.as_deref(), Some(""));
        assert!(deleted.modified_mtime_ms.is_none());

        tokio::fs::write(temp.path().join("new file.txt"), "new\n")
            .await
            .unwrap();
        git(temp.path(), &["mv", "new file.txt", "renamed.txt"]).await;
        tokio::fs::write(temp.path().join("renamed.txt"), "renamed\n")
            .await
            .unwrap();
        let renamed = get_working_diff(temp.path(), "renamed.txt", Some("new file.txt"))
            .await
            .unwrap();
        assert_eq!(renamed.old_path.as_deref(), Some("new file.txt"));
        assert_eq!(renamed.base_content.as_deref(), Some("new\n"));
        assert_eq!(renamed.modified_content.as_deref(), Some("renamed\n"));
    }

    #[tokio::test]
    async fn commit_diff_handles_normal_and_root_commit() {
        let temp = init_repo().await;
        tokio::fs::write(temp.path().join("a.txt"), "one\n")
            .await
            .unwrap();
        commit_all(temp.path(), "root").await;
        let root_hash = String::from_utf8(git(temp.path(), &["rev-parse", "HEAD"]).await)
            .unwrap()
            .trim()
            .to_string();
        let root = get_commit_diff(temp.path(), &root_hash, "a.txt", None)
            .await
            .unwrap();
        assert_eq!(root.base_content.as_deref(), Some(""));
        assert_eq!(root.modified_content.as_deref(), Some("one\n"));
        assert!(root.is_read_only);

        tokio::fs::write(temp.path().join("a.txt"), "one\ntwo\n")
            .await
            .unwrap();
        commit_all(temp.path(), "second").await;
        let second = get_commit_diff(temp.path(), "HEAD", "a.txt", None)
            .await
            .unwrap();
        assert_eq!(second.base_content.as_deref(), Some("one\n"));
        assert_eq!(second.modified_content.as_deref(), Some("one\ntwo\n"));

        git(temp.path(), &["rm", "--quiet", "a.txt"]).await;
        git(temp.path(), &["commit", "--quiet", "-m", "delete"]).await;
        let deleted = get_commit_diff(temp.path(), "HEAD", "a.txt", None)
            .await
            .unwrap();
        assert_eq!(deleted.base_content.as_deref(), Some("one\ntwo\n"));
        assert_eq!(deleted.modified_content.as_deref(), Some(""));
    }

    #[tokio::test]
    async fn rollback_hunk_reverts_only_selected_hunk_preserving_others() {
        let temp = init_repo().await;
        let base = "zero\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n";
        let working = "ZERO\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\n";
        tokio::fs::write(temp.path().join("a.txt"), base)
            .await
            .unwrap();
        commit_all(temp.path(), "base").await;
        tokio::fs::write(temp.path().join("a.txt"), working)
            .await
            .unwrap();
        let before = get_working_diff(temp.path(), "a.txt", None).await.unwrap();
        assert_eq!(before.hunks.len(), 2);

        let updated = rollback_hunk(temp.path(), "a.txt", 0).await.unwrap();
        assert_eq!(updated, base.replace("eleven\n", "ELEVEN\n"));
        assert_eq!(
            tokio::fs::read_to_string(temp.path().join("a.txt"))
                .await
                .unwrap(),
            updated
        );
        let remaining = get_working_diff(temp.path(), "a.txt", None).await.unwrap();
        assert_eq!(remaining.hunks.len(), 1);
    }

    #[tokio::test]
    async fn rollback_file_restores_tracked_and_deletes_untracked() {
        let temp = init_repo().await;
        tokio::fs::write(temp.path().join("a.txt"), "base\n")
            .await
            .unwrap();
        commit_all(temp.path(), "base").await;
        tokio::fs::write(temp.path().join("a.txt"), "dirty\n")
            .await
            .unwrap();
        tokio::fs::write(temp.path().join("scratch.txt"), "scratch\n")
            .await
            .unwrap();

        rollback_file(temp.path(), "a.txt", false).await.unwrap();
        rollback_file(temp.path(), "scratch.txt", true)
            .await
            .unwrap();
        assert_eq!(
            tokio::fs::read_to_string(temp.path().join("a.txt"))
                .await
                .unwrap(),
            "base\n"
        );
        assert!(!temp.path().join("scratch.txt").exists());

        tokio::fs::write(temp.path().join("staged_new.txt"), "staged\n")
            .await
            .unwrap();
        git(temp.path(), &["add", "staged_new.txt"]).await;
        rollback_file(temp.path(), "staged_new.txt", false)
            .await
            .unwrap();
        assert!(!temp.path().join("staged_new.txt").exists());
    }

    #[tokio::test]
    async fn classifies_binary_image_and_large_files_safely() {
        let temp = init_repo().await;
        tokio::fs::write(temp.path().join("data.bin"), b"abc\0def")
            .await
            .unwrap();
        let binary = get_working_diff(temp.path(), "data.bin", None)
            .await
            .unwrap();
        assert_eq!(binary.kind, FileDiffKind::Binary);
        assert_eq!(binary.base_size, 0);
        assert_eq!(binary.modified_size, 7);

        tokio::fs::write(temp.path().join("pixel.png"), b"\x89PNG\r\n\x1a\n\0")
            .await
            .unwrap();
        let image = get_working_diff(temp.path(), "pixel.png", None)
            .await
            .unwrap();
        assert_eq!(image.kind, FileDiffKind::Image);
        assert!(image
            .modified_image_url
            .as_deref()
            .unwrap_or_default()
            .starts_with("data:image/png;base64,"));

        tokio::fs::write(
            temp.path().join("huge.txt"),
            vec![b'x'; MAX_TEXT_FILE_BYTES + 1],
        )
        .await
        .unwrap();
        let large = get_working_diff(temp.path(), "huge.txt", None)
            .await
            .unwrap();
        assert_eq!(large.kind, FileDiffKind::TooLarge);
        assert!(large.modified_content.is_none());

        tokio::fs::write(temp.path().join("latin1.txt"), [0xff, 0xfe, 0x80])
            .await
            .unwrap();
        let invalid = get_working_diff(temp.path(), "latin1.txt", None)
            .await
            .unwrap();
        assert_eq!(invalid.kind, FileDiffKind::InvalidUtf8);
        assert!(invalid.modified_content.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn working_diff_reads_symlink_target_text_without_following_it() {
        use std::os::unix::fs::symlink;

        let temp = init_repo().await;
        let outside = temp.path().join("outside.txt");
        tokio::fs::write(&outside, "must not be read").await.unwrap();
        symlink(&outside, temp.path().join("link")).unwrap();

        let diff = get_working_diff(temp.path(), "link", None).await.unwrap();
        assert_eq!(diff.modified_content.as_deref(), outside.to_str());
        assert_ne!(diff.modified_content.as_deref(), Some("must not be read"));
    }

    #[tokio::test]
    async fn stash_diff_reads_tracked_and_untracked_files() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        for args in [
            vec!["init", "--quiet", "-b", "main"],
            vec!["config", "user.name", "Test"],
            vec!["config", "user.email", "test@example.com"],
        ] {
            GitRunner::run(repo, &args, GitRunOptions::default()).await.unwrap();
        }
        std::fs::write(repo.join("a.txt"), "v1\n").unwrap();
        GitRunner::run(repo, &["add", "a.txt"], GitRunOptions::default()).await.unwrap();
        GitRunner::run(repo, &["commit", "-m", "init"], GitRunOptions::default()).await.unwrap();

        std::fs::write(repo.join("a.txt"), "v2\n").unwrap();
        std::fs::write(repo.join("u.txt"), "hello\n").unwrap();
        crate::git::stash::create_stash(repo, Some("save"), true).await.unwrap();

        let tracked = get_stash_diff(repo, "stash@{0}", "a.txt", None).await.unwrap();
        assert_eq!(tracked.base_content.as_deref(), Some("v1\n"));
        assert_eq!(tracked.modified_content.as_deref(), Some("v2\n"));
        assert!(tracked.is_read_only);

        let untracked = get_stash_diff(repo, "stash@{0}", "u.txt", None).await.unwrap();
        assert_eq!(untracked.base_content.as_deref(), Some(""));
        assert_eq!(untracked.modified_content.as_deref(), Some("hello\n"));
    }

    #[tokio::test]
    async fn range_diff_compares_two_commits() {
        let temp = init_repo().await;
        let repo = temp.path();
        tokio::fs::write(repo.join("f.txt"), "base\n").await.unwrap();
        GitRunner::run(repo, &["add", "f.txt"], GitRunOptions::default()).await.unwrap();
        GitRunner::run(repo, &["commit", "-m", "first"], GitRunOptions::default()).await.unwrap();

        tokio::fs::write(repo.join("f.txt"), "line1\n").await.unwrap();
        GitRunner::run(repo, &["add", "f.txt"], GitRunOptions::default()).await.unwrap();
        GitRunner::run(repo, &["commit", "-m", "second"], GitRunOptions::default()).await.unwrap();
        let target = GitRunner::run(repo, &["rev-parse", "HEAD"], GitRunOptions::default())
            .await
            .unwrap()
            .stdout_lossy()
            .trim()
            .to_string();

        let diff = get_range_diff(repo, "HEAD~1", &target, "f.txt", None)
            .await
            .unwrap();
        assert_eq!(diff.base_content.as_deref(), Some("base\n"));
        assert_eq!(diff.modified_content.as_deref(), Some("line1\n"));
        assert!(diff.is_read_only);
    }

    fn reference_compute_hunks(base: &str, modified: &str) -> Vec<DiffHunk> {
        let diff = TextDiff::from_lines(base, modified);
        let changes: Vec<DiffLine> = diff
            .iter_all_changes()
            .enumerate()
            .map(|(line_index, change)| DiffLine {
                line_index,
                tag: match change.tag() {
                    ChangeTag::Equal => DiffLineTag::Equal,
                    ChangeTag::Delete => DiffLineTag::Delete,
                    ChangeTag::Insert => DiffLineTag::Insert,
                },
                old_line: change.old_index().map(|index| index + 1),
                new_line: change.new_index().map(|index| index + 1),
                text: change.value().to_string(),
            })
            .collect();

        let mut equal_by_old = vec![None; base.lines().count() + 1];
        let mut delete_by_old = vec![None; base.lines().count() + 1];
        let mut insert_by_new = vec![None; modified.lines().count() + 1];
        for change in &changes {
            match change.tag {
                DiffLineTag::Equal => {
                    if let Some(old) = change.old_line {
                        equal_by_old[old - 1] = Some(change.line_index);
                    }
                }
                DiffLineTag::Delete => {
                    if let Some(old) = change.old_line {
                        delete_by_old[old - 1] = Some(change.line_index);
                    }
                }
                DiffLineTag::Insert => {
                    if let Some(new) = change.new_line {
                        insert_by_new[new - 1] = Some(change.line_index);
                    }
                }
            }
        }

        diff.grouped_ops(3)
            .into_iter()
            .enumerate()
            .map(|(id, group)| {
                let mut lines = Vec::new();
                let mut old_start = None;
                let mut old_count = 0;
                let mut new_start = None;
                let mut new_count = 0;

                for op in &group {
                    let (tag, old_range, new_range) = op.as_tag_tuple();
                    old_start.get_or_insert(old_range.start + 1);
                    new_start.get_or_insert(new_range.start + 1);
                    old_count += old_range.len();
                    new_count += new_range.len();

                    let push_slice = |indices: &[Option<usize>],
                                      range: std::ops::Range<usize>,
                                      out: &mut Vec<DiffLine>| {
                        for line in range {
                            if let Some(Some(index)) = indices.get(line) {
                                out.push(changes[*index].clone());
                            }
                        }
                    };

                    match tag {
                        DiffTag::Equal => push_slice(&equal_by_old, old_range, &mut lines),
                        DiffTag::Delete => push_slice(&delete_by_old, old_range, &mut lines),
                        DiffTag::Insert => push_slice(&insert_by_new, new_range, &mut lines),
                        DiffTag::Replace => {
                            push_slice(&delete_by_old, old_range.clone(), &mut lines);
                            push_slice(&insert_by_new, new_range, &mut lines);
                        }
                    }
                }

                DiffHunk {
                    id,
                    old_start: old_start.unwrap_or(1),
                    old_count,
                    new_start: new_start.unwrap_or(1),
                    new_count,
                    lines,
                }
            })
            .collect()
    }

    #[test]
    fn compute_hunks_matches_reference_across_multi_hunk_replace_and_context() {
        let middle: String = (0..200).map(|i| format!("eq_{i}\n")).collect();
        let multi_base = format!(
            "head0\nhead1\nold_a\nold_b\n{middle}mid_old\na1\na2\na3\na4\na5\na6\nsep_old\nb1\nb2\nb3\nb4\nb5\nb6\nb7\ntail_old\nend"
        );
        let multi_mod = format!(
            "head0\nhead1\nnew_a1\nnew_a2\nnew_a3\n{middle}a1\na2\na3\na4\na5\na6\nsep_new\nb1\nb2\nb3\nb4\nb5\nb6\nb7\ntail_new_1\ntail_new_2\nend\nextra"
        );

        let cases = [
            ("", ""),
            ("", "added1\nadded2\n"),
            ("del1\ndel2\n", ""),
            ("same\nlines\n", "same\nlines\n"),
            ("a\r\nb\r\nc", "a\r\nB\r\nC\r\nc"),
            (&multi_base, &multi_mod),
        ];

        for (base, modified) in cases {
            assert_eq!(
                compute_hunks(base, modified),
                reference_compute_hunks(base, modified)
            );
        }
    }
}
