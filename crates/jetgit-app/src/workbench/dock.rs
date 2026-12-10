//! 工作台 Dock 装配：三栏布局（左：文件/变更，中：主区，下：Git 日志底栏）。
//!
//! 装配顺序固定：先建 `DockArea`，再依次 `set_dock(Left)` / `set_center` /
//! `set_dock(Bottom)`。`DockArea::set_dock` 会保留被替换 dock 的尺寸与开关
//! 状态，因此用户拖动过的栏宽在重新装配后不会丢。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use jetgit_core::session::{SessionSnapshot, SessionStore};
use jetgit_core::RepoWatcher;

use crate::platform::menus::app_actions::*;
use crate::state::{RepoEvent, RepoStore, StoreHandle};
use crate::ui_kit::prelude::*;
use crate::ui_kit::theme;
use crate::views::{DiffEvent, EditableDiff, GitGraphEvent, GitGraphView, MergeView, MergeViewEvent};
use crate::window_manager::{snapshot_tabs, ExitFlush};
use crate::workbench::bottom_bar::BottomBar;
use crate::workbench::changes::{ChangesEvent, ChangesPanel};
use crate::workbench::file_tree::{FileTreeEvent, FileTreePanel};
use crate::workbench::quick_open::{QuickOpen as QuickOpenModal, QuickOpenEvent};
use crate::workbench::stash::{StashEvent, StashPanel};
use crate::workbench::status_bar::{StatusBar, StatusBarEvent};
use crate::workbench::tabs::{TabHost, TabHostEvent};

/// 左侧栏宽度（逻辑像素）。Darcula 的默认观感约 240，够放两级目录。
pub const LEFT_DOCK_WIDTH: Pixels = px(240.);
/// 底栏默认高度。Git 命令日志一行约 20px，8 行是「一眼能看出是 hook 挂了」的量。
pub const BOTTOM_DOCK_HEIGHT: Pixels = px(160.);
/// 拓扑图每页提交条数。
///
/// 500 条实测滚动流畅；再大则首次分配与泳道计算的耗时会进入用户可感知区间。
pub const HISTORY_PAGE_SIZE: usize = 500;

/// 工作台向上层入口发出的全局应用事件（开新仓、退出）。
#[derive(Debug, Clone)]
pub enum WorkbenchEvent {
    OpenRepo(PathBuf),
    QuitApp,
}

impl EventEmitter<WorkbenchEvent> for Workbench {}

/// 工作台根视图。
///
/// 它是整个窗口的内容根：上方 `DockArea`，下方 `StatusBar`，顶层按需叠加 `QuickOpen`。
/// 状态栏放在 `DockArea` 之外而不是作为一个 dock，是因为它必须永远可见——
/// 分支、编码、EOL、ahead/behind 这些信息在任何布局下都不能被折叠掉。
pub struct Workbench {
    pub dock_area: Entity<DockArea>,
    pub status_bar: Entity<StatusBar>,
    /// 共享的仓库状态。所有面板持同一个 `Entity`，写后刷新只需通知一次。
    pub repo_store: Entity<RepoStore>,
    pub left_panel: Entity<FileTreePanel>,
    pub changes_panel: Entity<ChangesPanel>,
    pub bottom_bar: Entity<BottomBar>,
    pub tab_host: Entity<TabHost>,
    pub diff_view: Entity<EditableDiff>,
    pub graph_view: Entity<GitGraphView>,
    pub merge_view: Entity<MergeView>,
    pub stash_panel: Entity<StashPanel>,
    pub quick_open: Entity<QuickOpenModal>,
    pub focus: FocusHandle,
    /// 底栏是否展开。
    pub bottom_open: bool,
    /// 上一次同步给 `EditableDiff` 的代数，防止重复刷新清空选区。
    last_diff_gen: u64,
    last_viewing_staged: bool,
    /// 上一次同步给拓扑图的历史代数。
    last_history_gen: u64,
    /// 上一次同步给拓扑图的提交文件列表代数。
    last_commit_diffs_gen: u64,
    /// 上一次同步给 Diff 预览的 Stash 差异代数。
    last_stash_diff_gen: u64,
    /// 上一次同步给合并解决器的代数。
    last_merge_gen: u64,
    /// 上一次同步给编辑器 Blame 栏的代数。
    last_blame_gen: u64,
    /// 当前请求的历史总条数（分页累加）。
    history_limit: usize,
    /// 当前仓库的文件监听停止开关（切仓/销毁时置 true 释放 FSEvents/inotify）。
    watcher_stop: Option<Arc<AtomicBool>>,
}

impl Drop for Workbench {
    fn drop(&mut self) {
        if let Some(stop) = self.watcher_stop.take() {
            stop.store(true, Ordering::SeqCst);
        }
    }
}

impl Workbench {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        // `DockSkin::dock_area` 一次性建好带皮肤的 DockArea 与它的设置句柄。
        let (dock_area, skin) = DockSkin::dock_area("jetgit-dock", Some(1), window, cx);
        // Auto：单面板 tab group 画朴素标题，多面板才画完整 Tab 条。
        // 三栏里每栏只有一两个面板，画完整 Tab 条会白占高度。
        skin.set_panel_style(PanelStyle::Auto, cx);

        // 跨面板共享的仓库状态在本函数之外注入（`main.rs` 先构造再传）。
        // 这里用一个「未打开仓库」的占位，由 `attach_repo` 替换。
        let repo_store = cx.new(|_| RepoStore::placeholder());

        let left_panel = cx.new(|cx| FileTreePanel::new(repo_store.clone(), cx));
        let changes_panel = cx.new(|cx| ChangesPanel::with_window(repo_store.clone(), window, cx));
        let bottom_bar = cx.new(BottomBar::new);
        let tab_host = cx.new(|cx| TabHost::new(repo_store.clone(), window, cx));
        let diff_view = cx.new(EditableDiff::with_context);
        let graph_view = cx.new(|cx| GitGraphView::with_window(window, cx));
        let merge_view = cx.new(MergeView::with_context);
        let stash_panel = cx.new(|cx| StashPanel::with_window(repo_store.clone(), window, cx));
        let status_bar = cx.new(|_cx| StatusBar::new(repo_store.clone()));
        let quick_open = cx.new(|cx| QuickOpenModal::with_window(window, cx));

