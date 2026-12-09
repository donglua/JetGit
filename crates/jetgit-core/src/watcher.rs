//! 仓库文件监听：双窗口防抖与噪声路径过滤。
//!
//! 三个必须处理的现实问题：
//!
//! 1. **macOS 路径前缀不一致。** `/var` 与 `/private/var` 指向同一位置，
//!    但事件里的路径可能与启动时传入的根路径字面不同，导致相对路径计算失败。
//!    因此启动监听前统一 `canonicalize`。
//! 2. **噪声洪泛。** `.git/objects`、`target`、`node_modules` 在构建或 fetch 时
//!    会产生上万事件，必须过滤，否则状态刷新会被拖垮。
//! 3. **外部 Git 操作感知。** 但 `.git/HEAD`、`.git/index`、`.git/MERGE_HEAD`
//!    必须在放行名单内，否则用户在终端 `checkout` / `commit` / `merge` 后
//!    界面不会刷新。
//!
//! 防抖采用「静默 250ms + 最长等待 1500ms」双窗口：
//! 持续产生事件时最多等 1.5 秒就必须推一批，避免事件风暴把刷新无限推迟。

use notify::{Event, EventKind, RecursiveMode, Watcher};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

/// 静默防抖窗口：无新事件后等待该时长再推送。
pub const DEBOUNCE_QUIET: Duration = Duration::from_millis(250);
/// 最长等待：持续有事件时，最迟每隔该时长推一批。
pub const DEBOUNCE_MAX_WAIT: Duration = Duration::from_millis(1500);
/// 单批变更超过该数量时，调用方可降级为全量刷新。
pub const BULK_CHANGE_THRESHOLD: usize = 300;

/// 一批聚合后的变更。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WatchEventBatch {
    /// 相对仓库根、以 `/` 分隔的路径，已去重并排序。
    pub paths: Vec<String>,
    /// 是否涉及 `.git` 内部状态文件（HEAD / index / MERGE_HEAD 等）。
    pub git_state_changed: bool,
    /// 变更规模是否达到降级全量刷新的阈值。
    pub is_bulk: bool,
}

impl WatchEventBatch {
    pub fn is_empty(&self) -> bool {
        self.paths.is_empty() && !self.git_state_changed
    }
}

/// 仓库监听器。
///
/// 内部持有 `notify` 的 watcher 与接收端；调用 [`Self::next_batch`] 阻塞取批。
/// 丢弃该结构即停止监听。
pub struct RepoWatcher {
    _watcher: notify::RecommendedWatcher,
    rx: Receiver<Event>,
    root: PathBuf,
}

