use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::Semaphore;

use crate::error::{AppError, AppResult};

const DEFAULT_GIT_TIMEOUT: Duration = Duration::from_secs(30);
const REPO_META_TTL: Duration = Duration::from_secs(60);

static GIT_EXECUTABLE: RwLock<String> = RwLock::new(String::new());
static READ_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();
static REPO_META_CACHE: OnceLock<RwLock<HashMap<PathBuf, CachedRepoMeta>>> = OnceLock::new();

#[derive(Debug, Clone)]
struct CachedRepoMeta {
    git_dir: PathBuf,
    repo_root: Option<PathBuf>,
    expires_at: Instant,
}

fn read_semaphore_permits() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(4, 8)
}

fn read_semaphore() -> &'static Semaphore {
    READ_SEMAPHORE.get_or_init(|| Semaphore::new(read_semaphore_permits()))
}

fn repo_meta_cache() -> &'static RwLock<HashMap<PathBuf, CachedRepoMeta>> {
    REPO_META_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn current_git_executable() -> String {
    let guard = GIT_EXECUTABLE.read().unwrap_or_else(|e| e.into_inner());
    if guard.is_empty() {
        "git".to_string()
    } else {
        guard.clone()
    }
}

#[derive(Debug, Clone)]
pub struct GitRunOptions {
    pub read_only: bool,
    pub index_file: Option<PathBuf>,
    pub stdin_data: Option<Vec<u8>>,
    pub allow_nonzero: bool,
    pub timeout: Option<Duration>,
}

impl Default for GitRunOptions {
    fn default() -> Self {
        Self {
            read_only: false,
            index_file: None,
            stdin_data: None,
            allow_nonzero: false,
            timeout: Some(DEFAULT_GIT_TIMEOUT),
        }
    }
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

async fn read_pipe<R: tokio::io::AsyncRead + Unpin>(pipe: Option<R>) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    if let Some(mut pipe) = pipe {
        pipe.read_to_end(&mut buf).await?;
    }
    Ok(buf)
}

async fn collect_child_output(
    child: &mut Child,
    stdin_data: Option<Vec<u8>>,
) -> std::io::Result<(ExitStatus, Vec<u8>, Vec<u8>)> {
    let mut stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdin_fut = async move {
        if let Some(data) = stdin_data {
            if let Some(ref mut stdin) = stdin_pipe {
                match stdin.write_all(&data).await {
                    Ok(()) => {}
                    Err(err) if err.kind() == ErrorKind::BrokenPipe => return Ok(()),
                    Err(err) => return Err(err),
                }
                match stdin.shutdown().await {
                    Ok(()) => {}
                    Err(err) if err.kind() == ErrorKind::BrokenPipe => {}
                    Err(err) => return Err(err),
                }
            }
        }
        drop(stdin_pipe);
        Ok::<(), std::io::Error>(())
    };

    let (_, stdout, stderr, status) = tokio::try_join!(
        stdin_fut,
        read_pipe(stdout_pipe),
        read_pipe(stderr_pipe),
        child.wait()
    )?;
    Ok((status, stdout, stderr))
}

fn format_timeout(dur: Duration) -> String {
    if dur.subsec_nanos() == 0 {
        format!("{}s", dur.as_secs())
    } else {
        format!("{}ms", dur.as_millis())
    }
}

pub struct GitRunner;

impl GitRunner {
    pub async fn run(repo: &Path, args: &[&str], opts: GitRunOptions) -> AppResult<GitOutput> {
        let _permit = if opts.read_only {
            Some(
                read_semaphore()
                    .acquire()
                    .await
                    .map_err(|_| std::io::Error::other("read semaphore closed"))?,
            )
        } else {
            None
        };

        let mut cmd = Command::new(current_git_executable());
        cmd.current_dir(repo)
            .args(args)
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("GIT_SEQUENCE_EDITOR", "true")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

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
        let (status, stdout, stderr) = match opts.timeout {
            Some(dur) => {
                match tokio::time::timeout(dur, collect_child_output(&mut child, opts.stdin_data))
                    .await
                {
                    Ok(res) => res?,
                    Err(_) => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        return Err(AppError::GitFailed {
                            command: format!("git {}", args.join(" ")),
                            stderr: format!("Git command timed out after {}", format_timeout(dur)),
                            exit_code: None,
                        });
                    }
                }
            }
            None => collect_child_output(&mut child, opts.stdin_data).await?,
        };

        let exit_code = status.code().unwrap_or(-1);
        let result = GitOutput {
            stdout,
            stderr,
            exit_code,
        };