        let mut workbench = Self {
            dock_area: dock_area.clone(),
            status_bar,
            repo_store,
            left_panel: left_panel.clone(),
            changes_panel: changes_panel.clone(),
            bottom_bar: bottom_bar.clone(),
            tab_host: tab_host.clone(),
            diff_view: diff_view.clone(),
            graph_view: graph_view.clone(),
            merge_view: merge_view.clone(),
            stash_panel: stash_panel.clone(),
            quick_open,
            focus: cx.focus_handle(),
            bottom_open: true,
            last_diff_gen: 0,
            last_viewing_staged: false,
            last_history_gen: 0,
            last_commit_diffs_gen: 0,
            last_stash_diff_gen: 0,
            last_merge_gen: 0,
            last_blame_gen: 0,
            history_limit: HISTORY_PAGE_SIZE,
            watcher_stop: None,
        };

        workbench.install_layout(
            window,
            cx,
            &left_panel,
            &changes_panel,
            &bottom_bar,
            &tab_host,
            &diff_view,
            &graph_view,
            &merge_view,
            &stash_panel,
        );
        workbench.bind_subscriptions(window, cx);

        workbench
    }

    fn bind_subscriptions(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // 监听 RepoStore 状态变化：同步 EditableDiff 与窗口标题。
        let repo_store_for_obs = self.repo_store.clone();
        cx.observe_in(&repo_store_for_obs, window, |this, store, window, cx| {
            let (diff_gen, viewing_staged, path, rows, file_diff, branch, root) = {
                let s = store.read(cx);
                let (rows, file_diff) = if s.viewing_staged {
                    (s.staged_diff.clone(), s.staged_file_diff.clone())
                } else {
                    (s.worktree_diff.clone(), s.active_file_diff.clone())
                };
                (
                    s.diff_generation,
                    s.viewing_staged,
                    s.active_path.clone(),
                    rows,
                    file_diff,
                    s.branch_name().to_string(),
                    s.root_key().to_string(),
                )
            };

            if !root.is_empty() {
                window.set_window_title(&format!("JetGit — {root} ({branch})"));
            }

            if diff_gen != this.last_diff_gen || viewing_staged != this.last_viewing_staged {
                this.last_diff_gen = diff_gen;
                this.last_viewing_staged = viewing_staged;
                this.diff_view.update(cx, |diff, cx| {
                    let p = path.unwrap_or_default();
                    let r = rows.unwrap_or_else(|| Arc::new(Vec::new()));
                    diff.read_only = false;
                    diff.viewing_staged = viewing_staged;
                    diff.load(p, r, file_diff);
                    cx.notify();
                });
            }

            // 历史、提交文件、Stash 预览、冲突文件与 Blame 仅在 generation 变化时按需同步，
            // 避免每帧重复 clone 大数据或覆盖用户选择。
            let (history_gen, commit_diffs_gen, stash_diff_gen, merge_gen, blame_gen) = {
                let s = store.read(cx);
                (
                    s.history_generation,
                    s.commit_diffs_generation,
                    s.stash_diff_generation,
                    s.merge_generation,
                    s.blame_generation,
                )
            };

            if history_gen != this.last_history_gen {
                this.last_history_gen = history_gen;
                let history_page = store.read(cx).history_page.clone();
                let graph = this.graph_view.clone();
                graph.update(cx, |view, cx| {
                    view.load_page(history_page);
                    cx.notify();
                });
            }

            if commit_diffs_gen != this.last_commit_diffs_gen {
                this.last_commit_diffs_gen = commit_diffs_gen;
                let commit_diffs = store.read(cx).commit_diffs.to_vec();
                let graph = this.graph_view.clone();
                graph.update(cx, |view, cx| {
                    view.load_commit_diffs(commit_diffs, cx);
                    cx.notify();
                });
            }

            if stash_diff_gen != this.last_stash_diff_gen {
                this.last_stash_diff_gen = stash_diff_gen;
                let stash_diffs = store.read(cx).stash_diffs.clone();
                let (preview_path, preview_rows, preview_file_diff) =
                    build_stash_preview(&stash_diffs);
                this.diff_view.update(cx, |diff, cx| {
                    diff.read_only = true;
                    diff.viewing_staged = false;
                    diff.load(preview_path, Arc::new(preview_rows), preview_file_diff);
                    cx.notify();
                });
            }

            if merge_gen != this.last_merge_gen {
                this.last_merge_gen = merge_gen;
                let merge_file = store.read(cx).merge_file.clone();
                let merge = this.merge_view.clone();
                merge.update(cx, |view, cx| {
                    match merge_file {
                        Some(file) => {
                            let same = view.file.as_ref().is_some_and(|f| f.path == file.path);
                            if !same {
                                view.load(file);
                            } else {
                                view.saving = false;
                            }
                        }
                        None => view.clear(),
                    }
                    cx.notify();
                });
            }

            if blame_gen != this.last_blame_gen {
                this.last_blame_gen = blame_gen;
                let (blame_path, blame_lines) = {
                    let s = store.read(cx);
                    (s.blame_path.clone(), s.blame_lines.to_vec())
                };
                if this.tab_host.read(cx).active_path() == blame_path {
                    this.tab_host.update(cx, |host, cx| {
                        host.set_blame_lines(blame_lines, cx);
                    });
                }
            }
        })
        .detach();

        // 监听 RepoStore 命令日志与 Toast 事件。
        let repo_store = self.repo_store.clone();
        cx.subscribe(&repo_store, |this, _, event: &RepoEvent, cx| match event {
            RepoEvent::CommandFinished(outcome) => {
                let outcome = outcome.clone();
                let mut failure_summary = None;
                this.bottom_bar.update(cx, |bar, cx| {
                    bar.record(outcome, cx);
                    if bar.log.has_unseen_failure {
                        failure_summary = bar.log.last_failure().map(|f| {
                            format!(
                                "命令失败：{} (点击查看)",
                                f.command
                            )
                        });
                    }
                });
                if let Some(summary) = failure_summary {
                    this.status_bar.update(cx, |sb, cx| {
                        sb.last_failure = Some(summary);
                        cx.notify();
                    });
                }
            }
            RepoEvent::MergeFailed(err) => {
                let err = err.clone();
                this.merge_view.update(cx, |m, cx| {
                    m.fail_saving(err);
                    cx.notify();
                });
            }
            RepoEvent::Toast(msg) => {
                let msg = msg.clone();
                this.status_bar.update(cx, |sb, cx| {
                    sb.toast = Some(msg);
                    cx.notify();
                });
            }
        })
        .detach();

        // 监听 ChangesPanel 交互事件。
        let changes = self.changes_panel.clone();
        cx.subscribe_in(&changes, window, |this, _, event: &ChangesEvent, window, cx| {
            let store_entity = this.repo_store.clone();
            match event.clone() {
                ChangesEvent::OpenDiff {
                    path,
                    staged,
                    is_untracked,
                } => {
                    let handle = store_entity.update(cx, |s, _| {
                        s.viewing_staged = staged;
                        if is_untracked && !staged {
                            s.pending_writes += 1;
                        }
                        StoreHandle::from_store(s)
                    });
                    if is_untracked && !staged {
                        store_entity.update(cx, |_, cx| {
                            handle.prepare_untracked_diff(path, cx);
                        });
                    } else {
                        store_entity.update(cx, |_, cx| {
                            handle.refresh_diff(path, cx);
                        });
                    }
                    let diff_id = PanelId::from(this.diff_view.entity_id());
                    this.dock_area.update(cx, |area, cx| {
                        area.select_panel(diff_id, window, cx);
                    });
                }
                ChangesEvent::OpenMerge { path } => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |_, cx| {
                        handle.load_merge_file(path, cx);
                    });
                    let merge_id = PanelId::from(this.merge_view.entity_id());
                    this.dock_area.update(cx, |area, cx| {
                        area.select_panel(merge_id, window, cx);
                    });
                }
                ChangesEvent::StagePaths(paths) => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.stage_files(paths, cx);
                    });
                }
                ChangesEvent::UnstagePaths(paths) => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.unstage_files(paths, cx);
                    });
                }
                ChangesEvent::DiscardFile { path, is_untracked } => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.discard_file(path, is_untracked, cx);
                    });
                }
                ChangesEvent::Commit {
                    message,
                    amend,
                    all,
                } => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.commit(message, amend, all, cx);
                    });
                    // 提交发起后同步清空输入框（若失败用户可从日志回看；成功由 RepoStore 清 draft）。
                    this.changes_panel.update(cx, |panel, cx| {
                        panel.set_message("", window, cx);
                        panel.amend = false;
                    });
                }
                ChangesEvent::Push => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.push(false, cx);
                    });
                }
                ChangesEvent::Pull => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.pull(false, cx);
                    });
                }
                ChangesEvent::Fetch => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.fetch(cx);
                    });
                }
                ChangesEvent::SwitchBranch(name) => {
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.switch_branch(name, false, cx);
                    });
                }
                ChangesEvent::MessageDraftChanged(draft) => {
                    store_entity.update(cx, |s, _| {
                        s.commit_draft = draft;
                    });
                }
            }
        })
        .detach();

        // 监听 EditableDiff 交互事件。
        let diff_view = self.diff_view.clone();
        cx.subscribe(&diff_view, |this, _, event: &DiffEvent, cx| {
            let store_entity = this.repo_store.clone();
            let handle = StoreHandle::from_store(store_entity.read(cx));
            match event.clone() {
                DiffEvent::StageLines {
                    path,
                    old_lines,
                    new_lines,
                } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.stage_lines(path, old_lines, new_lines, cx);
                    });
                }
                DiffEvent::UnstageLines {
                    path,
                    old_lines,
                    new_lines,
                } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.unstage_lines(path, old_lines, new_lines, cx);
                    });
                }
                DiffEvent::DiscardLines {
                    path,
                    old_lines,
                    new_lines,
                    label,
                } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.discard_lines(path, old_lines, new_lines, label, cx);
                    });
                }
                DiffEvent::StageHunk { path, hunk_index } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.stage_hunk(path, hunk_index, cx);
                    });
                }
                DiffEvent::UnstageHunk { path, hunk_index } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.unstage_hunk(path, hunk_index, cx);
                    });
                }
                DiffEvent::DiscardHunk { path, hunk_index } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.discard_hunk(path, hunk_index, cx);
                    });
                }
                DiffEvent::ToggleStagedSide => {
                    store_entity.update(cx, |s, cx| {
                        s.viewing_staged = !s.viewing_staged;
                        cx.notify();
                    });
                }
                DiffEvent::BeginRightEdit { path } => {
                    // 读工作区原文作为编辑初值。
                    //
                    // 注意两个约束：
                    // 1. 仓库根必须在**进入 async 块之前**取出来 —— 在后台
                    //    线程里读 `Entity` 会要求 `Read` 不在 `Send` 边界外，
                    //    编译器会直接拒绝（`Weak<AppCell>` 不是 `Send`）。
                    // 2. 编辑器实体不在这里创建：订阅回调拿不到 `&mut Window`。
                    //    `EditableDiff::render` 会在发现「处于编辑态但没有
                    //    编辑器实体」时补建一个，那时窗口上下文是现成的。
                    let Some(root) = store_entity.read(cx).root().map(|p| p.to_path_buf()) else {
                        return;
                    };
                    let path_bg = path.clone();
                    cx.spawn(async move |weak_this, cx| {
                        let decoded = cx
                            .background_executor()
                            .spawn(async move {
                                std::fs::read(root.join(&path_bg)).ok().map(|bytes| {
                                    let d = jetgit_core::text::encoding::detect_encoding(&bytes, None);
                                    (d.text, d.encoding, d.line_ending, d.has_bom)
                                })
                            })
                            .await;
                        let Some((text, encoding, line_ending, has_bom)) = decoded else {
                            return;
                        };
                        let _ = weak_this.update(cx, |wb, cx| {
                            wb.diff_view.update(cx, |diff, cx| {
                                // 用户可能在读盘期间切走了文件。
                                if diff.path == path {
                                    diff.set_edit_meta(encoding, line_ending, has_bom);
                                    diff.enter_edit_mode(text);
                                }
                                cx.notify();
                            });
                        });
                    })
                    .detach();
                }
                DiffEvent::RecomputeLiveDiff { path, content } => {
                    // 纯读重算，不进写队列：用户打字时每 200ms 触发一次，
                    // 若排队会与真正的写操作互相阻塞。
                    store_entity.update(cx, |_, cx| {
                        handle.recompute_live_diff(path, content, cx);
                    });
                }
                DiffEvent::SaveRightEdit {
                    path,
                    content,
                    encoding,
                    line_ending,
                    has_bom,
                } => {
                    this.diff_view.update(cx, |diff, cx| {
                        diff.exit_edit_mode();
                        cx.notify();
                    });
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.save_worktree_text(path, content, encoding, line_ending, has_bom, cx);
                    });
                }
            }
        })
        .detach();

        // 监听 FileTreePanel 打开文件事件。
        let tree = self.left_panel.clone();
        cx.subscribe_in(&tree, window, |this, _, event: &FileTreeEvent, window, cx| {
            let FileTreeEvent::OpenFile(path) = event;
            this.open_editor_path(path.clone(), window, cx);
        })
        .detach();

        // 监听 QuickOpen 确认事件。
        let qo = self.quick_open.clone();
        cx.subscribe_in(&qo, window, |this, _, event: &QuickOpenEvent, window, cx| {
            match event {
                QuickOpenEvent::OpenFile(path) => {
                    this.open_editor_path(path.clone(), window, cx);
                }
                QuickOpenEvent::Dismiss => {
                    cx.notify();
                }
            }
        })
        .detach();

        // 监听 TabHost 激活标签页变化 -> 同步状态栏编码/EOL。
        let tabs = self.tab_host.clone();
        cx.subscribe(&tabs, |this, _, event: &TabHostEvent, cx| match event {
            TabHostEvent::ActiveTabChanged {
                encoding,
                line_ending,
                large_file,
                ..
            } => {
                let enc = encoding.clone();
                let eol = *line_ending;
                let lf = *large_file;
                this.repo_store.update(cx, |s, cx| {
                    s.active_encoding = enc;
                    s.active_line_ending = eol;
                    s.large_file_mode = lf;
                    cx.notify();
                });
            }
            TabHostEvent::BlameNeeded(path) => {
                let path = path.clone();
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |_, cx| {
                    handle.load_blame(path, cx);
                });
            }
            TabHostEvent::Toast(msg) => {
                let msg = msg.clone();
                this.status_bar.update(cx, |sb, cx| {
                    sb.toast = Some(msg);
                    cx.notify();
                });
            }
        })
        .detach();

        // 监听拓扑图：选中提交 → 拉 commit_diffs；加载更多 → 追加一页。
        let graph = self.graph_view.clone();
        cx.subscribe(&graph, |this, _, event: &GitGraphEvent, cx| match event {
            GitGraphEvent::SelectCommit(oid) => {
                let oid = oid.clone();
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |_, cx| {
                    handle.load_commit_diffs(oid, cx);
                });
            }
            GitGraphEvent::LoadMore => {
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                this.history_limit = this.history_limit.saturating_add(HISTORY_PAGE_SIZE);
                let (skip, filter) = {
                    let g = this.graph_view.read(cx);
                    (g.page.rows.len(), g.file_filter().map(str::to_string))
                };
                let limit = HISTORY_PAGE_SIZE;
                store_entity.update(cx, |_, cx| match filter {
                    Some(path) => handle.load_file_history(path, skip, limit, true, cx),
                    None => handle.load_history_page(skip, limit, true, cx),
                });
            }
        })
        .detach();

        // 监听合并视图：解决完成 → 写回并 git add；二进制 → 二选一。
        let merge = self.merge_view.clone();
        cx.subscribe(&merge, |this, _, event: &MergeViewEvent, cx| {
            let store_entity = this.repo_store.clone();
            let handle = StoreHandle::from_store(store_entity.read(cx));
            match event.clone() {
                MergeViewEvent::Resolve { path, content } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.resolve_merge_file(path, content, cx);
                    });
                }
                MergeViewEvent::ResolveBinary { path, accept_ours } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.resolve_binary_merge(path, accept_ours, cx);
                    });
                }
            }
        })
        .detach();

        // 监听 Stash 面板。
        let stash = self.stash_panel.clone();
        cx.subscribe_in(&stash, window, |this, _, event: &StashEvent, window, cx| {
            let store_entity = this.repo_store.clone();
            let handle = StoreHandle::from_store(store_entity.read(cx));
            match event.clone() {
                StashEvent::Refresh => {
                    store_entity.update(cx, |_, cx| handle.refresh_stashes(cx));
                }
                StashEvent::Create {
                    message,
                    include_untracked,
                } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.create_stash(message, include_untracked, cx);
                    });
                }
                StashEvent::Preview(index) => {
                    store_entity.update(cx, |_, cx| handle.load_stash_diff(index, cx));
                    let diff_id = PanelId::from(this.diff_view.entity_id());
                    this.dock_area.update(cx, |area, cx| {
                        area.select_panel(diff_id, window, cx);
                    });
                }
                StashEvent::Apply { index, pop } => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.apply_stash(index, pop, cx);
                    });
                }
                StashEvent::Drop(index) => {
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.drop_stash(index, cx);
                    });
                }
            }
        })
        .detach();

        // 监听 StatusBar 点击事件。
        let sb = self.status_bar.clone();
        cx.subscribe_in(&sb, window, |this, _, event: &StatusBarEvent, window, cx| {
            match event {
                StatusBarEvent::OpenBottomBar => {
                    if !this.bottom_open {
                        this.toggle_bottom(window, cx);
                    }
                    this.bottom_bar.update(cx, |bar, cx| bar.mark_seen(cx));
                    this.status_bar.update(cx, |sb, cx| {
                        sb.last_failure = None;
                        cx.notify();
                    });
                }
                StatusBarEvent::UndoDiscard => {
                    this.perform_undo_discard(cx);
                }
                StatusBarEvent::ToggleLineEnding => {
                    this.tab_host.update(cx, |host, cx| {
                        host.toggle_active_eol(cx);
                    });
                }
                StatusBarEvent::ReopenEncoding(choice) => {
                    let choice = choice.clone();
                    this.tab_host.update(cx, |host, cx| {
                        host.reopen_active_encoding(choice, window, cx);
                    });
                }
                StatusBarEvent::ConvertEncoding(choice) => {
                    let choice = choice.clone();
                    this.tab_host.update(cx, |host, cx| {
                        host.convert_active_encoding(choice, cx);
                    });
                }
            }
        })
        .detach();
    }

    /// 异步打开文件并切到编辑器面板。
    pub fn open_editor_path(&mut self, path: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.repo_store.read(cx).root().map(|p| p.to_path_buf()) else {
            return;
        };
        self.tab_host.update(cx, |host, cx| {
            host.open_path_in_window(path, root, true, window, cx);
        });
        let tab_id = PanelId::from(this_tab_id(&self.tab_host));
        self.dock_area.update(cx, |area, cx| {
            area.select_panel(tab_id, window, cx);
        });
    }

    /// 打开拓扑图并确保历史已加载。
    pub fn open_git_graph(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.graph_view.update(cx, |view, cx| {
            view.set_file_filter(None);
            cx.notify();
        });
        let store_entity = self.repo_store.clone();
        let handle = StoreHandle::from_store(store_entity.read(cx));
        store_entity.update(cx, |_, cx| {
            handle.load_history_page(0, HISTORY_PAGE_SIZE, false, cx);
            handle.refresh_stashes(cx);
        });
        let graph_id = PanelId::from(self.graph_view.entity_id());
        self.dock_area.update(cx, |area, cx| {
            area.select_panel(graph_id, window, cx);
        });
    }

    fn perform_undo_discard(&mut self, cx: &mut Context<Self>) {
        let entry = self.repo_store.update(cx, |s, _| s.undo_ring.pop());
        let Some(entry) = entry else {
            return;
        };
        let handle = StoreHandle::from_store(self.repo_store.read(cx));
        self.repo_store.update(cx, |s, cx| {
            s.pending_writes += 1;
            handle.undo_discard(entry, cx);
        });
    }

    /// 装配三栏。拆出来是为了让 `attach_repo` 重建布局时复用。
    #[allow(clippy::too_many_arguments)]
    fn install_layout(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        left_panel: &Entity<FileTreePanel>,
        changes_panel: &Entity<ChangesPanel>,
        bottom_bar: &Entity<BottomBar>,
        tab_host: &Entity<TabHost>,
        diff_view: &Entity<EditableDiff>,
        graph_view: &Entity<GitGraphView>,
        merge_view: &Entity<MergeView>,
        stash_panel: &Entity<StashPanel>,
    ) {
        self.dock_area.update(cx, |area, cx| {
            // 左栏：变更列表 / 文件树 / Stash 同组，用 Tab 切换——
            // 三者都是「按路径找东西」，共享同一栏比占三栏更省地方。
            area.set_dock(
                DockPlacement::Left,
                DockLayout::tabs()
                    .panel(changes_panel.clone())
                    .panel(left_panel.clone())
                    .panel(stash_panel.clone())
                    .active_index(0),
                window,
                cx,
            );
            area.set_dock_size(DockPlacement::Left, LEFT_DOCK_WIDTH, window, cx);

            // 中栏：Diff / 编辑器 / 拓扑图 / 合并解决器共享中心 Dock，
            // 按用户操作自动切到对应面板。
            area.set_center(
                DockLayout::tabs()
                    .panel(diff_view.clone())
                    .panel(tab_host.clone())
                    .panel(graph_view.clone())
                    .panel(merge_view.clone())
                    .active_index(0),
                window,
                cx,
            );

            // 底栏：只读 Git 命令日志。
            area.set_dock(
                DockPlacement::Bottom,
                DockLayout::tabs().panel(bottom_bar.clone()),
                window,
                cx,
            );
            area.set_dock_size(DockPlacement::Bottom, BOTTOM_DOCK_HEIGHT, window, cx);
        });
    }

    /// 绑定一个真实仓库并触发首轮刷新与文件监听。
    ///
    /// 换仓库时面板不重建，只换共享状态——重建会丢掉用户的栏宽调整。
    ///
    /// **顺序很重要：先做一次 `update` 把状态装进去，再在它外面单独发起
    /// 刷新。** 若把刷新塞进同一个 `update` 闭包内，闭包里的
    /// `StoreHandle::refresh_*` 又会 `update` 同一个实体，触发 GPUI 的
    /// `cannot update X while it is already being updated`（实测 abort）。
    pub fn attach_repo(
        &mut self,
        store: RepoStore,
        session_store: Arc<SessionStore>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(old_stop) = self.watcher_stop.take() {
            old_stop.store(true, Ordering::SeqCst);
        }

        let path = store.active_path.clone();
        let repo_handle = store.repo().cloned();
        let ids = store.ids();
        let branch = store.branch_name().to_string();
        let root = store.root_key().to_string();
        let root_path = store.root().map(|p| p.to_path_buf());

        // 切仓库前重置各视图增量同步游标，避免新仓库代数为 0 时被旧游标跳过。
        self.last_diff_gen = 0;
        self.last_viewing_staged = false;
        self.last_history_gen = 0;
        self.last_commit_diffs_gen = 0;
        self.last_stash_diff_gen = 0;
        self.last_merge_gen = 0;
        self.last_blame_gen = 0;

        // 第 1 步：装状态，并顺带置「加载中」标记。
        self.repo_store.update(cx, |slot, cx| {
            slot.replace_with(store);
            slot.loading_status = true;
            cx.notify();
        });

        if let Some(ref r) = root_path {
            let r_clone = r.clone();
            self.tab_host.update(cx, |host, _| {
                host.bind_session(r_clone, session_store);
            });
            self.start_watcher(r.clone(), cx);
        }

        // 第 2 步：发起首轮刷新。`update` 已返回，实体不再处于 updated 状态，
        // 因此这里再 `update` 一次是安全的（refresh_* 内部只在 spawn 里写）。
        let store_entity = self.repo_store.clone();
        store_entity.update(cx, |_, cx| {
            let handle = StoreHandle::new(ids, repo_handle);
            handle.refresh_status(cx);
            handle.refresh_branches(cx);
            handle.refresh_stashes(cx);
            if let Some(p) = path {
                handle.refresh_diff(p, cx);
            }
        });

        // 窗口标题带上仓库名，多窗口时靠它区分。
        let title = format!("JetGit — {} ({})", root, branch);
        window.set_window_title(&title);
    }

    /// 启动后台 `RepoWatcher` 循环：外部 `git checkout` / 文件改动 500ms 内触发增量刷新。
    fn start_watcher(&mut self, root: PathBuf, cx: &mut Context<Self>) {
        let stop = Arc::new(AtomicBool::new(false));
        self.watcher_stop = Some(stop.clone());

        cx.spawn(async move |this, cx| {
            let watcher_res = cx
                .background_executor()
                .spawn(async move { RepoWatcher::new(&root) })
                .await;
            let Ok(mut watcher) = watcher_res else {
                return;
            };

            while !stop.load(Ordering::SeqCst) {
                let batch = cx
                    .background_executor()
                    .spawn({
                        let rx_stop = stop.clone();
                        // 在后台阻塞等待一小批事件；退出时最多 250ms 退出。
                        let ptr = &watcher as *const RepoWatcher as usize;
                        async move {
                            if rx_stop.load(Ordering::SeqCst) {
                                return None;
                            }
                            // SAFETY: `watcher` 在当前 async fn 栈帧内独占且串行 `.await`，
                            // 同一时刻没有其它并发引用访问它。
                            let w = unsafe { &*(ptr as *const RepoWatcher) };
                            w.next_batch(Duration::from_millis(250))
                        }
                    })
                    .await;

                if stop.load(Ordering::SeqCst) {
                    break;
                }
                if let Some(b) = batch {
                    let needs_refresh = b.git_state_changed || !b.paths.is_empty() || b.is_bulk;
                    if needs_refresh {
                        let _ = this.update(cx, |wb, cx| {
                            let store_entity = wb.repo_store.clone();
                            let handle = StoreHandle::from_store(store_entity.read(cx));
                            store_entity.update(cx, |s, cx| {
                                handle.refresh_status(cx);
                                handle.refresh_branches(cx);
                                if let Some(p) = s.active_path.clone() {
                                    handle.refresh_diff(p, cx);
                                }
                            });
                            if b.is_bulk || !b.paths.is_empty() {
                                if let Some(root) = store_entity.read(cx).root().map(|p| p.to_path_buf()) {
                                    wb.left_panel.update(cx, |tree, cx| {
                                        tree.load_files_async(root, cx);
                                    });
                                }
                            }
                        });
                    }
                }
            }
            watcher.shutdown();
        })
        .detach();
    }

    /// 恢复上次会话的 Tab 与 Commit 草稿。
    pub fn restore_tabs(
        &mut self,
        snapshot: SessionSnapshot,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !snapshot.commit_draft.is_empty() {
            let draft = snapshot.commit_draft.clone();
            self.repo_store.update(cx, |s, _| {
                s.commit_draft = draft.clone();
            });
            self.changes_panel.update(cx, |panel, cx| {
                panel.set_message(&draft, window, cx);
            });
        }

        let root = match self.repo_store.read(cx).root().map(|p| p.to_path_buf()) {
            Some(r) => r,
            None => return,
        };

        let active_idx = snapshot.active_index.unwrap_or(0);
        let session_store = self
            .tab_host
            .read(cx)
            .session_store_handle();

        for (i, tab) in snapshot.tabs.into_iter().enumerate() {
            // 草稿缓冲区（`scratch:*`）没有磁盘文件，只能从 SessionStore
            // 的 drafts 里恢复内容。旧实现直接 `continue` 跳过，于是用户
            // 上次没保存的草稿在重启后整体消失。
            if crate::workbench::tabs::is_scratch_path(&tab.path) {
                let content = session_store
                    .as_ref()
                    .and_then(|store| store.load_draft(&root.to_string_lossy(), &tab.path))
                    .unwrap_or_default();
                let path = tab.path.clone();
                self.tab_host.update(cx, |host, cx| {
                    host.open_scratch_with_content(path, content, window, cx);
                    if i == active_idx {
                        host.activate(host.tabs.tabs.len().saturating_sub(1), cx);
                    }
                });
                continue;
            }
            let path = tab.path.clone();
            let root_clone = root.clone();
            self.tab_host.update(cx, |host, cx| {
                host.open_path_in_window(path, root_clone, i == active_idx, window, cx);
            });
        }
    }

    /// 退出前同步采集会话快照与脏缓冲，供 `ExitFlush` 落盘。
    pub fn flush_session(&self, store: &SessionStore, cx: &App) -> Vec<String> {
        let (root_key, commit_draft) = {
            let s = self.repo_store.read(cx);
            (s.root_key().to_string(), s.commit_draft.clone())
        };
        if root_key.is_empty() {
            return Vec::new();
        }
        let data = self.tab_host.read(cx).collect_exit_data(cx);
        let snapshot = snapshot_tabs(&data.tabs, data.active, commit_draft, |_| (1, 1, 0.0));
        ExitFlush {
            store,
            repo_root: &root_key,
            snapshot,
            drafts: data.drafts,
        }
        .run()
    }

    /// 切换底栏开关（Cmd+J 等）。
    pub fn toggle_bottom(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.dock_area.update(cx, |area, cx| {
            area.toggle_dock(DockPlacement::Bottom, window, cx);
        });
        self.bottom_open = !self.bottom_open;
        if self.bottom_open {
            self.bottom_bar.update(cx, |bar, cx| bar.mark_seen(cx));
            self.status_bar.update(cx, |sb, cx| {
                sb.last_failure = None;
                cx.notify();
            });
        }
        cx.notify();
    }
}

