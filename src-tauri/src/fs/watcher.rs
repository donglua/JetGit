use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::error::{AppError, AppResult};
use crate::git::runner::GitRunner;

pub struct RepoWatcher {
    _watcher: RecommendedWatcher,
    stop: Option<oneshot::Sender<()>>,
    _task: JoinHandle<()>,
}

impl Drop for RepoWatcher {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

fn watcher_error(error: notify::Error) -> AppError {
    AppError::InvalidRequest(format!("File watcher error: {error}"))
}

fn noisy(path: &Path, git_dir: &Path) -> bool {
    if path.components().any(|part| {
        matches!(
            part.as_os_str().to_string_lossy().as_ref(),
            "node_modules" | "target" | "build" | ".gradle" | ".idea"
        )
    }) {
        return true;
    }
    if let Ok(relative) = path.strip_prefix(git_dir) {
        if relative.as_os_str().is_empty()
            || relative.starts_with("objects")
            || relative.starts_with("logs")
            || relative.starts_with("hooks")
            || relative.starts_with("info")
            || relative.starts_with("fsmonitor--daemon")
        {
            return true;
        }
        let name = relative.file_name().and_then(|n| n.to_str()).unwrap_or("");
        return name.ends_with(".lock")
            || matches!(
                name,
                "COMMIT_EDITMSG" | "MERGE_MSG" | "SQUASH_MSG" | "gc.pid"
            );
    }
    false
}

impl RepoWatcher {
    pub async fn watch<F>(repo: &Path, callback: F) -> AppResult<Self>
    where
        F: Fn(bool, bool, Vec<String>) + Send + Sync + 'static,
    {
        let repo = tokio::fs::canonicalize(repo).await?;
        let git_dir = match GitRunner::resolve_git_dir(&repo).await {
            Ok(path) => {
                let resolved = if path.is_absolute() {
                    path
                } else {
                    repo.join(path)
                };
                Some(tokio::fs::canonicalize(&resolved).await.unwrap_or(resolved))
            }
            Err(_) => None,
        };
        let (sender, mut receiver) = mpsc::unbounded_channel::<Vec<PathBuf>>();
        let mut watcher = RecommendedWatcher::new(
            move |result: notify::Result<notify::Event>| {
                if let Ok(event) = result {
                    let _ = sender.send(event.paths);
                }
            },
            Config::default(),
        )
        .map_err(watcher_error)?;
        watcher
            .watch(&repo, RecursiveMode::Recursive)
            .map_err(watcher_error)?;
        if let Some(ref git_dir) = git_dir {
            let default = repo.join(".git");
            if *git_dir != default && git_dir.exists() {
                watcher
                    .watch(git_dir, RecursiveMode::NonRecursive)
                    .map_err(watcher_error)?;
                let refs = git_dir.join("refs");
                if refs.exists() {
                    watcher
                        .watch(&refs, RecursiveMode::Recursive)
                        .map_err(watcher_error)?;
                }
            }
        }
        let (stop_sender, mut stop_receiver) = oneshot::channel();
        let callback = Arc::new(callback);
        let task_repo = repo.clone();
        let task = tokio::spawn(async move {
            let mut pending = Vec::<PathBuf>::new();
            let mut first_pending_at: Option<tokio::time::Instant> = None;
            let flush = |pending: &mut Vec<PathBuf>| {
                let mut fs_changed = false;
                let mut git_changed = false;
                let mut changed_paths = HashSet::new();
                for path in pending.drain(..) {
                    let is_git = git_dir.as_ref().is_some_and(|dir| path.starts_with(dir));
                    if git_dir.as_ref().is_some_and(|dir| noisy(&path, dir))
                        || (!is_git && noisy(&path, Path::new(".git")))
                    {
                        continue;
                    }
                    if is_git {
                        git_changed = true;
                    } else {
                        fs_changed = true;
                    }
                    let display = path
                        .strip_prefix(&task_repo)
                        .map(|value| value.to_path_buf())
                        .unwrap_or_else(|_| {
                            git_dir
                                .as_ref()
                                .and_then(|dir| {
                                    path.strip_prefix(dir)
                                        .ok()
                                        .map(|value| Path::new(".git").join(value))
                                })
                                .unwrap_or(path.clone())
                        });
                    changed_paths.insert(display.to_string_lossy().into_owned());
                }
                if fs_changed || git_changed {
                    let mut paths = changed_paths.into_iter().collect::<Vec<_>>();
                    paths.sort();
                    callback(fs_changed, git_changed, paths);
                }
            };
            loop {
                if pending.is_empty() {
                    tokio::select! {
                        _ = &mut stop_receiver => break,
                        event = receiver.recv() => match event {
                            Some(paths) => {
                                pending.extend(paths);
                                first_pending_at = Some(tokio::time::Instant::now());
                            }
                            None => break,
                        },
                    }
                } else {
                    let deadline = first_pending_at
                        .map(|start| start + Duration::from_millis(1000))
                        .unwrap_or_else(tokio::time::Instant::now);
                    let wait = tokio::time::Instant::now() + Duration::from_millis(250);
                    let sleep = tokio::time::sleep_until(wait.min(deadline));
                    tokio::pin!(sleep);
                    tokio::select! {
                        _ = &mut stop_receiver => break,
                        event = receiver.recv() => match event {
                            Some(paths) => pending.extend(paths),
                            None => { flush(&mut pending); break; }
                        },
                        _ = &mut sleep => {
                            flush(&mut pending);
                        }
                    }
                }
            }
        });
        Ok(Self {
            _watcher: watcher,
            stop: Some(stop_sender),
            _task: task,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn ignores_git_objects_and_build_directories() {
        assert!(noisy(
            Path::new("/repo/.git/objects/ab/cd"),
            Path::new("/repo/.git")
        ));
        assert!(noisy(
            Path::new("/repo/.git/index.lock"),
            Path::new("/repo/.git")
        ));
        assert!(noisy(Path::new("/repo/.git"), Path::new("/repo/.git")));
        assert!(!noisy(
            Path::new("/repo/.git/HEAD"),
            Path::new("/repo/.git")
        ));
        assert!(!noisy(
            Path::new("/repo/.git/refs/heads/main"),
            Path::new("/repo/.git")
        ));
        assert!(noisy(
            Path::new("/repo/node_modules/a"),
            Path::new("/repo/.git")
        ));
        assert!(!noisy(Path::new("/repo/src/a.rs"), Path::new("/repo/.git")));
    }

    #[tokio::test]
    async fn emits_debounced_event_on_file_write() {
        let temp = TempDir::new().unwrap();
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let _watcher = RepoWatcher::watch(temp.path(), move |fs, _git, paths| {
            let _ = sender.send((fs, paths));
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        tokio::fs::write(temp.path().join("a.txt"), "changed")
            .await
            .unwrap();
        let event = tokio::time::timeout(Duration::from_secs(5), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(event.0);
        assert!(event.1.iter().any(|path| path == "a.txt"));
    }
}
