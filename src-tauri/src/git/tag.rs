use std::path::Path;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::branch::{default_remote, SyncResult};
use crate::git::runner::{GitRunOptions, GitRunner};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    pub name: String,
    pub target_oid: String,
    pub is_annotated: bool,
    pub message: Option<String>,
    pub tagger_date: Option<String>,
}

fn validate_no_control_or_dash(value: &str, label: &str) -> AppResult<()> {
    if value.is_empty() {
        return Err(AppError::InvalidRequest(format!("{label} cannot be empty")));
    }
    if value.starts_with('-') {
        return Err(AppError::InvalidRequest(format!(
            "{label} cannot start with '-'"
        )));
    }
    if value.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return Err(AppError::InvalidRequest(format!(
            "{label} contains invalid characters"
        )));
    }
    Ok(())
}

async fn validate_tag_name(repo: &Path, name: &str) -> AppResult<()> {
    validate_no_control_or_dash(name, "Tag name")?;
    if name.chars().any(char::is_whitespace) {
        return Err(AppError::InvalidRequest(
            "Tag name cannot contain whitespace".into(),
        ));
    }
    let reference = format!("refs/tags/{name}");
    GitRunner::run(
        repo,
        &["check-ref-format", &reference],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;
    Ok(())
}

pub async fn list_tags(repo: &Path) -> AppResult<Vec<TagInfo>> {
    let format = "--format=%(refname:short)%00%(objecttype)%00%(*objectname)%00%(objectname)%00%(contents:subject)%00%(creatordate:iso-strict)%00";
    let output = GitRunner::run(
        repo,
        &["for-each-ref", "--sort=-creatordate", format, "refs/tags"],
        GitRunOptions {
            read_only: true,
            ..Default::default()
        },
    )
    .await?;

    let fields: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    let mut tags = Vec::new();
    let mut offset = 0;
    while offset + 6 <= fields.len() {
        let record = &fields[offset..offset + 6];
        offset += 6;
        let name = String::from_utf8_lossy(record[0]);
        let name = name.trim_matches(['\n', '\r']).trim();
        if name.is_empty() {
            continue;
        }
        let object_type = String::from_utf8_lossy(record[1]).into_owned();
        let deref_oid = String::from_utf8_lossy(record[2]).trim().to_string();
        let object_oid = String::from_utf8_lossy(record[3]).trim().to_string();
        let subject = String::from_utf8_lossy(record[4]).trim().to_string();
        let date = String::from_utf8_lossy(record[5]).trim().to_string();

        let is_annotated = object_type == "tag";
        let target_oid = if is_annotated && !deref_oid.is_empty() {
            deref_oid
        } else {
            object_oid
        };
        let message = if is_annotated && !subject.is_empty() {
            Some(subject)
        } else {
            None
        };
        let tagger_date = if date.is_empty() { None } else { Some(date) };
        tags.push(TagInfo {
            name: name.to_string(),
            target_oid,
            is_annotated,
            message,
            tagger_date,
        });
    }
    Ok(tags)
}

pub async fn create_tag(
    repo: &Path,
    name: &str,
    target: Option<&str>,
    message: Option<&str>,
) -> AppResult<()> {
    validate_tag_name(repo, name).await?;
    let target = target.map(str::trim).filter(|s| !s.is_empty());
    if let Some(t) = target {
        validate_no_control_or_dash(t, "Target revision")?;
    }
    let msg = message.map(str::trim).filter(|s| !s.is_empty());
    if let Some(m) = msg {
        if m.contains('\0') {
            return Err(AppError::InvalidRequest(
                "Tag message contains invalid characters".into(),
            ));
        }
    }

    let mut args = vec!["tag"];
    if let Some(m) = msg {
        args.push("-a");
        args.push(name);
        args.push("-m");
        args.push(m);
    } else {
        args.push(name);
    }
    if let Some(t) = target {
        args.push(t);
    }
    GitRunner::run(repo, &args, GitRunOptions::default()).await?;
    crate::git::log::invalidate_log_cache(repo);
    Ok(())
}

pub async fn delete_tag(repo: &Path, name: &str) -> AppResult<()> {
    validate_tag_name(repo, name).await?;
    GitRunner::run(repo, &["tag", "-d", name], GitRunOptions::default()).await?;
    crate::git::log::invalidate_log_cache(repo);
    Ok(())
}

pub async fn push_tag(repo: &Path, name: &str, remote: Option<&str>) -> AppResult<SyncResult> {
    validate_tag_name(repo, name).await?;
    let remote = match remote.map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => {
            validate_no_control_or_dash(r, "Remote name")?;
            r.to_string()
        }
        None => default_remote(repo).await,
    };
    let refspec = format!("refs/tags/{name}");
    let out = GitRunner::run(repo, &["push", &remote, &refspec], GitRunOptions::default()).await?;
    crate::git::log::invalidate_log_cache(repo);
    Ok(SyncResult {
        stdout: out.stdout_lossy(),
        stderr: out.stderr_lossy(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn git(repo: &Path, args: &[&str]) -> String {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .expect("git command should succeed")
            .stdout_lossy()
            .trim()
            .to_string()
    }

    async fn init_repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "-b", "main"]).await;
        git(repo, &["config", "user.name", "Test"]).await;
        git(repo, &["config", "user.email", "test@example.com"]).await;
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(repo, &["add", "a.txt"]).await;
        git(repo, &["commit", "-m", "first"]).await;
        let head = git(repo, &["rev-parse", "HEAD"]).await;
        (dir, head)
    }

    #[tokio::test]
    async fn creates_lists_deletes_and_pushes_tags() {
        let (dir, head) = init_repo().await;
        let repo = dir.path();
        let remote_dir = tempfile::tempdir().unwrap();
        git(remote_dir.path(), &["init", "--bare", "--quiet"]).await;
        git(
            repo,
            &["remote", "add", "origin", &remote_dir.path().to_string_lossy()],
        )
        .await;

        create_tag(repo, "v0.1.0", None, None).await.unwrap();
        create_tag(repo, "v0.2.0", Some(&head), Some("Release 0.2.0"))
            .await
            .unwrap();

        let tags = list_tags(repo).await.unwrap();
        assert_eq!(tags.len(), 2);
        let annotated = tags.iter().find(|t| t.name == "v0.2.0").unwrap();
        assert!(annotated.is_annotated);
        assert_eq!(annotated.target_oid, head);
        assert_eq!(annotated.message.as_deref(), Some("Release 0.2.0"));

        let lightweight = tags.iter().find(|t| t.name == "v0.1.0").unwrap();
        assert!(!lightweight.is_annotated);
        assert_eq!(lightweight.target_oid, head);
        assert_eq!(lightweight.message, None);

        push_tag(repo, "v0.2.0", None).await.unwrap();
        let remote_tags = git(remote_dir.path(), &["tag"]).await;
        assert!(remote_tags.contains("v0.2.0"));

        delete_tag(repo, "v0.1.0").await.unwrap();
        let after = list_tags(repo).await.unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].name, "v0.2.0");
    }

    #[tokio::test]
    async fn rejects_invalid_and_flag_like_tag_names() {
        let (dir, _) = init_repo().await;
        let repo = dir.path();
        assert!(create_tag(repo, "", None, None).await.is_err());
        assert!(create_tag(repo, "-v1.0", None, None).await.is_err());
        assert!(create_tag(repo, "v1.0 bad", None, None).await.is_err());
        assert!(delete_tag(repo, "--all").await.is_err());
        assert!(push_tag(repo, "--delete", None).await.is_err());
    }
}
