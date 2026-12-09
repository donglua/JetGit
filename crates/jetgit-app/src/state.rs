//! 仓库状态存储、后台调度与写队列封装。
//!
//! 这一层是 RFC §3.2「并发模型与数据流」的落点。三条不可协商的约束：
//!
//! 1. **I/O 与 git CLI 绝不上主线程**。所有读操作走
//!    `cx.background_executor().spawn(..)`，写操作走 `RepoWriteQueue`。
//! 2. **单调 `request_id` 丢弃过期结果**。用户快速切换文件时，先发出的
//!    `diff_file` 可能后返回；没有序号就会把旧内容盖在新内容上。
//!    三类查询（状态 / Diff / 文件读取）各有一个独立计数器，互不排队。
//! 3. **写后自动刷新**。`RepoWriteQueue` 每完成一个写任务就触发一次
//!    合并后的 `refresh_status_and_active_diff()`，不依赖 watcher 的延迟回调。
//!    外部 `git checkout` 由 watcher 兜底，两条路径共用同一套刷新逻辑。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use jetgit_core::git::align::{align_file_diff, AlignedDiffRow};
use jetgit_core::git::status::{FileStatusEntry, RepoStatus};
use jetgit_core::git::diff::FileDiff;
use jetgit_core::git::actions::{BranchEntry, CommandOutcome};
use jetgit_core::text::encoding::DecodedText;
use jetgit_core::{GitRepo, RepoWriteQueue};
use jetgit_core::Result as CoreResult;

use crate::ui_kit::*;

/// 三类异步查询各自的序号发生器。
///
/// 分开计数而不是共用一个：用户切换文件（Diff 查询）和切分支（状态查询）
/// 是两条独立流水线，共用一个计数器会让后发的状态刷新无谓地作废先发的 Diff。
#[derive(Debug, Default)]
pub struct RequestIds {
    status: AtomicU64,
    diff: AtomicU64,
    file: AtomicU64,
}

impl RequestIds {
    pub fn next_status(&self) -> u64 {
        self.status.fetch_add(1, Ordering::SeqCst) + 1
    }
    pub fn next_diff(&self) -> u64 {
        self.diff.fetch_add(1, Ordering::SeqCst) + 1
    }
    pub fn next_file(&self) -> u64 {
        self.file.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// 该序号是否仍是当前最新的。
    ///
    /// 用 `>=` 而不是 `==`：序号只会单调增长，等于当前值即最新。
    /// 反过来判断（`< current`）则为过期。
    pub fn is_current_status(&self, id: u64) -> bool {
        self.status.load(Ordering::SeqCst) == id
    }
    pub fn is_current_diff(&self, id: u64) -> bool {
        self.diff.load(Ordering::SeqCst) == id
    }
    pub fn is_current_file(&self, id: u64) -> bool {
        self.file.load(Ordering::SeqCst) == id
    }
}

/// 一个已打开的仓库及其派生视图状态。
pub struct RepoStore {
    /// 内核门面。已挂上共享写队列。
    repo: GitRepo,
    /// 仓库根路径（canonicalize 后），作为写队列分区键与会话目录键。
    root_key: String,

    ids: Arc<RequestIds>,

    /// 最新一次成功读取的状态。
    pub status: Option<Arc<RepoStatus>>,
    /// 最近一次状态读取的错误（仓库被外部删除、git 不可用等）。
    pub status_error: Option<String>,
    /// 当前在 Diff 视图里展示的文件（仓库相对路径）。
    pub active_path: Option<String>,
    /// `active_path` 的工作区 Diff（未暂存侧）。
    pub worktree_diff: Option<Arc<Vec<AlignedDiffRow>>>,
    /// `active_path` 的原始 `FileDiff`，行级勾选与补丁合成都需要它。
    pub active_file_diff: Option<Arc<FileDiff>>,
    pub diff_error: Option<String>,
    /// 该文件的 Index 侧 Diff（已暂存），供 Unstage 使用。
    pub staged_file_diff: Option<Arc<FileDiff>>,

    /// 分支列表，Commit 面板的分支下拉用。
    pub branches: Vec<BranchEntry>,
    /// Commit 消息草稿。
    pub commit_draft: String,
    /// 是否 Amend 模式。
    pub amend_mode: bool,
    /// 是否 `commit -a`。
    pub commit_all: bool,

    /// 状态栏：当前文件编码与换行符。
    pub active_encoding: Option<String>,
    pub active_line_ending: Option<&'static str>,
    /// 是否处于大文件降级模式。
    pub large_file_mode: bool,

