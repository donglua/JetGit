use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;

use crate::error::{AppError, AppResult};

pub const MAX_TEXT_FILE_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_IMAGE_FILE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LineEnding {
    Lf,
    Crlf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFileContent {
    pub rel_path: String,
    pub content: String,
    pub mtime_ms: u64,
    pub line_ending: LineEnding,
    pub size_bytes: u64,
}

pub fn resolve_safe_path(repo: &Path, rel_path: &str) -> AppResult<PathBuf> {
    if rel_path.is_empty() || rel_path.contains('\0') {
        return Err(AppError::InvalidRequest("Path cannot be empty".into()));
    }
    let mut relative = PathBuf::new();
    for component in Path::new(rel_path).components() {
        match component {
            Component::Normal(part) => {
                if part.to_string_lossy().eq_ignore_ascii_case(".git") {
                    return Err(AppError::InvalidRequest(
                        "Git metadata paths are not allowed".into(),
                    ));
                }
                relative.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::InvalidRequest(format!(
                    "Path escapes repository: {rel_path}"
                )))
            }
        }
    }
    Ok(repo.join(relative))
}

pub fn is_binary_bytes(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(8192)].contains(&0)
}

pub fn is_image_extension(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| {
            matches!(
                value.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg"
            )
        })
        .unwrap_or(false)
}

pub fn read_image_data_url(bytes: &[u8], path: &str) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let extension = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