        if !status.success() && !opts.allow_nonzero {
            return Err(AppError::GitFailed {
                command: format!("git {}", args.join(" ")),
                stderr: result.stderr_lossy().trim().to_string(),
                exit_code: status.code(),
            });
        }
        Ok(result)
    }

    async fn resolve_repo_meta(repo: &Path) -> AppResult<CachedRepoMeta> {
        let key = tokio::fs::canonicalize(repo)
            .await
            .unwrap_or_else(|_| repo.to_path_buf());
        let now = Instant::now();
        {
            let cache = repo_meta_cache().read().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = cache.get(&key) {
                if entry.expires_at > now {
                    return Ok(entry.clone());
                }
            }
        }

        let out = Self::run(
            &key,
            &["rev-parse", "--git-dir", "--show-toplevel"],
            GitRunOptions {
                read_only: true,
                allow_nonzero: true,
                ..Default::default()
            },
        )
        .await?;

        let (raw_git_dir, repo_root) = if out.exit_code == 0 {
            let stdout = out.stdout_lossy();
            let mut lines = stdout.lines();
            let raw_git_dir = lines
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::NotAGitRepo(repo.display().to_string()))?
                .to_string();
            let raw_root = lines
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::NotAGitRepo(repo.display().to_string()))?;
            (raw_git_dir, Some(PathBuf::from(raw_root)))
        } else {
            // `--show-toplevel` fails inside bare repositories or `.git` directories;
            // fall back to `--git-dir` so `resolve_git_dir` still works.
            let git_dir_out = Self::run(
                &key,
                &["rev-parse", "--git-dir"],
                GitRunOptions {
                    read_only: true,
                    allow_nonzero: true,
                    ..Default::default()
                },
            )
            .await?;

            if git_dir_out.exit_code != 0 {
                return Err(AppError::NotAGitRepo(repo.display().to_string()));
            }
            let raw_git_dir = git_dir_out.stdout_lossy().trim().to_string();
            if raw_git_dir.is_empty() {
                return Err(AppError::NotAGitRepo(repo.display().to_string()));
            }
            (raw_git_dir, None)
        };

        let git_dir_path = PathBuf::from(&raw_git_dir);
        let git_dir = if raw_git_dir == "." {
            key.clone()
        } else if git_dir_path.is_absolute() {
            git_dir_path
        } else {
            key.join(git_dir_path)
        };
        let meta = CachedRepoMeta {
            git_dir,
            repo_root,
            expires_at: Instant::now() + REPO_META_TTL,
        };

        let prune_now = Instant::now();
        let mut cache = repo_meta_cache().write().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, entry| entry.expires_at > prune_now);
        cache.insert(key, meta.clone());
        Ok(meta)
    }

    pub async fn resolve_git_dir(repo: &Path) -> AppResult<PathBuf> {
        Ok(Self::resolve_repo_meta(repo).await?.git_dir)
    }

    pub async fn resolve_repo_root(repo: &Path) -> AppResult<PathBuf> {
        Self::resolve_repo_meta(repo)
            .await?
            .repo_root
            .ok_or_else(|| AppError::NotAGitRepo(repo.display().to_string()))
    }

    pub fn invalidate_repo_meta(repo: &Path) {
        let mut cache = repo_meta_cache().write().unwrap_or_else(|e| e.into_inner());
        cache.remove(repo);
        if let Ok(canon) = std::fs::canonicalize(repo) {
            cache.remove(&canon);
        }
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
        if let Some(cache) = REPO_META_CACHE.get() {
            cache.write().unwrap_or_else(|e| e.into_inner()).clear();
        }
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

    #[tokio::test]
    async fn repo_meta_cache_hits_and_invalidates_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        GitRunner::run(repo, &["init", "--quiet"], GitRunOptions::default())
            .await
            .unwrap();

        let d1 = GitRunner::resolve_git_dir(repo).await.unwrap();
        let r1 = GitRunner::resolve_repo_root(repo).await.unwrap();
        assert_eq!(d1, GitRunner::resolve_git_dir(repo).await.unwrap());
        assert_eq!(r1, GitRunner::resolve_repo_root(repo).await.unwrap());

        GitRunner::invalidate_repo_meta(repo);
        assert_eq!(d1, GitRunner::resolve_git_dir(repo).await.unwrap());
    }

    #[tokio::test]
    async fn runner_times_out_and_kills_stalled_process() {
        let dir = tempfile::tempdir().unwrap();
        let err = GitRunner::run(
            dir.path(),
            &["-c", "alias.slow=!sleep 2", "slow"],
            GitRunOptions {
                timeout: Some(Duration::from_millis(80)),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::GitFailed { .. }));
    }

    #[tokio::test]
    async fn repo_meta_cache_skips_non_git_and_handles_bare_repos() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();

        assert!(matches!(
            GitRunner::resolve_git_dir(repo).await,
            Err(AppError::NotAGitRepo(_))
        ));

        GitRunner::run(repo, &["init", "--bare", "--quiet"], GitRunOptions::default())
            .await
            .unwrap();

        let git_dir = GitRunner::resolve_git_dir(repo).await.unwrap();
        let canonical_repo = tokio::fs::canonicalize(repo).await.unwrap();
        assert_eq!(git_dir, canonical_repo);
        assert_eq!(git_dir.to_string_lossy(), canonical_repo.to_string_lossy());
        assert!(matches!(
            GitRunner::resolve_repo_root(repo).await,
            Err(AppError::NotAGitRepo(_))
        ));
    }

    #[test]
    fn default_options_and_read_semaphore_are_bounded() {
        assert_eq!(GitRunOptions::default().timeout, Some(Duration::from_secs(30)));
        let permits = read_semaphore_permits();
        assert!((4..=8).contains(&permits), "unexpected permits: {permits}");
    }
}