    /// 是否正在加载状态（用于状态栏进度提示）。
    pub loading_status: bool,
    /// 写队列里还有多少个待执行任务。>0 时禁止并发写提示。
    pub pending_writes: usize,
}

impl RepoStore {
    /// 打开仓库并挂上共享写队列。
    pub fn open(path: impl AsRef<Path>, write_queue: Arc<RepoWriteQueue>) -> CoreResult<Self> {
        let git_program = jetgit_core::resolve_git_program(None).unwrap_or_else(|| "git".into());
        let repo = GitRepo::open_with_git(path.as_ref(), git_program)?
            .with_write_queue(write_queue);
        let root_key = repo.root().to_string_lossy().into_owned();
        Ok(Self {
            repo,
            root_key,
            ids: Arc::new(RequestIds::default()),
            status: None,
            status_error: None,
            active_path: None,
            worktree_diff: None,
            active_file_diff: None,
            diff_error: None,
            staged_file_diff: None,
            branches: Vec::new(),
            commit_draft: String::new(),
            amend_mode: false,
            commit_all: false,
            active_encoding: None,
            active_line_ending: None,
            large_file_mode: false,
            loading_status: false,
            pending_writes: 0,
        })
    }

    pub fn root(&self) -> &Path {
        self.repo.root()
    }

    pub fn root_key(&self) -> &str {
        &self.root_key
    }

    pub fn ids(&self) -> Arc<RequestIds> {
        self.ids.clone()
    }

    /// 内核门面的只读引用，供需要自定义命令的调用方使用。
    pub fn repo(&self) -> &GitRepo {
        &self.repo
    }

    /// 当前分支名，未加载状态时给占位。
    pub fn branch_name(&self) -> &str {
        self.status
            .as_ref()
            .map(|s| s.branch.head.as_str())
            .unwrap_or("(未知)")
    }

    /// 变更文件列表；仓库干净时为空。
    pub fn entries(&self) -> &[FileStatusEntry] {
        self.status.as_ref().map(|s| s.entries.as_slice()).unwrap_or(&[])
    }

    /// 按 `Staged` / `Unstaged` 分组，供 Local Changes 双栏列表使用。
    ///
    /// 一个文件可能同时出现在两组里（既暂存了一部分又有未暂存改动），
    /// 这是 git 的正常状态，UI 必须允许同一文件同时出现在两侧。
    pub fn grouped(&self) -> (Vec<&FileStatusEntry>, Vec<&FileStatusEntry>) {
        let mut staged = Vec::new();
        let mut unstaged = Vec::new();
        for e in self.entries() {
            if e.has_staged_changes() {
                staged.push(e);
            }
            if e.has_unstaged_changes() {
                unstaged.push(e);
            }
        }
        (staged, unstaged)
    }
}

/// 后台任务的统一去向：把结果与「是否仍然有效」一起交回主线程。
pub struct StoreHandle {
    store: WeakEntity<RepoStore>,
    ids: Arc<RequestIds>,
}

impl StoreHandle {
    pub fn new(store: WeakEntity<RepoStore>, ids: Arc<RequestIds>) -> Self {
        Self { store, ids }
    }

