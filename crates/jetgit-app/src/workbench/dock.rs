//! 工作台 Dock 装配：三栏布局（左：文件/变更，中：主区，下：Git 日志底栏）。
//!
//! 装配顺序固定：先建 `DockArea`，再依次 `set_dock(Left)` / `set_center` /
//! `set_dock(Bottom)`。`DockArea::set_dock` 会保留被替换 dock 的尺寸与开关
//! 状态，因此用户拖动过的栏宽在重新装配后不会丢。

use gpui_kit::component::dock::{DockSkin, PanelStyle};
use gpui_kit::*;

use crate::state::RepoStore;
use crate::ui_kit::theme;
use crate::workbench::bottom_bar::BottomBar;
use crate::workbench::changes::ChangesPanel;
use crate::workbench::file_tree::FileTreePanel;
use crate::workbench::status_bar::StatusBar;
use crate::workbench::tabs::TabHost;

/// 左侧栏宽度（逻辑像素）。Darcula 的默认观感约 240，够放两级目录。
pub const LEFT_DOCK_WIDTH: Pixels = px(240.);
/// 底栏默认高度。Git 命令日志一行约 20px，8 行是「一眼能看出是 hook 挂了」的量。
pub const BOTTOM_DOCK_HEIGHT: Pixels = px(160.);

/// 工作台根视图。
///
/// 它是整个窗口的内容根：上方 `DockArea`，下方 `StatusBar`。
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
    /// 底栏是否展开。
    pub bottom_open: bool,
}

impl Workbench {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        // `DockSkin::dock_area` 一次性建好带皮肤的 DockArea 与它的设置句柄。
        let (dock_area, skin) = DockSkin::dock_area("jetgit-dock", Some(1), window, cx);
        // Auto：单面板 tab group 画朴素标题，多面板才画完整 Tab 条。
        // 三栏里每栏只有一两个面板，画完整 Tab 条会白占高度。
        skin.set_panel_style(PanelStyle::Auto);

        // 跨面板共享的仓库状态在本函数之外注入（`main.rs` 先构造再传）。
        // 这里用一个「未打开仓库」的占位，由 `attach_repo` 替换。
        let repo_store = cx.new(|_| RepoStore::placeholder());

        let left_panel = cx.new(|cx| FileTreePanel::new(repo_store.clone(), cx));
        let changes_panel = cx.new(|cx| ChangesPanel::new(repo_store.clone(), cx));
        let bottom_bar = cx.new(|_| BottomBar::new());
        let tab_host = cx.new(|cx| TabHost::new(repo_store.clone(), window, cx));
        let status_bar = cx.new(|cx| StatusBar::new(repo_store.clone()));

        let mut workbench = Self {
            dock_area: dock_area.clone(),
            status_bar,
            repo_store,
            left_panel: left_panel.clone(),
            changes_panel: changes_panel.clone(),
            bottom_bar: bottom_bar.clone(),
            tab_host: tab_host.clone(),
            bottom_open: true,
        };

        workbench.install_layout(window, cx, &left_panel, &changes_panel, &bottom_bar, &tab_host);

        workbench
    }

    /// 装配三栏。拆出来是为了让 `attach_repo` 重建布局时复用。
    fn install_layout(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        left_panel: &Entity<FileTreePanel>,
        changes_panel: &Entity<ChangesPanel>,
        bottom_bar: &Entity<BottomBar>,
        tab_host: &Entity<TabHost>,
    ) {
        self.dock_area.update(cx, |area, cx| {
            // 左栏：文件树与变更列表同组，用 Tab 切换（RFC §3.1 的
            // 「左：文件/变更」就是一组两面板）。
            area.set_dock(
                DockPlacement::Left,
                DockLayout::tabs()
                    .panel(changes_panel.clone())
                    .panel(left_panel.clone())
                    .active_index(0),
                window,
                cx,
            );
            area.set_dock_size(DockPlacement::Left, LEFT_DOCK_WIDTH, window, cx);

            // 中栏：多 Tab 编辑区。
            area.set_center(DockLayout::tabs().panel(tab_host.clone()), window, cx);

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

    /// 绑定一个真实仓库并触发首轮刷新。
    ///
    /// 换仓库时面板不重建，只换共享状态——重建会丢掉用户的栏宽调整。
    pub fn attach_repo(&mut self, store: RepoStore, window: &mut Window, cx: &mut Context<Self>) {
        let path = store.active_path.clone();
        let handle = crate::state::StoreHandle::new(self.repo_store.downgrade(), store.ids());
        let branch = store.branch_name().to_string();
        let root = store.root_key().to_string();

        self.repo_store.update(cx, |slot, cx| {
            slot.replace_with(store);
            cx.notify();
        });

        // 首轮：状态 + 分支列表 + 有变更时的首个文件 Diff。
        handle.refresh_status(cx);
        handle.refresh_branches(cx);
        if let Some(p) = path {
            handle.refresh_diff(p, cx);
        }

        // 窗口标题带上仓库名，多窗口时靠它区分。
        let title = format!("JetGit — {} ({})", root, branch);
        window.set_window_title(&title);
    }

    /// 切换底栏开关（Cmd+J 等）。
    pub fn toggle_bottom(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.dock_area.update(cx, |area, cx| {
            area.toggle_dock(DockPlacement::Bottom, window, cx);
        });
        self.bottom_open = !self.bottom_open;
        cx.notify();
    }
}

impl Render for Workbench {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let colors = theme::colors(cx);
        div()
            .flex()
            .flex_col()
            .size_full()
            .bg(colors.editor_bg)
            .child(
                // DockArea 吃掉剩余全部高度，状态栏固定 24px 贴在底部。
                div().flex_1().min_h_0().child(self.dock_area.clone()),
            )
            .child(self.status_bar.clone())
    }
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
}