fn this_tab_id(tab_host: &Entity<TabHost>) -> EntityId {
    tab_host.entity_id()
}

// ---------------------------------------------------------------------------
// 面板的可停靠实现
// ---------------------------------------------------------------------------
//
// 所有停靠面板实现同一组 trait：`EventEmitter<PanelEvent>` + `Focusable` +
// `BasePanel` + `Panel`。

macro_rules! dockable_panel_impls {
    ($ty:ty, $name:literal, $title:literal) => {
        impl EventEmitter<PanelEvent> for $ty {}

        impl Focusable for $ty {
            fn focus_handle(&self, _: &App) -> FocusHandle {
                self.focus.clone()
            }
        }

        impl BasePanel for $ty {
            fn panel_name(&self) -> &'static str {
                $name
            }
        }

        impl Panel for $ty {
            fn title(
                &mut self,
                _window: &mut Window,
                _cx: &mut Context<Self>,
            ) -> impl IntoElement {
                $title
            }
        }
    };
}

dockable_panel_impls!(ChangesPanel, "jetgit-changes", "变更");
dockable_panel_impls!(FileTreePanel, "jetgit-file-tree", "文件");
dockable_panel_impls!(TabHost, "jetgit-tab-host", "编辑器");
dockable_panel_impls!(BottomBar, "jetgit-git-log", "Git 日志");

