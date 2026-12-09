use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::fs::file::{ensure_existing_parent, ensure_safe_parent, resolve_existing_path, resolve_safe_path};
use crate::git::runner::{GitRunOptions, GitRunner};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub is_ignored: bool,
    pub is_hidden: bool,
}

async fn directory_path(repo: &Path, rel_dir: &str) -> AppResult<PathBuf> {
    if rel_dir.is_empty() {
        Ok(tokio::fs::canonicalize(repo).await?)
    } else {
        resolve_existing_path(repo, rel_dir).await
    }
}

async fn ignored_paths(repo: &Path, paths: &[String]) -> HashSet<String> {
    if paths.is_empty() || GitRunner::resolve_git_dir(repo).await.is_err() {
        return HashSet::new();
    }
    let input = paths
        .iter()
        .flat_map(|path| path.as_bytes().iter().copied().chain(std::iter::once(0)))
        .collect();
    let output = GitRunner::run(
        repo,
        &["check-ignore", "-z", "--stdin"],
        GitRunOptions {
            read_only: true,
            allow_nonzero: true,
            stdin_data: Some(input),
            ..Default::default()
        },
    )
    .await;
    output
        .ok()
        .filter(|out| out.exit_code <= 1)
        .map(|out| {
            out.stdout
                .split(|byte| *byte == 0)
                .filter(|part| !part.is_empty())
                .map(|part| String::from_utf8_lossy(part).into_owned())
                .collect()
        })
        .unwrap_or_default()
}

pub async fn list_directory(
    repo: &Path,
    rel_dir: &str,
    show_ignored: bool,
) -> AppResult<Vec<DirEntry>> {
    let directory = directory_path(repo, rel_dir).await?;
    let mut read_dir = tokio::fs::read_dir(directory).await?;
    let mut entries = Vec::new();
    while let Some(entry) = read_dir.next_entry().await? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git"
            || (!show_ignored
                && matches!(
                    name.as_str(),
                    "node_modules" | ".gradle" | "target" | "build"
                ))
        {
            continue;
        }
        let rel_path = if rel_dir.is_empty() {
            name.clone()
        } else {
            format!("{rel_dir}/{name}")
        };
        let file_type = entry.file_type().await?;
        entries.push(DirEntry {
            is_hidden: name.starts_with('.'),
            name,
            rel_path,
            is_dir: file_type.is_dir(),
            is_ignored: false,
        });
    }
    let paths = entries
        .iter()
        .map(|entry| entry.rel_path.clone())
        .collect::<Vec<_>>();
    let ignored = ignored_paths(repo, &paths).await;
    entries.retain(|entry| show_ignored || !ignored.contains(&entry.rel_path));
    for entry in &mut entries {
        entry.is_ignored = ignored.contains(&entry.rel_path);
    }
    entries.sort_by_cached_key(|entry| {
        (
            !entry.is_dir,
            entry.name.to_lowercase(),
            entry.name.clone(),
        )
    });
    Ok(entries)
}

pub async fn create_entry(repo: &Path, rel_path: &str, is_dir: bool) -> AppResult<()> {
    let path = resolve_safe_path(repo, rel_path)?;
    ensure_safe_parent(repo, &path).await?;
    if tokio::fs::symlink_metadata(&path).await.is_ok() {
        return Err(AppError::InvalidRequest(format!(
            "Entry already exists: {rel_path}"
        )));
    }
    if is_dir {
        tokio::fs::create_dir_all(path).await?;
    } else {
        tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .await?;
    }
    Ok(())
}

pub async fn rename_entry(repo: &Path, old_rel: &str, new_rel: &str) -> AppResult<()> {
    let old = resolve_safe_path(repo, old_rel)?;
    let new = resolve_safe_path(repo, new_rel)?;
    ensure_existing_parent(repo, &old).await?;
    ensure_safe_parent(repo, &new).await?;
    if tokio::fs::symlink_metadata(&new).await.is_ok() {
        return Err(AppError::InvalidRequest(format!(
            "Entry already exists: {new_rel}"
        )));
    }
    tokio::fs::rename(old, new).await?;
    Ok(())
}

pub async fn delete_entry(repo: &Path, rel_path: &str) -> AppResult<()> {
    let path = resolve_safe_path(repo, rel_path)?;
    ensure_existing_parent(repo, &path).await?;
    if tokio::fs::symlink_metadata(&path).await?.is_dir() {
        tokio::fs::remove_dir_all(path).await?;
    } else {
        tokio::fs::remove_file(path).await?;
    }
    Ok(())
}

