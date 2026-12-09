//! macOS 原生菜单栏与标准窗口动作。
//!
//! 菜单项本身不做事，只把 [`AppAction`] 派发给当前焦点窗口的根视图。
//! 真正的处理逻辑集中在 `workbench/dock.rs` 的 `Workbench`，
//! 这样菜单、快捷键、按钮三处入口共享同一套实现，不会出现
//! 「菜单能用、快捷键失效」这类不一致。

use gpui_kit::*;

/// 应用级命令。
///
/// 用 `actions!` 宏而不是自己实现 `Action`：宏会生成 `namespace` 与
/// `boxed_clone` 等 GPUI 内部需要的样板，手写极易漏项。
pub mod app_actions {
    gpui_kit::actions!(
        jetgit,
        [
            /// 打开仓库（目录选择）。
            OpenRepo,
            /// 关闭当前 Tab。
            CloseTab,
            /// 保存当前文件。
            SaveFile,
            /// 打开 Quick Open（Cmd+P）。
            QuickOpen,
            /// 刷新仓库状态。
            RefreshStatus,
            /// 暂存当前 Diff 视图里勾选的行。
            StageSelectedLines,
            /// 取消暂存当前 Diff 视图里勾选的行。
            UnstageSelectedLines,
            /// 回滚当前 Diff 视图里勾选的行。
            DiscardSelectedLines,
            /// 跳到下一个 Hunk（F7）。
            NextHunk,
            /// 跳到上一个 Hunk（Shift+F7）。
            PrevHunk,
            /// 在 Side-by-Side 与 Unified 之间切换。
            ToggleDiffMode,
            /// 切换底栏 Git 日志可见性。
            ToggleBottomBar,
            /// 提交。
            Commit,
            /// 切换 Amend 模式。
            ToggleAmend,
            /// Push。
            Push,
            /// Pull。
            Pull,
            /// Fetch。
            Fetch,
            /// 撤销上一次回滚。
            UndoDiscard,
            /// 退出应用。
            ///
            /// 不用 gpui 内建的 `Quit`：截至 `gpui-pre 0.3.16` 并没有这个
            /// action（`grep Quit` 在 gpui 源码里零命中）。自带一个 action
            /// 还能保证退出前走我们自己的同步刷盘（RFC §4.2）。
            QuitApp,
        ]
    );
}

pub use app_actions::*;

/// 构建应用菜单栏。
///
/// 只在 macOS 上装原生菜单栏：Windows / Linux 的原生菜单需要 GTK / Win32
/// 句柄，而 `gpui-kit` 在这两个平台上没有统一抽象。那两个平台先靠快捷键，
/// 菜单栏留待 Post-MVP（RFC §8 的跨平台发版阶段）。
pub fn install(cx: &mut App) {
    if !cfg!(target_os = "macos") {
        return;
    }

    // `Menu` / `MenuItem` 由 `gpui_kit::platform`（即 gpui_platform）导出，
    // 不在 gpui 根命名空间，因此必须走 platform 路径。
    use gpui_kit::platform::{Menu, MenuItem};

    let app_menu = Menu::new("JetGit").items([
        MenuItem::action("打开仓库…", OpenRepo),
        MenuItem::separator(),
        // macOS 的标准「关于 / 隐藏 / 退出」由系统提供的 OsAction 承担，
        // 手写这些项会让系统行为（如 Cmd+Q 的退出协调）失效。
        MenuItem::action("关闭 Tab", CloseTab),
        MenuItem::separator(),
        MenuItem::action("退出 JetGit", QuitApp),
    ]);

    let file_menu = Menu::new("文件").items([
        MenuItem::action("打开仓库…", OpenRepo),
        MenuItem::action("保存", SaveFile),
        MenuItem::separator(),
        MenuItem::action("关闭 Tab", CloseTab),
    ]);

    let edit_menu = Menu::new("编辑").items([
        MenuItem::action("撤销回滚", UndoDiscard),
        MenuItem::separator(),
        MenuItem::action("快速打开…", QuickOpen),
    ]);

    let git_menu = Menu::new("Git").items([
        MenuItem::action("刷新状态", RefreshStatus),
        MenuItem::separator(),
        MenuItem::action("暂存选中行", StageSelectedLines),
        MenuItem::action("取消暂存选中行", UnstageSelectedLines),
        MenuItem::action("回滚选中行", DiscardSelectedLines),
        MenuItem::separator(),
        MenuItem::action("提交", Commit),
        MenuItem::action("切换 Amend", ToggleAmend),
        MenuItem::separator(),
        MenuItem::action("Fetch", Fetch),
        MenuItem::action("Pull", Pull),
        MenuItem::action("Push", Push),
    ]);

    let view_menu = Menu::new("视图").items([
        MenuItem::action("下一个 Hunk", NextHunk),
        MenuItem::action("上一个 Hunk", PrevHunk),
        MenuItem::separator(),
        MenuItem::action("切换并排/统一视图", ToggleDiffMode),
        MenuItem::action("显示/隐藏 Git 日志", ToggleBottomBar),
    ]);

    cx.set_menus([app_menu, file_menu, edit_menu, git_menu, view_menu]);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 菜单引用的每个 action 都必须真的存在且能 boxed clone。
    /// 这条测试的价值在于：`actions!` 宏生成的类型若被误删或改名，
    /// `install` 会在运行时静默少一项，而这里会编译失败。
    #[test]
    fn all_menu_actions_are_constructible() {
        use gpui_kit::Action as _;
        let actions: Vec<Box<dyn gpui_kit::Action>> = vec![
            Box::new(OpenRepo),
            Box::new(CloseTab),
            Box::new(SaveFile),
            Box::new(QuickOpen),
            Box::new(RefreshStatus),
            Box::new(StageSelectedLines),
            Box::new(UnstageSelectedLines),
            Box::new(DiscardSelectedLines),
            Box::new(NextHunk),
            Box::new(PrevHunk),
            Box::new(ToggleDiffMode),
            Box::new(ToggleBottomBar),
            Box::new(Commit),
            Box::new(ToggleAmend),
            Box::new(Push),
            Box::new(Pull),
            Box::new(Fetch),
            Box::new(UndoDiscard),
            Box::new(QuitApp),
        ];
        for a in &actions {
            // boxed_clone 是 GPUI 派发 action 的必经路径。
            assert!(a.boxed_clone().is_some(), "action 必须可 boxed clone");
        }
    }

    #[test]
    fn action_names_are_namespaced() {
        use gpui_kit::Action as _;
        // 命名空间不一致会导致快捷键绑定静默失效。
        assert_eq!(OpenRepo.name(), "jetgit::OpenRepo");
        assert_eq!(ToggleDiffMode.name(), "jetgit::ToggleDiffMode");
    }
}