/// 三个新面板的 `focus` 都是 `Option<FocusHandle>`（便于无窗口单测），
/// 因此不能套上面那个宏 —— 宏假定 `focus: FocusHandle`。
/// 手写一遍这组 trait 只多十几行，换回的是「视图逻辑可以脱离 GPUI 测试」。
macro_rules! optional_focus_panel_impls {
    ($ty:ty, $name:literal, $title:literal) => {
        impl EventEmitter<PanelEvent> for $ty {}

        impl Focusable for $ty {
            fn focus_handle(&self, cx: &App) -> FocusHandle {
                self.focus.clone().unwrap_or_else(|| cx.focus_handle())
            }
        }

        impl BasePanel for $ty {
            fn panel_name(&self) -> &'static str {
                $name
            }
        }

        impl Panel for $ty {
            fn title(
                &mut self,
                _window: &mut Window,
                _cx: &mut Context<Self>,
            ) -> impl IntoElement {
                $title
            }
        }
    };
}

optional_focus_panel_impls!(GitGraphView, "jetgit-git-graph", "拓扑图");
optional_focus_panel_impls!(MergeView, "jetgit-merge", "冲突解决");
optional_focus_panel_impls!(StashPanel, "jetgit-stash", "Stash");

impl EventEmitter<PanelEvent> for EditableDiff {}