pub fn validate_external_url(url: &str) -> AppResult<&str> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(AppError::InvalidRequest("Invalid external URL".into()));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:")
    {
        Ok(trimmed)
    } else {
        Err(AppError::InvalidRequest(format!(
            "Unsupported external URL scheme: {trimmed}"
        )))
    }
}

pub async fn open_external_url(url: &str) -> AppResult<()> {
    let validated = validate_external_url(url)?.to_string();
    #[cfg(target_os = "macos")]
    let status = tokio::process::Command::new("open")
        .arg(&validated)
        .stdin(Stdio::null())
        .status()
        .await?;
    #[cfg(target_os = "windows")]
    let status = tokio::process::Command::new("cmd")
        .args(["/C", "start", "", &validated])
        .stdin(Stdio::null())
        .status()
        .await?;
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let status = tokio::process::Command::new("xdg-open")
        .arg(&validated)
        .stdin(Stdio::null())
        .status()
        .await?;

    if status.success() {
        Ok(())
    } else {
        Err(AppError::InvalidRequest(format!(
            "Could not open external URL: {validated}"
        )))
    }
}

#[cfg(target_os = "macos")]
pub async fn reveal_in_finder(repo: &Path, rel_path: &str) -> AppResult<()> {
    let path = resolve_existing_path(repo, rel_path).await?;
    let status = tokio::process::Command::new("open")
        .arg("-R")
        .arg(path)
        .stdin(Stdio::null())
        .status()
        .await?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::InvalidRequest(
            "Could not reveal entry in Finder".into(),
        ))
    }
}

#[cfg(not(target_os = "macos"))]
pub async fn reveal_in_finder(_repo: &Path, _rel_path: &str) -> AppResult<()> {
    Err(AppError::InvalidRequest(
        "Reveal in Finder is only available on macOS".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn validate_external_url_allows_only_safe_schemes() {
        assert!(validate_external_url("https://example.com/docs?a=1#top").is_ok());
        assert!(validate_external_url("http://localhost:3000").is_ok());
        assert!(validate_external_url("mailto:dev@example.com").is_ok());

        assert!(validate_external_url("").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("https://example.com/\nopen").is_err());
    }

    #[tokio::test]
    async fn lists_directory_sorted_dirs_first_and_filters_ignored() {
        let temp = TempDir::new().unwrap();
        tokio::fs::create_dir(temp.path().join("z-dir"))
            .await
            .unwrap();
        tokio::fs::create_dir(temp.path().join("node_modules"))
            .await
            .unwrap();
        tokio::fs::write(temp.path().join("a.txt"), "a")
            .await
            .unwrap();
        tokio::fs::write(temp.path().join(".gitignore"), "ignored.txt\n")
            .await
            .unwrap();
        tokio::fs::write(temp.path().join("ignored.txt"), "x")
            .await
            .unwrap();
        GitRunner::run(temp.path(), &["init", "--quiet"], GitRunOptions::default())
            .await
            .unwrap();
        let entries = list_directory(temp.path(), "", false).await.unwrap();
        assert_eq!(entries[0].name, "z-dir");
        assert!(!entries
            .iter()
            .any(|entry| entry.name == "ignored.txt" || entry.name == "node_modules"));
        let shown = list_directory(temp.path(), "", true).await.unwrap();
        assert!(
            shown
                .iter()
                .find(|entry| entry.name == "ignored.txt")
                .unwrap()
                .is_ignored
        );
    }

    #[tokio::test]
    async fn creates_renames_and_deletes_files_and_folders() {
        let temp = TempDir::new().unwrap();
        create_entry(temp.path(), "dir", true).await.unwrap();
        create_entry(temp.path(), "dir/a.txt", false).await.unwrap();
        rename_entry(temp.path(), "dir/a.txt", "dir/b.txt")
            .await
            .unwrap();
        assert!(temp.path().join("dir/b.txt").exists());
        delete_entry(temp.path(), "dir").await.unwrap();
        assert!(!temp.path().join("dir").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn rejects_mutations_through_a_symlinked_parent_outside_the_repository() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let repo = temp.path().join("repo");
        let outside = temp.path().join("outside");
        tokio::fs::create_dir_all(&repo).await.unwrap();
        tokio::fs::create_dir_all(&outside).await.unwrap();
        tokio::fs::write(outside.join("existing.txt"), "keep").await.unwrap();
        symlink(&outside, repo.join("linked-dir")).unwrap();

        assert!(create_entry(&repo, "linked-dir/new.txt", false).await.is_err());
        assert!(delete_entry(&repo, "linked-dir/existing.txt").await.is_err());
        assert!(!outside.join("new.txt").exists());
        assert!(outside.join("existing.txt").exists());
    }
}