impl RepoWatcher {
    /// 在 `root` 上启动递归监听。
    ///
    /// `root` 会被 `canonicalize`；若路径不存在则返回 IO 错误。
    pub fn new(root: impl AsRef<Path>) -> std::io::Result<Self> {
        let root = std::fs::canonicalize(root.as_ref())?;
        let (tx, rx) = channel::<Event>();

        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                // 接收端被丢弃后 send 会失败，属正常退出。
                let _ = tx.send(event);
            }
        })
        .map_err(std::io::Error::other)?;

        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(std::io::Error::other)?;

        Ok(Self {
            _watcher: watcher,
            rx,
            root,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// 阻塞等待下一批变更；超时返回 `None`。
    ///
    /// 实现双窗口防抖：收到首个有效事件后，等待静默或达到最长等待即返回。
    pub fn next_batch(&self, idle_timeout: Duration) -> Option<WatchEventBatch> {
        let first = match self.rx.recv_timeout(idle_timeout) {
            Ok(event) => event,
            Err(RecvTimeoutError::Timeout) => return None,
            Err(RecvTimeoutError::Disconnected) => return None,
        };

        let mut batch = BatchAccumulator::default();
        batch.push(&first, &self.root);

        let started = Instant::now();
        loop {
            let elapsed = started.elapsed();
            if elapsed >= DEBOUNCE_MAX_WAIT {
                break;
            }
            let remaining = DEBOUNCE_MAX_WAIT.saturating_sub(elapsed);
            let wait = DEBOUNCE_QUIET.min(remaining);

            match self.rx.recv_timeout(wait) {
                Ok(event) => {
                    batch.push(&event, &self.root);
                }
                Err(RecvTimeoutError::Timeout) => {
                    // 静默窗口到期或已达最长等待上限时推送本批。
                    if wait >= DEBOUNCE_QUIET || started.elapsed() >= DEBOUNCE_MAX_WAIT {
                        break;
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }

        let batch = batch.finish();
        if batch.is_empty() {
            None
        } else {
            Some(batch)
        }
    }
}

#[derive(Default)]
struct BatchAccumulator {
    paths: std::collections::BTreeSet<String>,
    git_state_changed: bool,
}

impl BatchAccumulator {
    fn push(&mut self, event: &Event, root: &Path) {
        // 仅关注内容变更；Access 类事件在多数平台无意义且量极大。
        match event.kind {
            EventKind::Access(_) | EventKind::Other => return,
            _ => {}
        }

        for path in &event.paths {
            let rel = match normalize_relative(path, root) {
                Some(rel) => rel,
                None => continue,
            };

            if is_git_state_path(&rel) {
                self.git_state_changed = true;
                continue;
            }
            if is_noise(&rel) {
                continue;
            }
            self.paths.insert(rel);
        }
    }

    fn finish(self) -> WatchEventBatch {
        let is_bulk = self.paths.len() > BULK_CHANGE_THRESHOLD;
        WatchEventBatch {
            paths: self.paths.into_iter().collect(),
            git_state_changed: self.git_state_changed,
            is_bulk,
        }
    }
}

/// 把绝对路径转成相对仓库根、以 `/` 分隔的字符串。
///
/// 路径不在 `root` 下时返回 `None`（例如符号链接逃逸到外部）。
fn normalize_relative(path: &Path, root: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => parts.push(seg.to_string_lossy().into_owned()),
            // 越界或异常分量直接放弃该事件。
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
            Component::CurDir => {}
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

/// `.git` 内部需要「放行感知」的状态文件。
///
/// 这些文件变化意味着外部完成了 checkout / commit / merge / rebase / stash，
/// 界面必须刷新，但又不该走常规文件变更路径。
fn is_git_state_path(rel: &str) -> bool {
    const WATCHED: &[&str] = &[
        ".git/HEAD",
        ".git/index",
        ".git/MERGE_HEAD",
        ".git/CHERRY_PICK_HEAD",
        ".git/REVERT_HEAD",
        ".git/REBASE_HEAD",
        ".git/ORIG_HEAD",
        ".git/FETCH_HEAD",
        ".git/refs",
        ".git/packed-refs",
    ];
    WATCHED
        .iter()
        .any(|p| rel == *p || rel.strip_prefix(p).is_some_and(|rest| rest.starts_with('/')))
}

/// 噪声路径：构建产物、依赖缓存与 `.git` 大对象目录。
fn is_noise(rel: &str) -> bool {
    // `.git` 下除已知状态文件外的内容一律忽略（objects、logs 等量极大）。
    if rel == ".git" || rel.starts_with(".git/") {
        return true;
    }

    const NOISE_DIRS: &[&str] = &[
        "target",
        "node_modules",
        "dist",
        "build",
        ".next",
        ".venv",
        "vendor",
        "__pycache__",
    ];

    for seg in rel.split('/') {
        if NOISE_DIRS.contains(&seg) {
            return true;
        }
    }

    // 编辑器临时文件。
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.ends_with('~')
        || name.ends_with(".swp")
        || name.ends_with(".tmp")
        || name == ".DS_Store"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(p: &str) -> Option<String> {
        normalize_relative(Path::new(p), Path::new("/repo"))
    }

    #[test]
    fn normalizes_relative_paths() {
        assert_eq!(rel("/repo/src/main.rs").as_deref(), Some("src/main.rs"));
        assert_eq!(rel("/repo/文档/说明.md").as_deref(), Some("文档/说明.md"));
        assert_eq!(rel("/repo/a/b/c.txt").as_deref(), Some("a/b/c.txt"));
    }

    #[test]
    fn rejects_paths_outside_root() {
        assert_eq!(rel("/other/place.rs"), None);
        assert_eq!(rel("/repo"), None);
    }

    #[test]
    fn git_state_files_are_flagged() {
        for p in [
            ".git/HEAD",
            ".git/index",
            ".git/MERGE_HEAD",
            ".git/refs/heads/main",
            ".git/packed-refs",
        ] {
            assert!(is_git_state_path(p), "{p} 应被识别为状态文件");
        }
        assert!(!is_git_state_path("src/main.rs"));
        assert!(!is_git_state_path(".git/objects/ab/cdef"));
    }

    #[test]
    fn noise_paths_are_filtered() {
        for p in [
            "target/debug/jetgit",
            "node_modules/react/index.js",
            "dist/bundle.js",
            ".git/objects/ab/cdef",
            ".git/logs/HEAD",
            "src/main.rs.swp",
            "notes.txt~",
            ".DS_Store",
            "build/output.bin",
        ] {
            assert!(is_noise(p), "{p} 应被过滤");
        }

        for p in ["src/main.rs", "README.md", "docs/a.md", "src/target.rs"] {
            assert!(!is_noise(p), "{p} 不应被过滤");
        }
    }

    #[test]
    fn batch_dedups_and_sorts() {
        let root = Path::new("/repo");
        let mut acc = BatchAccumulator::default();

        let ev = Event {
            kind: EventKind::Modify(notify::event::ModifyKind::Any),
            paths: vec![
                PathBuf::from("/repo/b.rs"),
                PathBuf::from("/repo/a.rs"),
                PathBuf::from("/repo/b.rs"),
            ],
            ..Event::default()
        };
        acc.push(&ev, root);

        let batch = acc.finish();
        assert_eq!(batch.paths, vec!["a.rs".to_string(), "b.rs".to_string()]);
        assert!(!batch.git_state_changed);
        assert!(!batch.is_bulk);
    }

    #[test]
    fn access_events_are_ignored() {
        let root = Path::new("/repo");
        let mut acc = BatchAccumulator::default();

        let ev = Event {
            kind: EventKind::Access(notify::event::AccessKind::Read),
            paths: vec![PathBuf::from("/repo/a.rs")],
            ..Event::default()
        };
        acc.push(&ev, root);

        assert!(acc.finish().is_empty());
    }

    #[test]
    fn bulk_threshold_triggers() {
        let root = Path::new("/repo");
        let mut acc = BatchAccumulator::default();

        let ev = Event {
            kind: EventKind::Create(notify::event::CreateKind::File),
            paths: (0..BULK_CHANGE_THRESHOLD + 5)
                .map(|i| PathBuf::from(format!("/repo/f{i}.txt")))
                .collect(),
            ..Event::default()
        };
        acc.push(&ev, root);

        assert!(acc.finish().is_bulk);
    }

    #[test]
    fn git_state_change_is_kept_even_with_noise() {
        let root = Path::new("/repo");
        let mut acc = BatchAccumulator::default();

        let ev = Event {
            kind: EventKind::Modify(notify::event::ModifyKind::Any),
            paths: vec![
                PathBuf::from("/repo/.git/index"),
                PathBuf::from("/repo/target/debug/x"),
            ],
            ..Event::default()
        };
        acc.push(&ev, root);

        let batch = acc.finish();
        assert!(batch.git_state_changed);
        assert!(batch.paths.is_empty(), "噪声不应进入 paths");
    }
}