impl Focusable for EditableDiff {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.focus.clone().unwrap_or_else(|| cx.focus_handle())
    }
}

impl BasePanel for EditableDiff {
    fn panel_name(&self) -> &'static str {
        "jetgit-diff"
    }
}

impl Panel for EditableDiff {
    fn title(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        "Diff"
    }
}

impl Focusable for Workbench {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for Workbench {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let colors = theme::colors(cx);
        let qo_open = self.quick_open.read(cx).open;

        let mut root = div()
            .track_focus(&self.focus)
            .flex()
            .flex_col()
            .size_full()
            .relative()
            .bg(colors.editor_bg)
            // ---- 全局 Action 分发 ----
            .on_action(cx.listener(|this, _: &QuickOpen, window, cx| {
                let candidates = {
                    let tree = this.left_panel.read(cx);
                    if tree.loaded {
                        tree.all_files.clone()
                    } else if let Some(root) = this.repo_store.read(cx).root() {
                        crate::state::list_tracked_files(root, 20_000)
                    } else {
                        Vec::new()
                    }
                };
                this.quick_open.update(cx, |qo, cx| {
                    if qo.open {
                        qo.hide();
                        cx.notify();
                    } else {
                        qo.show_and_focus(candidates, window, cx);
                    }
                });
                cx.notify();
            }))
            .on_action(cx.listener(|_this, _: &OpenRepo, _window, cx| {
                let rx = cx.prompt_for_paths(PathPromptOptions {
                    files: false,
                    directories: true,
                    multiple: false,
                    prompt: Some(SharedString::from("选择 Git 仓库目录")),
                });
                cx.spawn(async move |this, cx| {
                    if let Ok(Ok(Some(paths))) = rx.await {
                        if let Some(dir) = paths.into_iter().next() {
                            let _ = this.update(cx, |_, cx| {
                                cx.emit(WorkbenchEvent::OpenRepo(dir));
                            });
                        }
                    }
                })
                .detach();
            }))
            .on_action(cx.listener(|this, _: &SaveFile, _window, cx| {
                this.tab_host.update(cx, |host, cx| {
                    host.save_active(cx);
                });
            }))
            .on_action(cx.listener(|this, _: &CloseTab, _window, cx| {
                this.tab_host.update(cx, |host, cx| {
                    host.close_active(cx);
                });
            }))
            .on_action(cx.listener(|_, _: &QuitApp, _window, cx| {
                cx.emit(WorkbenchEvent::QuitApp);
            }))
            .on_action(cx.listener(|this, _: &RefreshStatus, _window, cx| {
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |s, cx| {
                    s.loading_status = true;
                    handle.refresh_status(cx);
                    handle.refresh_branches(cx);
                    if let Some(p) = s.active_path.clone() {
                        handle.refresh_diff(p, cx);
                    }
                    cx.notify();
                });
            }))
            .on_action(cx.listener(|this, _: &Commit, _window, cx| {
                this.changes_panel.update(cx, |panel, cx| {
                    panel.try_commit(cx);
                });
            }))
            .on_action(cx.listener(|this, _: &ToggleAmend, _window, cx| {
                this.changes_panel.update(cx, |panel, cx| {
                    panel.toggle_amend(cx);
                });
            }))
            .on_action(cx.listener(|this, _: &Push, _window, cx| {
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |s, cx| {
                    s.pending_writes += 1;
                    handle.push(false, cx);
                });
            }))
            .on_action(cx.listener(|this, _: &Pull, _window, cx| {
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |s, cx| {
                    s.pending_writes += 1;
                    handle.pull(false, cx);
                });
            }))
            .on_action(cx.listener(|this, _: &Fetch, _window, cx| {
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |s, cx| {
                    s.pending_writes += 1;
                    handle.fetch(cx);
                });
            }))
            .on_action(cx.listener(|this, _: &StageSelectedLines, _window, cx| {
                let (path, old_lines, new_lines, viewing_staged) = {
                    let d = this.diff_view.read(cx);
                    (
                        d.path.clone(),
                        d.selection.old_lines.clone(),
                        d.selection.new_lines.clone(),
                        d.viewing_staged,
                    )
                };
                if !viewing_staged && !path.is_empty() && (!old_lines.is_empty() || !new_lines.is_empty()) {
                    let store_entity = this.repo_store.clone();
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.stage_lines(path, old_lines, new_lines, cx);
                    });
                }
            }))
            .on_action(cx.listener(|this, _: &UnstageSelectedLines, _window, cx| {
                let (path, old_lines, new_lines, viewing_staged) = {
                    let d = this.diff_view.read(cx);
                    (
                        d.path.clone(),
                        d.selection.old_lines.clone(),
                        d.selection.new_lines.clone(),
                        d.viewing_staged,
                    )
                };
                if viewing_staged && !path.is_empty() && (!old_lines.is_empty() || !new_lines.is_empty()) {
                    let store_entity = this.repo_store.clone();
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.unstage_lines(path, old_lines, new_lines, cx);
                    });
                }
            }))
            .on_action(cx.listener(|this, _: &DiscardSelectedLines, _window, cx| {
                let (path, old_lines, new_lines, viewing_staged) = {
                    let d = this.diff_view.read(cx);
                    (
                        d.path.clone(),
                        d.selection.old_lines.clone(),
                        d.selection.new_lines.clone(),
                        d.viewing_staged,
                    )
                };
                if !viewing_staged && !path.is_empty() && (!old_lines.is_empty() || !new_lines.is_empty()) {
                    let count = old_lines.len() + new_lines.len();
                    let label = format!("回滚 {path} 的 {count} 行");
                    let store_entity = this.repo_store.clone();
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |s, cx| {
                        s.pending_writes += 1;
                        handle.discard_lines(path, old_lines, new_lines, label, cx);
                    });
                }
            }))
            .on_action(cx.listener(|this, _: &UndoDiscard, _window, cx| {
                this.perform_undo_discard(cx);
            }))
            .on_action(cx.listener(|this, _: &NextHunk, _window, cx| {
                this.diff_view.update(cx, |d, cx| {
                    d.jump_hunk(true);
                    cx.notify();
                });
            }))
            .on_action(cx.listener(|this, _: &PrevHunk, _window, cx| {
                this.diff_view.update(cx, |d, cx| {
                    d.jump_hunk(false);
                    cx.notify();
                });
            }))
            .on_action(cx.listener(|this, _: &ToggleDiffMode, _window, cx| {
                this.diff_view.update(cx, |d, cx| {
                    d.toggle_mode();
                    cx.notify();
                });
            }))
            .on_action(cx.listener(|this, _: &ToggleBottomBar, window, cx| {
                this.toggle_bottom(window, cx);
            }))
            .on_action(cx.listener(|this, _: &OpenGitGraph, window, cx| {
                this.open_git_graph(window, cx);
            }))
            .on_action(cx.listener(|this, _: &OpenMergeResolver, window, cx| {
                // 取第一个冲突文件并直接打开；没有冲突时给出提示而不是静默。
                let conflicted: Option<String> =
                    this.repo_store.read(cx).status.as_ref().and_then(|s| {
                        s.entries
                            .iter()
                            .find(|e| {
                                e.unstaged
                                    == jetgit_core::git::status::FileStatusKind::Conflicted
                                    || e.staged
                                        == jetgit_core::git::status::FileStatusKind::Conflicted
                            })
                            .map(|e| e.path.clone())
                    });
                match conflicted {
                    Some(path) => {
                        let store_entity = this.repo_store.clone();
                        let handle = StoreHandle::from_store(store_entity.read(cx));
                        store_entity.update(cx, |_, cx| handle.load_merge_file(path, cx));
                        let merge_id = PanelId::from(this.merge_view.entity_id());
                        this.dock_area.update(cx, |area, cx| {
                            area.select_panel(merge_id, window, cx);
                        });
                    }
                    None => {
                        this.status_bar.update(cx, |sb, cx| {
                            sb.toast = Some("当前没有冲突文件".to_string());
                            cx.notify();
                        });
                    }
                }
            }))
            .on_action(cx.listener(|this, _: &ToggleBlame, _window, cx| {
                let target = this.tab_host.update(cx, |host, cx| host.toggle_blame(cx));
                if let Some(path) = target {
                    let store_entity = this.repo_store.clone();
                    let handle = StoreHandle::from_store(store_entity.read(cx));
                    store_entity.update(cx, |_, cx| handle.load_blame(path, cx));
                }
            }))
            .on_action(cx.listener(|this, _: &OpenFileHistory, window, cx| {
                let path = this.tab_host.read(cx).active_path().or_else(|| {
                    this.repo_store.read(cx).active_path.clone()
                });
                match path {
                    Some(p) => {
                        this.graph_view.update(cx, |view, cx| {
                            view.set_file_filter(Some(p.clone()));
                            cx.notify();
                        });
                        let store_entity = this.repo_store.clone();
                        let handle = StoreHandle::from_store(store_entity.read(cx));
                        store_entity.update(cx, |_, cx| {
                            handle.load_file_history(p, 0, HISTORY_PAGE_SIZE, false, cx);
                        });
                        let graph_id = PanelId::from(this.graph_view.entity_id());
                        this.dock_area.update(cx, |area, cx| {
                            area.select_panel(graph_id, window, cx);
                        });
                    }
                    None => {
                        this.status_bar.update(cx, |sb, cx| {
                            sb.toast = Some("没有选中的文件".to_string());
                            cx.notify();
                        });
                    }
                }
            }))
            .on_action(cx.listener(|this, _: &CreateStash, window, cx| {
                this.stash_panel.update(cx, |panel, cx| {
                    panel.open_create(window, cx);
                });
            }))
            .on_action(cx.listener(|this, _: &ToggleStashPanel, window, cx| {
                // 切到 Stash 面板，并顺带刷新列表（可能被外部 git 命令改过）。
                let stash_id = PanelId::from(this.stash_panel.entity_id());
                this.dock_area.update(cx, |area, cx| {
                    area.select_panel(stash_id, window, cx);
                });
                let store_entity = this.repo_store.clone();
                let handle = StoreHandle::from_store(store_entity.read(cx));
                store_entity.update(cx, |_, cx| handle.refresh_stashes(cx));
            }))
            .child(
                // DockArea 吃掉剩余全部高度，状态栏固定 24px 贴在底部。
                div().flex_1().min_h_0().child(self.dock_area.clone()),
            )
            .child(self.status_bar.clone());

        if qo_open {
            root = root.child(
                div()
                    .id("quick-open-backdrop")
                    .absolute()
                    .top_0()
                    .left_0()
                    .size_full()
                    .flex()
                    .items_start()
                    .justify_center()
                    .pt(px(64.))
                    .child(self.quick_open.clone()),
            );
        }

        root
    }
}

