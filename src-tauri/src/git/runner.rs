use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::error::{AppError, AppResult};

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
        let mut cmd = Command::new("git");
        cmd.current_dir(repo)
            .args(args)
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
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
}
