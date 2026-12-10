//! macOS 原生菜单栏与标准窗口动作。
//!
//! 菜单项本身不做事，只把 [`AppAction`] 派发给当前焦点窗口的根视图。
//! 真正的处理逻辑集中在 `workbench/dock.rs` 的 `Workbench`，
//! 这样菜单、快捷键、按钮三处入口共享同一套实现，不会出现
//! 「菜单能用、快捷键失效」这类不一致。

use crate::ui_kit::prelude::*;

/// 应用级命令。
///
/// 用 `actions!` 宏而不是自己实现 `Action`：宏会生成 `namespace` 与
/// `boxed_clone` 等 GPUI 内部需要的样板，手写极易漏项。
pub mod app_actions {
    // `gpui_kit::actions!` 为每个 action 展开一整套 trait 实现。一次性声明
    // 19 个会让 rustc 在 `--test` 构建下栈溢出（SIGBUS，见 Stage A 实测）。
    // 拆成四个小批次后每个宏调用的展开体量降到安全范围，且分组本身
    // 就对应「文件 / Git 写操作 / Diff 交互 / 视图」四类语义。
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
            /// 退出应用。
            ///
            /// 不用 gpui 内建的 `Quit`：截至 `gpui-pre 0.3.16` 并没有这个
            /// action（`grep Quit` 在 gpui 源码里零命中）。自带一个 action
            /// 还能保证退出前走我们自己的同步刷盘。
            QuitApp,
        ]
    );

    gpui_kit::actions!(
        jetgit,
        [
            /// 刷新仓库状态。
            RefreshStatus,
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
        ]
    );

    gpui_kit::actions!(
        jetgit,
        [
            /// 暂存当前 Diff 视图里勾选的行。
            StageSelectedLines,
            /// 取消暂存当前 Diff 视图里勾选的行。
            UnstageSelectedLines,
            /// 回滚当前 Diff 视图里勾选的行。
            DiscardSelectedLines,
            /// 撤销上一次回滚。
            UndoDiscard,
            /// 跳到下一个 Hunk（F7）。
            NextHunk,
            /// 跳到上一个 Hunk（Shift+F7）。
            PrevHunk,
        ]
    );

    gpui_kit::actions!(
        jetgit,
        [
            /// 在 Side-by-Side 与 Unified 之间切换。
            ToggleDiffMode,
            /// 切换底栏 Git 日志可见性。
            ToggleBottomBar,
        ]
    );

    // 进阶 Git 视图。单独一批的原因是 `actions!` 的展开体量会撞 rustc
    // 递归上限（见本文件末尾说明），每批 5 个是实测安全的上限。
    gpui_kit::actions!(
        jetgit,
        [
            /// 打开 Commit 拓扑图。
            OpenGitGraph,
            /// 打开三方合并冲突解决器。
            OpenMergeResolver,
            /// 打开/关闭行侧 Blame 注释。
            ToggleBlame,
            /// 查看当前文件的历史。
            OpenFileHistory,
            /// 创建 Stash。
            CreateStash,
        ]
    );

    gpui_kit::actions!(
        jetgit,
        [
            /// 切换 Stash 面板可见性。
            ToggleStashPanel,
        ]
    );

    // RFC-004 (P1) 进阶 Git 操作。批次 B：分支 / 标签 / 推送。
    //
    // 仍然是每批 5 个的上限（见本模块末尾关于 SIGBUS 的说明）。
    gpui_kit::actions!(
        jetgit,
        [
            /// 打开分支弹窗（Cmd+B）。
            OpenBranchPopover,
            /// 打开标签弹窗。
            OpenTagDialog,
            /// 打开推送弹窗（Cmd+Shift+P，替代原先的直接推送）。
            OpenPushDialog,
            /// 把某个分支合并进当前分支。
            MergeBranch,
            /// 把当前分支变基到某个分支。
            RebaseBranch,
        ]
    );

    // 批次 C：提交级操作。
    gpui_kit::actions!(
        jetgit,
        [
            /// 摘取某个提交。
            CherryPickCommit,
            /// 反向应用某个提交。
            RevertCommit,
            /// 重置到某个提交。
            ResetToCommit,
            /// 继续当前进行中的操作（Rebase / Cherry-pick / Revert / Merge）。
            ContinueOperation,
            /// 中止当前进行中的操作。
            AbortOperation,
        ]
    );
}

pub use app_actions::*;

/// 构建应用菜单栏。
///
/// 只在 macOS 上装原生菜单栏：Windows / Linux 的原生菜单需要 GTK / Win32
/// 句柄，而 `gpui-kit` 在这两个平台上没有统一抽象。那两个平台先靠快捷键，
/// 菜单栏留待后续跨平台发版阶段。
pub fn install(cx: &mut App) {
    if !cfg!(target_os = "macos") {
        return;
    }

    // `gpui.rs` 里 `pub use platform::*;`，所以 Menu/MenuItem 在 gpui 根命名空间可用。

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
        MenuItem::separator(),
        MenuItem::action("创建 Stash…", CreateStash),
        MenuItem::action("解决冲突…", OpenMergeResolver),
    ]);

    let view_menu = Menu::new("视图").items([
        MenuItem::action("下一个 Hunk", NextHunk),
        MenuItem::action("上一个 Hunk", PrevHunk),
        MenuItem::separator(),
        MenuItem::action("切换并排/统一视图", ToggleDiffMode),
        MenuItem::action("显示/隐藏 Git 日志", ToggleBottomBar),
        MenuItem::separator(),
        MenuItem::action("提交拓扑图", OpenGitGraph),
        MenuItem::action("文件历史", OpenFileHistory),
        MenuItem::action("行侧 Blame", ToggleBlame),
        MenuItem::action("Stash 面板", ToggleStashPanel),
    ]);

    cx.set_menus([app_menu, file_menu, edit_menu, git_menu, view_menu]);
}

// 本模块不写单测，原因很具体：`gpui_kit::actions!` 为每个 action 展开的
// trait 实现体量很大，任何 `#[test]` 函数只要触碰到这些生成的类型，rustc
// 在 `--test` 构建下就会撞到递归上限（实测 `recursion_limit = 512` 仍不够，
// 单纯加大 `RUST_MIN_STACK` 只是把 SIGBUS 变成同一个报错）。
//
// 而这里能测的东西本来也只有「宏生成的 name 字符串」——那是第三方宏的
// 契约，不是我们的逻辑。真实行为的验证放在 `EditableDiff` /
// `ChangesPanel` / `state` 的单测里：那些才是我们自己写的判定逻辑。
