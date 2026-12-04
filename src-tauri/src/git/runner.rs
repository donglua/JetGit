use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::RwLock;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::error::{AppError, AppResult};

static GIT_EXECUTABLE: RwLock<String> = RwLock::new(String::new());

fn current_git_executable() -> String {
    let guard = GIT_EXECUTABLE.read().unwrap_or_else(|e| e.into_inner());
    if guard.is_empty() {
        "git".to_string()
    } else {
        guard.clone()
    }
}

#[derive(Debug, Default, Clone)]
pub struct GitRunOptions {
    pub read_only: bool,
    pub index_file: Option<PathBuf>,
    pub stdin_data: Option<Vec<u8>>,
    pub allow_nonzero: bool,
}

#[derive(Debug, Clone)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: i32,
}

impl GitOutput {
    pub fn stdout_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn stderr_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }
}

pub struct GitRunner;

impl GitRunner {
    pub async fn run(repo: &Path, args: &[&str], opts: GitRunOptions) -> AppResult<GitOutput> {
        let mut cmd = Command::new(current_git_executable());
        cmd.current_dir(repo)
            .args(args)
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("GIT_SEQUENCE_EDITOR", "true")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if opts.read_only {
            cmd.env("GIT_OPTIONAL_LOCKS", "0");
        }
        if let Some(ref index_path) = opts.index_file {
            cmd.env("GIT_INDEX_FILE", index_path);
        }
        if opts.stdin_data.is_some() {
            cmd.stdin(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null());
        }

        let mut child = cmd.spawn()?;
        if let Some(data) = opts.stdin_data {
            if let Some(mut stdin) = child.stdin.take() {
                stdin.write_all(&data).await?;
                stdin.shutdown().await?;
            }
        }

        let output = child.wait_with_output().await?;
        let exit_code = output.status.code().unwrap_or(-1);
        let result = GitOutput {
            stdout: output.stdout,
            stderr: output.stderr,
            exit_code,
        };

        if !output.status.success() && !opts.allow_nonzero {
            return Err(AppError::GitFailed {
                command: format!("git {}", args.join(" ")),
                stderr: result.stderr_lossy().trim().to_string(),
                exit_code: output.status.code(),
            });
        }
        Ok(result)
    }

    pub async fn resolve_git_dir(repo: &Path) -> AppResult<PathBuf> {
        let out = Self::run(
            repo,
            &["rev-parse", "--git-dir"],
            GitRunOptions {
                read_only: true,
                allow_nonzero: true,
                ..Default::default()
            },
        )
        .await?;

        if out.exit_code != 0 {
            return Err(AppError::NotAGitRepo(repo.display().to_string()));
        }
        let raw = out.stdout_lossy().trim().to_string();
        let path = PathBuf::from(raw);
        if path.is_absolute() {
            Ok(path)
        } else {
            Ok(repo.join(path))
        }
    }

    pub async fn resolve_repo_root(repo: &Path) -> AppResult<PathBuf> {
        let out = Self::run(
            repo,
            &["rev-parse", "--show-toplevel"],
            GitRunOptions {
                read_only: true,
                allow_nonzero: true,
                ..Default::default()
            },
        )
        .await?;
        if out.exit_code != 0 {
            return Err(AppError::NotAGitRepo(repo.display().to_string()));
        }
        Ok(PathBuf::from(out.stdout_lossy().trim()))
    }

    pub async fn check_git_version(executable: Option<&str>) -> AppResult<String> {
        if let Some(raw) = executable {
            if raw.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
                return Err(AppError::InvalidRequest("Invalid Git executable path".into()));
            }
        }
        let bin = executable
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(current_git_executable);
        let output = Command::new(&bin)
            .arg("--version")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .output()
            .await
            .map_err(|_| AppError::InvalidRequest(format!("Unable to run Git executable '{bin}'")))?;
        if !output.status.success() {
            return Err(AppError::InvalidRequest(format!(
                "Unable to run Git executable '{bin}'"
            )));
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }

    pub async fn set_git_executable(executable: Option<&str>) -> AppResult<String> {
        let normalized = executable.map(str::trim).filter(|s| !s.is_empty());
        let version = Self::check_git_version(Some(normalized.unwrap_or("git"))).await?;
        *GIT_EXECUTABLE.write().unwrap_or_else(|e| e.into_inner()) =
            normalized.unwrap_or("").to_string();
        Ok(version)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn check_git_version_reports_installed_git() {
        let version = GitRunner::check_git_version(None).await.unwrap();
        assert!(version.contains("git version"), "unexpected output: {version}");
    }

    #[tokio::test]
    async fn set_git_executable_rejects_invalid_path_without_mutating_default() {
        assert!(GitRunner::set_git_executable(Some("/nonexistent/git-bin-xyz"))
            .await
            .is_err());
        assert!(GitRunner::check_git_version(None).await.is_ok());
    }
}
