use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::error::{AppError, AppResult};
use crate::git::runner::GitRunner;

const WATCHER_CHANNEL_CAPACITY: usize = 1024;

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

pub(crate) fn is_ignored_event_kind(kind: &notify::EventKind) -> bool {
    matches!(kind, notify::EventKind::Access(_))
}

pub(crate) fn noisy(path: &Path, git_dir: &Path) -> bool {
    if path.components().any(|part| {
        matches!(
            part.as_os_str().to_string_lossy().as_ref(),
            "node_modules"
                | "target"
                | "build"
                | "dist"
                | ".gradle"
                | ".idea"
                | ".next"
                | ".turbo"
                | ".pnpm-store"
                | ".venv"
                | "__pycache__"
                | "Pods"
                | "DerivedData"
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

fn enqueue_filtered_event(
    event: notify::Event,
    git_dir: &Path,
    common_git_dir: &Path,
    default_git_dir: &Path,
    sender: &mpsc::Sender<Vec<PathBuf>>,
    overflow: &AtomicBool,
) {
    if is_ignored_event_kind(&event.kind) {
        return;
    }
    let filtered: Vec<PathBuf> = event
        .paths
        .into_iter()
        .filter(|path| {
            !noisy(path, git_dir)
                && !noisy(path, common_git_dir)
                && (git_dir == default_git_dir || !noisy(path, default_git_dir))
        })
        .collect();
    if filtered.is_empty() {
        return;
    }
    if let Err(mpsc::error::TrySendError::Full(_)) = sender.try_send(filtered) {
        overflow.store(true, Ordering::Relaxed);
    }
}

fn flush_pending<F>(
    pending: &mut Vec<PathBuf>,
    task_repo: &Path,
    git_dir: Option<&PathBuf>,
    common_git_dir: Option<&PathBuf>,
    overflow: &AtomicBool,
    callback: &F,
) where
    F: Fn(bool, bool, Vec<String>),
{
    let overflowed = overflow.swap(false, Ordering::AcqRel);
    let mut fs_changed = overflowed;
    let mut git_changed = false;
    let mut changed_paths = HashSet::new();
    for path in pending.drain(..) {
        let is_git = git_dir.is_some_and(|dir| path.starts_with(dir))
            || common_git_dir.is_some_and(|dir| path.starts_with(dir));
        if git_dir.is_some_and(|dir| noisy(&path, dir))
            || common_git_dir.is_some_and(|dir| noisy(&path, dir))
            || (!is_git && noisy(&path, Path::new(".git")))
        {
            continue;
        }
        if is_git {
            git_changed = true;
        } else {
            fs_changed = true;
        }
        if !overflowed {
            let display = path
                .strip_prefix(task_repo)
                .map(|value| value.to_path_buf())
                .unwrap_or_else(|_| {
                    git_dir
                        .and_then(|dir| {
                            path.strip_prefix(dir)
                                .ok()
                                .map(|value| Path::new(".git").join(value))
                        })
                        .or_else(|| {
                            common_git_dir.and_then(|dir| {
                                path.strip_prefix(dir)
                                    .ok()
                                    .map(|value| Path::new(".git").join(value))
                            })
                        })
                        .unwrap_or(path.clone())
                });
            changed_paths.insert(display.to_string_lossy().into_owned());
        }
    }
    if fs_changed || git_changed {
        if fs_changed {
            crate::fs::search::invalidate_file_index_cache(task_repo);
        }
        if git_changed {
            crate::git::log::invalidate_log_cache(task_repo);
        }
        let paths = if overflowed {
            Vec::new()
        } else {
            let mut paths = changed_paths.into_iter().collect::<Vec<_>>();
            paths.sort();
            paths
        };
        callback(fs_changed, git_changed, paths);
    }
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
        let common_git_dir = git_dir
            .as_deref()
            .map(crate::git::log::common_git_dir_from_git_dir);
        let (sender, mut receiver) = mpsc::channel::<Vec<PathBuf>>(WATCHER_CHANNEL_CAPACITY);
        let overflow = Arc::new(AtomicBool::new(false));
        let watch_repo = repo.clone();
        let watch_git_dir = git_dir.clone();
        let watch_common_git_dir = common_git_dir.clone();
        let watch_overflow = Arc::clone(&overflow);
        let watcher = tokio::task::spawn_blocking(move || -> AppResult<RecommendedWatcher> {
            let cb_git_dir = watch_git_dir
                .clone()
                .unwrap_or_else(|| watch_repo.join(".git"));
            let cb_common_git_dir = watch_common_git_dir
                .clone()
                .unwrap_or_else(|| cb_git_dir.clone());
            let cb_default_git_dir = watch_repo.join(".git");
            let mut watcher = RecommendedWatcher::new(
                move |result: notify::Result<notify::Event>| {
                    if let Ok(event) = result {
                        enqueue_filtered_event(
                            event,
                            &cb_git_dir,
                            &cb_common_git_dir,
                            &cb_default_git_dir,
                            &sender,
                            &watch_overflow,
                        );
                    }
                },
                Config::default(),
            )
            .map_err(watcher_error)?;
            watcher
                .watch(&watch_repo, RecursiveMode::Recursive)
                .map_err(watcher_error)?;
            if let Some(ref git_dir) = watch_git_dir {
                let default = watch_repo.join(".git");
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
            if let Some(ref common_git_dir) = watch_common_git_dir {
                let already_watched = watch_git_dir.as_ref() == Some(common_git_dir)
                    || *common_git_dir == watch_repo.join(".git");
                if !already_watched && common_git_dir.exists() {
                    watcher
                        .watch(common_git_dir, RecursiveMode::NonRecursive)
                        .map_err(watcher_error)?;
                    let refs = common_git_dir.join("refs");
                    if refs.exists() {
                        watcher
                            .watch(&refs, RecursiveMode::Recursive)
                            .map_err(watcher_error)?;
                    }
                }
            }
            Ok(watcher)
        })
        .await
        .map_err(|error| AppError::InvalidRequest(format!("File watcher task failed: {error}")))??;
        let (stop_sender, mut stop_receiver) = oneshot::channel();
        let callback = Arc::new(callback);
        let task_repo = repo.clone();
        let task_overflow = overflow;
        let task = tokio::spawn(async move {
            let mut pending = Vec::<PathBuf>::new();
            let mut first_pending_at: Option<tokio::time::Instant> = None;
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
                            None => {
                                flush_pending(
                                    &mut pending,
                                    &task_repo,
                                    git_dir.as_ref(),
                                    common_git_dir.as_ref(),
                                    &task_overflow,
                                    &*callback,
                                );
                                break;
                            }
                        },
                        _ = &mut sleep => {
                            flush_pending(
                                &mut pending,
                                &task_repo,
                                git_dir.as_ref(),
                                common_git_dir.as_ref(),
                                &task_overflow,
                                &*callback,
                            );
                            first_pending_at = None;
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
    use crate::git::runner::GitRunOptions;
    use tempfile::TempDir;

    async fn git(repo: &Path, args: &[&str]) {
        GitRunner::run(repo, args, GitRunOptions::default())
            .await
            .unwrap_or_else(|error| panic!("git {args:?} failed: {error}"));
    }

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

    #[test]
    fn noisy_filters_extended_build_and_cache_dirs() {
        let git_dir = Path::new("/repo/.git");
        for p in [
            "/repo/dist/index.js",
            "/repo/.next/cache/a",
            "/repo/.turbo/log",
            "/repo/.pnpm-store/v3/x",
            "/repo/.venv/lib/a.py",
            "/repo/__pycache__/m.pyc",
            "/repo/Pods/Headers/a.h",
            "/repo/DerivedData/Build/x",
        ] {
            assert!(noisy(Path::new(p), git_dir), "expected noisy: {p}");
        }
        assert!(!noisy(Path::new("/repo/src/main.rs"), git_dir));
    }

    #[test]
    fn ignores_access_event_kinds() {
        assert!(is_ignored_event_kind(&notify::EventKind::Access(
            notify::event::AccessKind::Any
        )));
        assert!(!is_ignored_event_kind(&notify::EventKind::Modify(
            notify::event::ModifyKind::Any
        )));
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

    #[test]
    fn enqueue_filters_noise_and_marks_overflow_when_bounded_channel_full() {
        let git_dir = Path::new("/repo/.git");
        let (sender, mut receiver) = mpsc::channel::<Vec<PathBuf>>(2);
        let overflow = AtomicBool::new(false);

        let access_event = notify::Event::new(notify::EventKind::Access(
            notify::event::AccessKind::Any,
        ))
        .add_path(PathBuf::from("/repo/src/main.rs"));
        enqueue_filtered_event(access_event, git_dir, git_dir, git_dir, &sender, &overflow);
        assert!(receiver.try_recv().is_err());

        let noisy_event = notify::Event::new(notify::EventKind::Modify(
            notify::event::ModifyKind::Any,
        ))
        .add_path(PathBuf::from("/repo/dist/bundle.js"));
        enqueue_filtered_event(noisy_event, git_dir, git_dir, git_dir, &sender, &overflow);
        assert!(receiver.try_recv().is_err());

        for name in ["a.rs", "b.rs", "c.rs"] {
            let ev = notify::Event::new(notify::EventKind::Modify(
                notify::event::ModifyKind::Any,
            ))
            .add_path(PathBuf::from(format!("/repo/src/{name}")));
            enqueue_filtered_event(ev, git_dir, git_dir, git_dir, &sender, &overflow);
        }
        assert!(overflow.load(Ordering::Acquire));
        assert!(receiver.try_recv().is_ok());
        assert!(receiver.try_recv().is_ok());
        assert!(receiver.try_recv().is_err());
    }

    #[test]
    fn flush_pending_emits_full_fs_refresh_with_empty_paths_on_overflow() {
        use std::sync::Mutex;

        let repo = Path::new("/repo");
        let git_dir = PathBuf::from("/repo/.git");
        let overflow = AtomicBool::new(true);
        let mut pending = vec![
            PathBuf::from("/repo/src/a.rs"),
            PathBuf::from("/repo/.git/HEAD"),
        ];
        let emitted = Mutex::new(Vec::new());
        let cb = |fs: bool, git: bool, paths: Vec<String>| {
            emitted.lock().unwrap().push((fs, git, paths));
        };

        flush_pending(
            &mut pending,
            repo,
            Some(&git_dir),
            Some(&git_dir),
            &overflow,
            &cb,
        );
        assert!(!overflow.load(Ordering::Acquire));
        assert!(pending.is_empty());
        assert_eq!(
            *emitted.lock().unwrap(),
            vec![(true, true, Vec::<String>::new())]
        );
    }

    #[tokio::test]
    async fn flush_pending_invalidates_file_index_cache_on_fs_change_and_overflow() {
        let temp = TempDir::new().unwrap();
        let root = tokio::fs::canonicalize(temp.path()).await.unwrap();
        tokio::fs::write(root.join("a.rs"), "fn a() {}\n").await.unwrap();

        let first = crate::fs::search::list_repo_files(&root).await.unwrap();
        assert_eq!(first, vec!["a.rs".to_string()]);

        tokio::fs::write(root.join("b.rs"), "fn b() {}\n").await.unwrap();
        assert_eq!(
            crate::fs::search::list_repo_files(&root).await.unwrap(),
            vec!["a.rs".to_string()]
        );

        let overflow = AtomicBool::new(true);
        let mut pending = Vec::new();
        flush_pending(&mut pending, &root, None, None, &overflow, &|_, _, _| {});

        let refreshed = crate::fs::search::list_repo_files(&root).await.unwrap();
        assert_eq!(refreshed, vec!["a.rs".to_string(), "b.rs".to_string()]);
    }

    #[tokio::test]
    async fn linked_worktree_observes_shared_ref_updates() {
        let temp = TempDir::new().unwrap();
        let main = temp.path().join("main");
        let linked = temp.path().join("linked");
        tokio::fs::create_dir(&main).await.unwrap();
        git(&main, &["init", "--quiet", "-b", "main"]).await;
        git(&main, &["config", "user.name", "JetGit Tests"]).await;
        git(&main, &["config", "user.email", "jetgit@example.invalid"]).await;
        git(&main, &["commit", "--quiet", "--allow-empty", "-m", "root"]).await;
        git(
            &main,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feature",
                linked.to_str().unwrap(),
            ],
        )
        .await;
        assert_eq!(
            crate::git::log::get_log_page(&linked, None, None, None, 0, 10)
                .await
                .unwrap()
                .len(),
            1
        );

        let (sender, mut receiver) = mpsc::unbounded_channel();
        let _watcher = RepoWatcher::watch(&linked, move |fs, git, paths| {
            let _ = sender.send((fs, git, paths));
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        git(
            &main,
            &["commit", "--quiet", "--allow-empty", "-m", "shared-new"],
        )
        .await;

        let event = tokio::time::timeout(Duration::from_secs(8), async {
            while let Some(event) = receiver.recv().await {
                if event.1 {
                    return event;
                }
            }
            panic!("watcher closed before a shared ref event");
        })
        .await
        .expect("timed out waiting for shared ref update");
        assert!(
            !event.0,
            "shared ref update must not be only an fs event: {event:?}"
        );
        let items = crate::git::log::get_log_page(&linked, None, None, None, 0, 10)
            .await
            .unwrap();
        assert_eq!(items[0].subject, "shared-new");
    }
}