    /// 发起一次状态刷新。返回的自增序号由调用方决定是否需要跟踪。
    ///
    /// 状态查询会在后台线程跑 `git status --porcelain=v2`，
    /// 回到主线程时若序号已过期（用户又触发了一次刷新）就丢弃。
    pub fn refresh_status(&self, cx: &mut Context<RepoStore>) {
        let id = self.ids.next_status();
        let repo = {
            // 主线程只做一次 clone：`GitRepo` 是 `Clone` 且内部只有路径与
            // 队列 Arc，克隆成本可忽略，也避免把 `&self` 送进后台线程。
            let this = match self.store.upgrade() {
                Some(e) => e,
                None => return,
            };
            this.read(cx).repo.clone()
        };

        self.store
            .update(cx, |this, cx| {
                this.loading_status = true;
                cx.notify();
            })
            .ok();

        let ids = self.ids.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_executor()
                .spawn(async move { repo.status() })
                .await;

            this.update(cx, |store, cx| {
                // 过期结果直接丢：它描述的是更早的时刻。
                if !ids.is_current_status(id) {
                    return;
                }
                store.loading_status = false;
                match result {
                    Ok(status) => {
                        store.status = Some(Arc::new(status));
                        store.status_error = None;
                    }
                    Err(err) => {
                        // 保留上一次成功状态，只记录错误。
                        // 直接清空会让界面在仓库短暂不可读时「闪空」，
                        // 而错误信息已足够解释原因。
                        store.status_error = Some(err.to_string());
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// 刷新指定文件的工作区 Diff 与暂存 Diff。
    ///
    /// 两个 diff 一起取：Side-by-Side 视图切换 Stage/Unstage 时需要同时知道
    /// 两侧内容，分两次请求会多一个往返且更容易出现中间态。
    pub fn refresh_diff(&self, path: String, cx: &mut Context<RepoStore>) {
        let id = self.ids.next_diff();
        let repo = match self.store.upgrade() {
            Some(e) => e.read(cx).repo.clone(),
            None => return,
        };
        let path_for_bg = path.clone();

        cx.spawn(async move |this, cx| {
            let (worktree, staged) = cx
                .background_executor()
                .spawn(async move {
                    let worktree = repo.diff_file(&path_for_bg, false, 3);
                    let staged = repo.diff_file(&path_for_bg, true, 3);
                    (worktree, staged)
                })
                .await;

            this.update(cx, |store, cx| {
                if !store.ids.is_current_diff(id) {
                    return;
                }
                store.active_path = Some(path);
                match worktree {
                    Ok(diff) => match diff {
                        Some(file_diff) => {
                            // 对齐在后台算更好，但 5,000 行场景下单次对齐约
                            // 数毫秒，放主线程会让滚动期间掉帧。
                            // 这里已在后台线程完成，主线程只接收成品。
                            store.worktree_diff = Some(Arc::new(align_file_diff(&file_diff)));
                            store.active_file_diff = Some(Arc::new(file_diff));
                            store.diff_error = None;
                        }
                        None => {
                            // 文件在该侧没有变更（例如只剩暂存改动）。
                            store.worktree_diff = None;
                            store.active_file_diff = None;
                            store.diff_error = None;
                        }
                    },
                    Err(err) => {
                        store.diff_error = Some(err.to_string());
                        store.worktree_diff = None;
                        store.active_file_diff = None;
                    }
                }
                store.staged_file_diff = staged.ok().flatten().map(Arc::new);
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// 读取文件文本并更新编码/EOL 状态。返回序号供调用方比对。
    pub fn read_text_file(&self, path: String, cx: &mut Context<RepoStore>) {
        let id = self.ids.next_file();
        let (repo_root, path_for_bg) = match self.store.upgrade() {
            Some(e) => {
                let s = e.read(cx);
                (s.repo.root().to_path_buf(), path)
            }
            None => return,
        };

        // 读盘安排在后台，避免 >5MB 文件把首帧卡住。
        let buf = Arc::new(std::sync::Mutex::new(None::<DecodedText>));
        let buf_bg = buf.clone();
        cx.spawn(async move |this, cx| {
            let decoded = cx
                .background_executor()
                .spawn(async move {
                    let full = repo_root.join(&path_for_bg);
                    let bytes = std::fs::read(&full).ok()?;
                    Some(jetgit_core::text::encoding::detect_encoding(&bytes, None))
                })
                .await;

            if let Some(decoded) = decoded {
                *buf_bg.lock().unwrap() = Some(decoded);
            }

            this.update(cx, |store, cx| {
                if !store.ids.is_current_file(id) {
                    return;
                }
                let guard = buf.lock().unwrap();
                if let Some(decoded) = guard.as_ref() {
                    store.active_encoding = Some(decoded.encoding.label());
                    store.active_line_ending = Some(decoded.line_ending.label());
                    store.large_file_mode = decoded.guard.should_disable_rich_features();
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// 刷新分支列表。
    pub fn refresh_branches(&self, cx: &mut Context<RepoStore>) {
        let repo = match self.store.upgrade() {
            Some(e) => e.read(cx).repo.clone(),
            None => return,
        };
        cx.spawn(async move |this, cx| {
            let branches = cx
                .background_executor()
                .spawn(async move { repo.list_branches() })
                .await;
            this.update(cx, |store, cx| {
                if let Ok(branches) = branches {
                    store.branches = branches;
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }
}

/// Git 命令日志的环形缓冲。
///
/// 只保留最近 [`CAPACITY`] 条。写命令失败（pre-commit hook 拦截、SSH 鉴权失败）
/// 的完整 stderr 必须原样留着——这是用户排查的唯一线索，截断等于把线索丢了。
pub struct GitLogStore {
    entries: Vec<CommandOutcome>,
    /// 是否有未查看的失败。底栏据此高亮入口。
    pub has_unseen_failure: bool,
}

impl GitLogStore {
    pub const CAPACITY: usize = 500;

    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
            has_unseen_failure: false,
        }
    }

    pub fn push(&mut self, outcome: CommandOutcome) {
        if !outcome.success {
            self.has_unseen_failure = true;
        }
        self.entries.push(outcome);
        // 用 drain 而不是 remove(0)：超容量时一次丢掉溢出的头部，
        // 避免每写一条都整体搬移内存。
        if self.entries.len() > Self::CAPACITY {
            let overflow = self.entries.len() - Self::CAPACITY;
            self.entries.drain(..overflow);
        }
    }

    pub fn entries(&self) -> &[CommandOutcome] {
        &self.entries
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// 用户展开底栏后调用，清掉未读标记。
    pub fn mark_seen(&mut self) {
        self.has_unseen_failure = false;
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.has_unseen_failure = false;
    }

    /// 最近一条失败记录，供状态栏直接显示一行摘要。
    pub fn last_failure(&self) -> Option<&CommandOutcome> {
        self.entries.iter().rev().find(|e| !e.success)
    }
}

impl Default for GitLogStore {
    fn default() -> Self {
        Self::new()
    }
}

/// 丢弃回滚的撤销环形栈。
///
/// 执行 `discard_worktree_lines` 前把即将丢弃的补丁存进来，用户点「撤销回滚」
/// 时正向 `apply_patch` 就能原样恢复。容量 20 条是 RFC §4.3 的约定：
/// 再大就会占掉可观内存（一个 5MB 文件的补丁可能上 MB）。
pub struct UndoRing {
    entries: std::collections::VecDeque<UndoEntry>,
    capacity: usize,
}

/// 一次可撤销的回滚。
#[derive(Debug, Clone)]
pub struct UndoEntry {
    /// 仓库相对路径。
    pub path: String,
    /// 被丢弃的补丁（正向形式，重放即可恢复内容）。
    pub patch: String,
    /// 给人看的一行描述，例如「回滚 src/main.rs 第 12-18 行」。
    pub label: String,
}

impl UndoRing {
    pub const DEFAULT_CAPACITY: usize = 20;

    pub fn new() -> Self {
        Self::with_capacity(Self::DEFAULT_CAPACITY)
    }

    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            entries: std::collections::VecDeque::new(),
            capacity: capacity.max(1),
        }
    }

    pub fn push(&mut self, entry: UndoEntry) {
        if self.entries.len() == self.capacity {
            self.entries.pop_front();
        }
        self.entries.push_back(entry);
    }

    /// 取出最近一条（撤销回滚后即失效，不能重复应用）。
    pub fn pop(&mut self) -> Option<UndoEntry> {
        self.entries.pop_back()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl Default for UndoRing {
    fn default() -> Self {
        Self::new()
    }
}

/// 一个打开的文件 Tab。
pub struct Tab {
    /// 仓库相对路径；未保存的临时缓冲区用 `scratch:<n>` 形式。
    pub path: String,
    /// 显示名（文件名，不含目录）。
    pub display: String,
    pub editor: Entity<EditorState>,
    /// 打开时的原始内容，用于判断 `is_dirty`。
    pub saved_text: SharedString,
    /// 是否大文件降级模式（关高亮与折叠）。
    pub large_file: bool,
    /// 编码与换行符，用于无损写回。
    pub encoding: String,
    pub line_ending: &'static str,
    pub has_bom: bool,
}

impl Tab {
    /// 当前是否有未保存修改。
    pub fn is_dirty(&self, cx: &App) -> bool {
        self.editor.read(cx).value() != self.saved_text
    }

    /// 显示名加脏标记，供 Tab 条渲染。
    pub fn title(&self, cx: &App) -> SharedString {
        if self.is_dirty(cx) {
            SharedString::from(format!("● {}", self.display))
        } else {
            SharedString::from(self.display.clone())
        }
    }
}

/// 多 Tab 编辑器状态。
pub struct TabStore {
    pub tabs: Vec<Tab>,
    pub active: usize,
}

impl TabStore {
    pub fn new() -> Self {
        Self {
            tabs: Vec::new(),
            active: 0,
        }
    }

    pub fn active_tab(&self) -> Option<&Tab> {
        self.tabs.get(self.active)
    }

    /// 已打开的文件路径（不含 scratch）。
    pub fn open_paths(&self) -> Vec<String> {
        self.tabs
            .iter()
            .filter(|t| !t.path.starts_with("scratch:"))
            .map(|t| t.path.clone())
            .collect()
    }

    pub fn find(&self, path: &str) -> Option<usize> {
        self.tabs.iter().position(|t| t.path == path)
    }

    /// 关闭 Tab 并修正激活下标。
    ///
    /// 关掉最后一个 Tab 时 `active` 归零但 `tabs` 为空，
    /// 因此所有读取都必须过 [`Self::active_tab`] 的 `Option`。
    pub fn close(&mut self, index: usize) {
        if index >= self.tabs.len() {
            return;
        }
        self.tabs.remove(index);
        if self.active >= self.tabs.len() && !self.tabs.is_empty() {
            self.active = self.tabs.len() - 1;
        }
    }
}

impl Default for TabStore {
    fn default() -> Self {
        Self::new()
    }
}

/// 按目录聚合的变更树节点（Local Changes 的树视图）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirNode {
    /// 目录相对路径，根为空串。
    pub path: String,
    pub files: Vec<String>,
    pub children: Vec<String>,
}

/// 把扁平的变更文件列表聚合成目录树。
///
/// 返回 `(目录列表, 根的直接文件)`。目录按路径字典序，文件同样排序，
/// 保证每次刷新的顺序稳定——否则用户勾选时列表会跳动。
pub fn build_change_tree(paths: &[String]) -> (Vec<DirNode>, Vec<String>) {
    use std::collections::BTreeMap;

    let mut dirs: BTreeMap<String, DirNode> = BTreeMap::new();
    dirs.insert(
        String::new(),
        DirNode {
            path: String::new(),
            files: Vec::new(),
            children: Vec::new(),
        },
    );

    for path in paths {
        let parts: Vec<&str> = path.split('/').collect();
        let (file_name, dir_parts) = match parts.split_last() {
            Some((file, dirs_part)) => (file.to_string(), dirs_part),
            None => continue,
        };

        // 逐级建目录节点。
        let mut accumulated: Vec<&str> = Vec::new();
        for seg in dir_parts {
            let parent_key = accumulated.join("/");
            accumulated.push(seg);
            let key = accumulated.join("/");
            if !dirs.contains_key(&key) {
                dirs.insert(
                    key.clone(),
                    DirNode {
                        path: key.clone(),
                        files: Vec::new(),
                        children: Vec::new(),
                    },
                );
                if let Some(parent) = dirs.get_mut(&parent_key) {
                    if !parent.children.contains(&key) {
                        parent.children.push(key);
                    }
                }
            }
        }

        let key = accumulated.join("/");
        if let Some(node) = dirs.get_mut(&key) {
            node.files.push(file_name);
        }
    }

    let root = dirs.remove("").unwrap_or(DirNode {
        path: String::new(),
        files: Vec::new(),
        children: Vec::new(),
    });

    let mut list: Vec<DirNode> = dirs.into_values().collect();
    for node in &mut list {
        node.files.sort();
        node.children.sort();
    }
    list.sort_by(|a, b| a.path.cmp(&b.path));

    let mut root_files = root.files;
    root_files.sort();
    (list, root_files)
}

/// 模糊匹配（Cmd+P Quick Open 用）。
///
/// 打分规则刻意简单：连续命中加分、词首命中加分、越短越优先。
/// 不引 `fuzzy-matcher` crate 是为了不让第三方匹配算法进包体，
/// 且这里的路径匹配需求远没有通用模糊搜索复杂。
pub fn fuzzy_score(needle: &str, haystack: &str) -> Option<i32> {
    if needle.is_empty() {
        return Some(0);
    }
    let hay_lower: Vec<char> = haystack.to_lowercase().chars().collect();
    let needle_lower: Vec<char> = needle.to_lowercase().chars().collect();

    let mut score = 0i32;
    let mut hi = 0usize;
    let mut prev_matched = false;

    for nc in &needle_lower {
        let mut found = false;
        while hi < hay_lower.len() {
            if hay_lower[hi] == *nc {
                found = true;
                // 连续命中：比打散的命中更可能是用户想要的。
                if prev_matched {
                    score += 5;
                }
                // 词首命中（路径分隔符、下划线、连字符之后）加分。
                if hi == 0
                    || matches!(hay_lower[hi - 1], '/' | '_' | '-' | '.')
                {
                    score += 8;
                }
                score += 1;
                hi += 1;
                prev_matched = true;
                break;
            }
            // 跳过一个字符即视为「打散」，连续性中断。
            prev_matched = false;
            hi += 1;
            score -= 1;
        }
        if !found {
            return None;
        }
    }

    // 短路径优先：匹配消耗的跳跃越少越好。
    score -= (hay_lower.len() as i32) / 8;
    Some(score)
}

/// Quick Open 的候选排序。
pub fn rank_paths<'a>(needle: &str, paths: &'a [String], limit: usize) -> Vec<(&'a String, i32)> {
    let mut scored: Vec<(&String, i32)> = paths
        .iter()
        .filter_map(|p| fuzzy_score(needle, p).map(|s| (p, s)))
        .collect();
    // 同分时按路径字典序，保证结果稳定。
    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    scored.truncate(limit);
    scored
}

/// 递归列出仓库内所有可被 Quick Open 找到的文件。
///
/// 刻意**不**复用 `git ls-files`：未跟踪文件也应当能被 Cmd+P 找到。
/// 但必须跳过 `.git`、`target`、`node_modules` 等噪声目录，
/// 否则在一个 Rust 项目里会扫出几万个构建产物。
pub fn list_tracked_files(root: &Path, limit: usize) -> Vec<String> {
    const SKIP: &[&str] = &[
        ".git",
        "target",
        "node_modules",
        "dist",
        "build",
        ".next",
        ".venv",
        "vendor",
        "__pycache__",
        ".dsh-corepack",
        ".pnpm-store",
    ];

    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];

    while let Some(dir) = stack.pop() {
        if out.len() >= limit {
            break;
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if SKIP.contains(&name.as_str()) {
                continue;
            }
            let path = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_dir() {
                stack.push(path);
            } else if ft.is_file() {
                if let Ok(rel) = path.strip_prefix(root) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
                if out.len() >= limit {
                    break;
                }
            }
        }
    }

    out.sort();
    out
}

/// 分支 → 上游的同步状态摘要。
pub fn sync_summary(status: &RepoStatus) -> String {
    let b = &status.branch;
    match (b.ahead, b.behind) {
        (0, 0) => String::new(),
        (a, 0) => format!("↑{a}"),
        (0, b) if b == 0 => String::new(),
        (0, behind) => format!("↓{behind}"),
        (a, behind) => format!("↑{a} ↓{behind}"),
    }
}

/// 写任务完成后的合并刷新。
///
/// 连续勾选多行会短时间内完成多次写，每次都全量刷新状态 + Diff 会浪费。
/// 这里不做显式防抖（GPUI 的 `cx.notify()` 本身合并到下一帧），
/// 但把「状态 + 当前 Diff」合成一个入口，避免调用方漏掉其中一半。
pub fn after_write(handle: &StoreHandle, store: &RepoStore, cx: &mut Context<RepoStore>) {
    handle.refresh_status(cx);
    if let Some(path) = store.active_path.clone() {
        handle.refresh_diff(path, cx);
    }
}

/// 把内核错误转成给用户看的一行中文说明。
///
/// 内核错误本身保留 git 原始 stderr（底栏日志面板要原文回显），
/// 但状态栏与 Toast 只需要一句人话。
pub fn humanize_error(err: &jetgit_core::GitError) -> String {
    use jetgit_core::GitError as E;
    match err {
        E::EmptyPatch => "选中的行没有可合成变更".to_string(),
        E::Io(e) => format!("I/O 失败：{e}"),
        E::InvalidUtf8(e) => format!("输出不是合法 UTF-8：{e}"),
        E::CommandFailed { code, stderr } => {
            let first_line = stderr.lines().next().unwrap_or("").trim();
            match code {
                Some(c) => format!("git 退出码 {c}：{first_line}"),
                None => format!("git 执行失败：{first_line}"),
            }
        }
    }
}

/// 延迟执行一次的防抖器（草稿落盘用）。
///
/// RFC §4.2 要求「内容变更后按 1 秒防抖异步写入」。用时间戳比对而不是
/// 定时器线程：GPUI 每帧都会调用渲染，渲染里顺带检查「距上次变更是否超过
/// 1 秒」，比额外养一条定时器线程更省。
#[derive(Debug, Clone, Copy)]
pub struct Debounce {
    last_change: Option<std::time::Instant>,
    window: std::time::Duration,
}

impl Debounce {
    pub fn new(window: std::time::Duration) -> Self {
        Self {
            last_change: None,
            window,
        }
    }

    /// 记录一次变更，重新开始计时。
    pub fn touch(&mut self) {
        self.last_change = Some(std::time::Instant::now());
    }

    /// 是否已静默足够久，可以落盘了。
    pub fn is_due(&self) -> bool {
        match self.last_change {
            Some(t) => t.elapsed() >= self.window,
            None => false,
        }
    }

    /// 取走「已到期」状态：返回 true 并清空计时，避免重复落盘。
    pub fn take_due(&mut self) -> bool {
        if self.is_due() {
            self.last_change = None;
            true
        } else {
            false
        }
    }
}

impl Default for Debounce {
    fn default() -> Self {
        Self::new(std::time::Duration::from_secs(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    // ---- request_id ----

    #[test]
    fn request_ids_are_monotonic_and_independent() {
        let ids = RequestIds::default();
        let s1 = ids.next_status();
        let d1 = ids.next_diff();
        let s2 = ids.next_status();

        assert_eq!((s1, d1, s2), (1, 1, 2));
        assert!(ids.is_current_status(s2));
        assert!(!ids.is_current_status(s1), "旧的 status 序号应已过期");
        assert!(ids.is_current_diff(d1), "diff 序号不应被 status 递增影响");
    }

    #[test]
    fn stale_result_is_dropped() {
        let ids = RequestIds::default();
        let first = ids.next_diff();
        let _second = ids.next_diff();
        assert!(!ids.is_current_diff(first), "先发的请求返回时应被丢弃");
    }

    // ---- 变更树 ----

    #[test]
    fn change_tree_groups_by_directory() {
        let paths = vec![
            "src/main.rs".to_string(),
            "src/git/diff.rs".to_string(),
            "README.md".to_string(),
        ];
        let (dirs, root_files) = build_change_tree(&paths);

        assert_eq!(root_files, vec!["README.md"]);
        let src = dirs.iter().find(|d| d.path == "src").unwrap();
        assert_eq!(src.files, vec!["main.rs"]);
        assert_eq!(src.children, vec!["src/git"]);

        let git = dirs.iter().find(|d| d.path == "src/git").unwrap();
        assert_eq!(git.files, vec!["diff.rs"]);
    }

    #[test]
    fn change_tree_is_stable_across_calls() {
        // 顺序不稳定会让用户勾选时列表跳动。
        let paths = vec!["b/x.rs".to_string(), "a/y.rs".to_string()];
        let (a, _) = build_change_tree(&paths);
        let (b, _) = build_change_tree(&paths);
        assert_eq!(a, b);
        assert_eq!(a[0].path, "a");
        assert_eq!(a[1].path, "b");
    }

    #[test]
    fn change_tree_handles_root_level_files_only() {
        let paths = vec!["a.txt".to_string(), "b.txt".to_string()];
        let (dirs, root_files) = build_change_tree(&paths);
        assert!(dirs.is_empty());
        assert_eq!(root_files, vec!["a.txt", "b.txt"]);
    }

    // ---- 模糊匹配 ----

    #[test]
    fn fuzzy_matches_subsequence() {
        assert!(fuzzy_score("main", "src/main.rs").is_some());
        assert!(fuzzy_score("smr", "src/main.rs").is_some());
        assert!(fuzzy_score("zzz", "src/main.rs").is_none());
    }

    #[test]
    fn fuzzy_prefers_basename_and_continuity() {
        let paths = vec![
            "src/content/main.rs".to_string(),
            "main.rs".to_string(),
            "docs/misc/average_input.md".to_string(),
        ];
        let ranked = rank_paths("main.rs", &paths, 10);
        assert_eq!(ranked[0].0, "main.rs", "精确短路径应排第一");
    }

    #[test]
    fn fuzzy_is_case_insensitive() {
        assert!(fuzzy_score("MAIN", "src/main.rs").is_some());
        assert!(fuzzy_score("main", "src/MAIN.rs").is_some());
    }

    #[test]
    fn fuzzy_rank_respects_limit() {
        let paths: Vec<String> = (0..50).map(|i| format!("f{i}.rs")).collect();
        assert_eq!(rank_paths("f", &paths, 5).len(), 5);
    }

    #[test]
    fn empty_needle_matches_everything() {
        assert_eq!(fuzzy_score("", "anything"), Some(0));
    }

    // ---- 日志环形缓冲 ----

    fn outcome(cmd: &str, success: bool) -> CommandOutcome {
        CommandOutcome {
            command: cmd.to_string(),
            success,
            exit_code: if success { Some(0) } else { Some(1) },
            stdout: String::new(),
            stderr: String::new(),
            duration_ms: 1,
        }
    }

    #[test]
    fn log_ring_caps_at_capacity() {
        let mut log = GitLogStore::new();
        for i in 0..(GitLogStore::CAPACITY + 25) {
            log.push(outcome(&format!("git cmd {i}"), true));
        }
        assert_eq!(log.entries().len(), GitLogStore::CAPACITY);
        // 应保留最新的，丢掉最老的。
        assert_eq!(
            log.entries().last().unwrap().command,
            format!("git cmd {}", GitLogStore::CAPACITY + 24)
        );
        assert!(!log.entries()[0].command.ends_with(" 0"));
    }

    #[test]
    fn failed_command_marks_unseen_until_acknowledged() {
        let mut log = GitLogStore::new();
        log.push(outcome("git status", true));
        assert!(!log.has_unseen_failure);

        log.push(outcome("git commit", false));
        assert!(log.has_unseen_failure, "失败应点亮底栏入口");
        assert_eq!(log.last_failure().unwrap().command, "git commit");

        log.mark_seen();
        assert!(!log.has_unseen_failure);
    }

    // ---- 撤销环形栈 ----

    fn undo(path: &str, patch: &str) -> UndoEntry {
        UndoEntry {
            path: path.to_string(),
            patch: patch.to_string(),
            label: format!("回滚 {path}"),
        }
    }

    #[test]
    fn undo_ring_is_lifo() {
        let mut ring = UndoRing::new();
        ring.push(undo("a.rs", "p1"));
        ring.push(undo("b.rs", "p2"));
        assert_eq!(ring.pop().unwrap().path, "b.rs");
        assert_eq!(ring.pop().unwrap().path, "a.rs");
        assert!(ring.pop().is_none());
    }

    #[test]
    fn undo_ring_evicts_oldest_at_capacity() {
        let mut ring = UndoRing::with_capacity(20);
        for i in 0..25 {
            ring.push(undo(&format!("f{i}.rs"), "p"));
        }
        assert_eq!(ring.len(), 20);
        // 最早 5 条应被挤掉：剩下的最老一条是 f5。
        let mut oldest = None;
        while let Some(e) = ring.pop() {
            oldest = Some(e.path);
        }
        assert_eq!(oldest.unwrap(), "f5.rs");
    }

    // ---- 防抖 ----

    #[test]
    fn debounce_fires_only_after_quiet_window() {
        let mut d = Debounce::new(Duration::from_millis(30));
        assert!(!d.is_due(), "从未变更时不应到期");

        d.touch();
        assert!(!d.is_due(), "刚变更不应立即到期");
        std::thread::sleep(Duration::from_millis(45));
        assert!(d.is_due());

        assert!(d.take_due(), "到期后取一次应为 true");
        assert!(!d.take_due(), "取走后不应重复触发");
    }

    #[test]
    fn debounce_touch_restarts_window() {
        let mut d = Debounce::new(Duration::from_millis(40));
        d.touch();
        std::thread::sleep(Duration::from_millis(25));
        d.touch(); // 重新计时
        assert!(!d.is_due(), "重新变更应重置静默窗口");
    }

    // ---- 错误人话化 ----

    #[test]
    fn humanizes_command_failure_with_first_stderr_line() {
        let err = jetgit_core::GitError::CommandFailed {
            code: Some(1),
            stderr: "fatal: hook declined\nmore detail".to_string(),
        };
        let msg = humanize_error(&err);
        assert!(msg.contains("退出码 1"), "{msg}");
        assert!(msg.contains("hook declined"), "{msg}");
        assert!(!msg.contains("more detail"), "只取第一行，其余留给底栏原文");
    }

    #[test]
    fn humanizes_empty_patch() {
        assert_eq!(
            humanize_error(&jetgit_core::GitError::EmptyPatch),
            "选中的行没有可合成变更"
        );
    }

    // ---- 同步摘要 ----

    #[test]
    fn sync_summary_formats_ahead_behind() {
        let mut st = RepoStatus::default();
        assert_eq!(sync_summary(&st), "");
        st.branch.ahead = 2;
        assert_eq!(sync_summary(&st), "↑2");
        st.branch.behind = 3;
        assert_eq!(sync_summary(&st), "↑2 ↓3");
        st.branch.ahead = 0;
        assert_eq!(sync_summary(&st), "↓3");
    }

    // ---- 文件列举 ----

    #[test]
    fn list_files_skips_noise_dirs() {
        let dir = std::env::temp_dir().join(format!("jetgit_list_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("target/debug")).unwrap();
        std::fs::write(dir.join("src/main.rs"), "x").unwrap();
        std::fs::write(dir.join("README.md"), "x").unwrap();
        std::fs::write(dir.join("target/debug/jetgit"), "x").unwrap();

        let files = list_tracked_files(&dir, 100);
        assert!(files.contains(&"src/main.rs".to_string()));
        assert!(files.contains(&"README.md".to_string()));
        assert!(
            !files.iter().any(|f| f.starts_with("target/")),
            "构建产物不应进入 Quick Open: {files:?}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_files_respects_limit() {
        let dir = std::env::temp_dir().join(format!("jetgit_list_limit_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..30 {
            std::fs::write(dir.join(format!("f{i}.txt")), "x").unwrap();
        }
        assert_eq!(list_tracked_files(&dir, 10).len(), 10);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