pub async fn read_repo_image(repo: &Path, rel_path: &str) -> AppResult<Option<String>> {
    if !is_image_extension(rel_path) {
        return Err(AppError::InvalidRequest(format!(
            "Unsupported image extension: {rel_path}"
        )));
    }
    let path = match resolve_existing_path(repo, rel_path).await {
        Ok(path) => path,
        Err(AppError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    let metadata = tokio::fs::metadata(&path).await?;
    if !metadata.is_file() {
        return Ok(None);
    }
    if metadata.len() as usize > MAX_IMAGE_FILE_BYTES {
        return Err(AppError::BinaryOrLargeFile(rel_path.into()));
    }
    let bytes = tokio::fs::read(&path).await?;
    Ok(read_image_data_url(&bytes, rel_path))
}

fn mtime_ms(metadata: &std::fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub async fn read_text_file(repo: &Path, rel_path: &str) -> AppResult<TextFileContent> {
    let path = resolve_existing_path(repo, rel_path).await?;
    let metadata = tokio::fs::metadata(&path).await?;
    if metadata.len() as usize > MAX_TEXT_FILE_BYTES {
        return Err(AppError::BinaryOrLargeFile(rel_path.into()));
    }
    let bytes = tokio::fs::read(&path).await?;
    if is_binary_bytes(&bytes) {
        return Err(AppError::BinaryOrLargeFile(rel_path.into()));
    }
    let content = String::from_utf8(bytes).map_err(|_| AppError::InvalidUtf8(rel_path.into()))?;
    let line_ending = if content.contains("\r\n") {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    };
    Ok(TextFileContent {
        rel_path: rel_path.into(),
        size_bytes: metadata.len(),
        mtime_ms: mtime_ms(&metadata),
        line_ending,
        content,
    })
}

pub async fn stat_repo_paths(repo: &Path, rel_paths: &[String]) -> AppResult<Vec<bool>> {
    if rel_paths.is_empty() {
        return Ok(Vec::new());
    }
    let repo = repo.to_path_buf();
    let paths = rel_paths.to_vec();
    tokio::task::spawn_blocking(move || {
        let canonical_repo = std::fs::canonicalize(&repo)?;
        let mut results = Vec::with_capacity(paths.len());
        for rel in &paths {
            let ok = match resolve_safe_path(&canonical_repo, rel) {
                Ok(candidate) => match std::fs::canonicalize(&candidate) {
                    Ok(resolved) if resolved.starts_with(&canonical_repo) => resolved.is_file(),
                    _ => false,
                },
                Err(_) => false,
            };
            results.push(ok);
        }
        Ok(results)
    })
    .await
    .map_err(|e| AppError::InvalidRequest(format!("stat_repo_paths task failed: {e}")))?
}

async fn ensure_existing_parent_with_canonical_repo(
    canonical_repo: &Path,
    target: &Path,
) -> AppResult<()> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::InvalidRequest("Invalid target path".into()))?;
    let mut ancestor = parent;
    loop {
        match tokio::fs::canonicalize(ancestor).await {
            Ok(canonical) => {
                if !canonical.starts_with(canonical_repo) {
                    return Err(AppError::InvalidRequest(
                        "Target escapes repository through a symlink".into(),
                    ));
                }
                return Ok(());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor
                    .parent()
                    .ok_or_else(|| AppError::InvalidRequest("Target has no existing parent".into()))?;
            }
            Err(error) => return Err(error.into()),
        }
    }
}

pub(crate) async fn ensure_existing_parent(repo: &Path, target: &Path) -> AppResult<()> {
    let canonical_repo = tokio::fs::canonicalize(repo).await?;
    ensure_existing_parent_with_canonical_repo(&canonical_repo, target).await
}

pub(crate) async fn ensure_safe_parent(repo: &Path, target: &Path) -> AppResult<()> {
    let canonical_repo = tokio::fs::canonicalize(repo).await?;
    // Validate before creation so a linked ancestor cannot create directories outside.
    ensure_existing_parent_with_canonical_repo(&canonical_repo, target).await?;
    let parent = target
        .parent()
        .ok_or_else(|| AppError::InvalidRequest("Invalid target path".into()))?;
    tokio::fs::create_dir_all(parent).await?;
    ensure_existing_parent_with_canonical_repo(&canonical_repo, target).await
}

async fn resolve_existing_path_with_canonical_repo(
    canonical_repo: &Path,
    target: &Path,
) -> AppResult<PathBuf> {
    ensure_existing_parent_with_canonical_repo(canonical_repo, target).await?;
    let canonical_target = tokio::fs::canonicalize(target).await?;
    if !canonical_target.starts_with(canonical_repo) {
        return Err(AppError::InvalidRequest(
            "Target escapes repository through a symlink".into(),
        ));
    }
    Ok(canonical_target)
}

pub(crate) async fn resolve_existing_path(repo: &Path, rel_path: &str) -> AppResult<PathBuf> {
    let target = resolve_safe_path(repo, rel_path)?;
    let canonical_repo = tokio::fs::canonicalize(repo).await?;
    resolve_existing_path_with_canonical_repo(&canonical_repo, &target).await
}

pub(crate) struct RepoFileData {
    pub bytes: Vec<u8>,
    pub mode: &'static str,
}

pub(crate) async fn read_repo_file(repo: &Path, rel_path: &str) -> AppResult<Option<RepoFileData>> {
    let path = resolve_safe_path(repo, rel_path)?;
    let canonical_repo = tokio::fs::canonicalize(repo).await?;
    ensure_existing_parent_with_canonical_repo(&canonical_repo, &path).await?;
    let metadata = match tokio::fs::symlink_metadata(&path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if metadata.file_type().is_symlink() {
        let target = tokio::fs::read_link(path).await?;
        #[cfg(unix)]
        let bytes = {
            use std::os::unix::ffi::OsStrExt;
            target.as_os_str().as_bytes().to_vec()
        };
        #[cfg(not(unix))]
        let bytes = target.to_string_lossy().into_owned().into_bytes();
        return Ok(Some(RepoFileData {
            bytes,
            mode: "120000",
        }));
    }

    let canonical = tokio::fs::canonicalize(&path).await?;
    if !canonical.starts_with(&canonical_repo) {
        return Err(AppError::InvalidRequest(
            "Target escapes repository through a symlink".into(),
        ));
    }
    let metadata = tokio::fs::metadata(&canonical).await?;
    let bytes = tokio::fs::read(canonical).await?;
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 != 0 { "100755" } else { "100644" }
    };
    #[cfg(not(unix))]
    let mode = "100644";
    Ok(Some(RepoFileData { bytes, mode }))
}

pub async fn write_text_file(repo: &Path, rel_path: &str, content: &str) -> AppResult<u64> {
    if content.len() > MAX_TEXT_FILE_BYTES {
        return Err(AppError::BinaryOrLargeFile(rel_path.into()));
    }
    let target = resolve_safe_path(repo, rel_path)?;
    ensure_safe_parent(repo, &target).await?;
    if let Ok(existing) = tokio::fs::symlink_metadata(&target).await {
        if existing.file_type().is_symlink() {
            return Err(AppError::InvalidRequest(format!(
                "Cannot overwrite symbolic link as text file: {rel_path}"
            )));
        }
    }
    let parent = target.parent().unwrap();
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp = parent.join(format!(".jetgit-write-{}-{nonce}.tmp", std::process::id()));
    tokio::fs::write(&temp, content.as_bytes()).await?;
    #[cfg(unix)]
    if let Ok(metadata) = tokio::fs::symlink_metadata(&target).await {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(
            &temp,
            std::fs::Permissions::from_mode(metadata.permissions().mode()),
        )
        .await?;
    }
    if let Err(error) = tokio::fs::rename(&temp, &target).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(error.into());
    }
    Ok(mtime_ms(&tokio::fs::metadata(target).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[tokio::test]
    async fn writes_atomically_and_reads_back_with_line_ending_and_mtime() {
        let temp = TempDir::new().unwrap();
        let mtime = write_text_file(temp.path(), "dir/a.txt", "a\r\nb\r\n")
            .await
            .unwrap();
        assert!(mtime > 0);
        let file = read_text_file(temp.path(), "dir/a.txt").await.unwrap();
        assert_eq!(file.content, "a\r\nb\r\n");
        assert_eq!(file.line_ending, LineEnding::Crlf);
    }

    #[tokio::test]
    async fn rejects_binary_file_and_oversized_file() {
        let temp = TempDir::new().unwrap();
        tokio::fs::write(temp.path().join("binary"), b"a\0b")
            .await
            .unwrap();
        assert!(matches!(
            read_text_file(temp.path(), "binary").await,
            Err(AppError::BinaryOrLargeFile(_))
        ));
        tokio::fs::write(
            temp.path().join("large"),
            vec![b'x'; MAX_TEXT_FILE_BYTES + 1],
        )
        .await
        .unwrap();
        assert!(matches!(
            read_text_file(temp.path(), "large").await,
            Err(AppError::BinaryOrLargeFile(_))
        ));
    }

    #[tokio::test]
    async fn rejects_invalid_utf8_file() {
        let temp = TempDir::new().unwrap();
        tokio::fs::write(temp.path().join("bad"), [0xff, 0xfe])
            .await
            .unwrap();
        assert!(matches!(
            read_text_file(temp.path(), "bad").await,
            Err(AppError::InvalidUtf8(_))
        ));
    }

    #[test]
    fn rejects_path_traversal() {
        assert!(resolve_safe_path(Path::new("/tmp/repo"), "../secret").is_err());
        assert!(resolve_safe_path(Path::new("/tmp/repo"), "/etc/passwd").is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn rejects_reading_through_a_symlink_outside_the_repository() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let repo = temp.path().join("repo");
        let outside = temp.path().join("outside");
        tokio::fs::create_dir_all(&repo).await.unwrap();
        tokio::fs::create_dir_all(&outside).await.unwrap();
        tokio::fs::write(outside.join("secret.txt"), "secret").await.unwrap();
        symlink(outside.join("secret.txt"), repo.join("secret.txt")).unwrap();
        symlink(&outside, repo.join("linked-dir")).unwrap();

        assert!(matches!(
            read_text_file(&repo, "secret.txt").await,
            Err(AppError::InvalidRequest(_))
        ));
        assert!(matches!(
            read_text_file(&repo, "linked-dir/secret.txt").await,
            Err(AppError::InvalidRequest(_))
        ));
    }

    #[tokio::test]
    async fn read_repo_image_returns_data_url_and_rejects_invalid_targets() {
        let temp = TempDir::new().unwrap();
        let repo = temp.path();
        tokio::fs::create_dir_all(repo.join("docs")).await.unwrap();
        tokio::fs::write(repo.join("docs/icon.png"), b"\x89PNG\r\n\x1a\n")
            .await
            .unwrap();
        tokio::fs::write(repo.join("docs/note.txt"), b"hello")
            .await
            .unwrap();
        tokio::fs::write(
            repo.join("docs/huge.png"),
            vec![0u8; MAX_IMAGE_FILE_BYTES + 1],
        )
        .await
        .unwrap();

        let data_url = read_repo_image(repo, "docs/icon.png").await.unwrap();
        assert!(data_url
            .as_deref()
            .is_some_and(|v| v.starts_with("data:image/png;base64,")));

        assert_eq!(read_repo_image(repo, "docs/missing.png").await.unwrap(), None);
        assert!(read_repo_image(repo, "docs/note.txt").await.is_err());
        assert!(read_repo_image(repo, "docs/huge.png").await.is_err());
        assert!(read_repo_image(repo, "../outside.png").await.is_err());
        assert!(read_repo_image(repo, ".git/icon.png").await.is_err());
    }

    #[tokio::test]
    async fn stat_repo_paths_checks_files_and_rejects_escapes() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::write(repo.join("src/a.ts"), "hello").unwrap();

        let results = stat_repo_paths(
            repo,
            &[
                "src/a.ts".into(),
                "src/missing.ts".into(),
                "src".into(),
                "../outside.txt".into(),
            ],
        )
        .await
        .unwrap();
        assert_eq!(results, vec![true, false, false, false]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stat_repo_paths_rejects_symlink_escapes_and_handles_empty() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let repo = temp.path().join("repo");
        let outside = temp.path().join("outside");
        tokio::fs::create_dir_all(&repo).await.unwrap();
        tokio::fs::create_dir_all(&outside).await.unwrap();
        tokio::fs::write(repo.join("inside.txt"), "inside").await.unwrap();
        tokio::fs::write(outside.join("secret.txt"), "secret").await.unwrap();
        symlink(outside.join("secret.txt"), repo.join("linked-secret.txt")).unwrap();
        symlink(&outside, repo.join("linked-dir")).unwrap();

        assert_eq!(stat_repo_paths(&repo, &[]).await.unwrap(), Vec::<bool>::new());

        let results = stat_repo_paths(
            &repo,
            &[
                "inside.txt".into(),
                "linked-secret.txt".into(),
                "linked-dir/secret.txt".into(),
                ".git/HEAD".into(),
                "/etc/passwd".into(),
            ],
        )
        .await
        .unwrap();
        assert_eq!(results, vec![true, false, false, false, false]);
    }
}