/// 将 `stash_show_diff` 返回的多文件 `FileDiff` 列表整理为只读 `EditableDiff` 预览数据。
fn build_stash_preview(
    diffs: &[jetgit_core::git::diff::FileDiff],
) -> (
    String,
    Vec<jetgit_core::git::align::AlignedDiffRow>,
    Option<Arc<jetgit_core::git::diff::FileDiff>>,
) {
    use jetgit_core::git::align::{align_file_diff, AlignedDiffRow, AlignedRowKind};

    fn display_path(fd: &jetgit_core::git::diff::FileDiff) -> &str {
        if !fd.new_path.is_empty() && fd.new_path != "/dev/null" {
            &fd.new_path
        } else {
            &fd.old_path
        }
    }

    if diffs.is_empty() {
        return ("Stash 预览（空）".to_string(), Vec::new(), None);
    }
    if diffs.len() == 1 {
        let fd = &diffs[0];
        return (
            format!("stash: {}", display_path(fd)),
            align_file_diff(fd),
            Some(Arc::new(fd.clone())),
        );
    }

    let mut combined = Vec::new();
    for fd in diffs {
        combined.push(AlignedDiffRow {
            hunk_index: 0,
            kind: AlignedRowKind::HunkHeader,
            left: None,
            right: None,
            header_context: format!("=== {} ===", display_path(fd)),
        });
        combined.extend(align_file_diff(fd));
    }
    (format!("Stash 预览（{} 个文件）", diffs.len()), combined, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 布局常量必须为正且落在合理区间——写反会导致 dock 尺寸为 0 直接不可见。
    #[test]
    fn dock_sizes_are_sane() {
        assert!(LEFT_DOCK_WIDTH > px(120.), "左栏不能窄到看不见文件名");
        assert!(LEFT_DOCK_WIDTH < px(600.), "左栏不能宽到挤掉主区");
        assert!(BOTTOM_DOCK_HEIGHT > px(80.), "底栏至少要能看几行日志");
    }

    #[test]
    fn build_stash_preview_formats_empty_single_and_multi() {
        use jetgit_core::git::align::AlignedRowKind;
        use jetgit_core::git::diff::FileDiff;

        let (p0, r0, f0) = build_stash_preview(&[]);
        assert!(p0.contains("空"));
        assert!(r0.is_empty());
        assert!(f0.is_none());

        let fd = FileDiff {
            old_path: "a.rs".into(),
            new_path: "a.rs".into(),
            raw_headers: vec![],
            is_binary: false,
            hunks: vec![],
        };
        let (p1, _, f1) = build_stash_preview(std::slice::from_ref(&fd));
        assert_eq!(p1, "stash: a.rs");
        assert!(f1.is_some());

        let fd2 = FileDiff {
            old_path: "b.rs".into(),
            new_path: "b.rs".into(),
            raw_headers: vec![],
            is_binary: false,
            hunks: vec![],
        };
        let (pm, rm, fm) = build_stash_preview(&[fd, fd2]);
        assert!(pm.contains("2 个文件"));
        assert!(fm.is_none());
        assert_eq!(rm.len(), 2);
        assert!(rm.iter().all(|r| r.kind == AlignedRowKind::HunkHeader));
    }
}
