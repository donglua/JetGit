# Changelog

## [0.3.0] - 2026-12-07

自 `v0.2.0` 发布以来，JetGit 新增多窗口工作区、按仓库会话持久化、拖拽打开与 `jetgit` 命令行启动器，并修复了 Git Log 渲染抖动与快捷键行为问题。

### 新增功能

- **多仓库并行窗口**：支持同时打开多个独立仓库窗口，打开已在其他窗口开启的仓库时直接聚焦目标窗口；支持 `Cmd+N` / `Ctrl+N` 新建窗口，应用重启后最多恢复上次打开的 3 个仓库窗口。
- **按仓库持久化编辑会话**：每个仓库独立保存与恢复打开的标签页、活动标签、预览标签、目录树展开状态及侧栏 / Git Log 面板布局；切换仓库前自动检查未保存修改并保存旧仓库会话，恢复时自动跳过磁盘中已删除或不可读的源文件（`merge` 冲突标签仅保留实时状态，不持久化）。
- **拖拽打开与 macOS 系统集成**：支持将文件夹拖入空窗口打开或拖入已有仓库的窗口以新开窗口，支持拖入当前仓库内文件直接打开源码标签；支持将文件夹拖放至 Dock 图标、通过 Finder「打开方式」唤起，并在窗口全部关闭后点击 Dock 图标重新打开窗口。
- **`jetgit` 命令行启动器**：新增 `jetgit` CLI，可在终端执行 `jetgit`、`jetgit .`、`jetgit /path/to/repo` 或 `jetgit /path/to/file`；设置面板的 Command Line 区块支持一键安装与卸载（默认安装至 `~/.local/bin/jetgit`，无需 `sudo`），并在安装目录未加入 `PATH` 时给出提示。
- **关闭与退出确认**：macOS 关闭最后一个窗口后进程保留在 Dock，通过 `Cmd+Q`、应用菜单或 Dock 菜单退出；存在未保存修改或进行中的 Git 操作时，关闭与退出前均会弹出确认提示。

### 修复与优化

- **Git Log 稳定性**：消除虚拟列表滚动闪烁、空白行与重复加载问题。
- **快捷键对齐与交互细节**：调整 `Cmd+Shift+K` 与 `Cmd+Option+K` 快捷键以贴合 IntelliJ 习惯；按下 `Cmd+W` 时优先关闭当前活动弹窗或标签页而非直接退出应用；修正目录树条目的主文本颜色。
- **文档与截图**：补充多窗口、会话恢复、拖拽打开与命令行启动器说明（中英文 README），并新增工作台截图。

---

## What's New in v0.3.0

- **Parallel Repository Windows**: Open multiple independent repository windows (`Cmd+N` / `Ctrl+N`), focus existing windows when opening an already-open repository, and restore up to 3 previous repository windows on relaunch.
- **Per-Repository Session Persistence**: Save and restore open tabs, active/preview tabs, expanded directories, and sidebar / Git Log layout per repository; checks for unsaved edits before switching and skips deleted or unreadable source files on restore (`merge` conflict tabs are not persisted).
- **Drag & Drop and macOS Integration**: Drop a folder onto an empty window to open it (or onto an occupied window to open a new one), drop a file from the current repository to open its tab, drop folders onto the Dock icon, use Finder's "Open With", and reopen a window by clicking the Dock icon when all windows are closed.
- **`jetgit` CLI Launcher**: Launch JetGit from the terminal via `jetgit`, `jetgit .`, `jetgit /path/to/repo`, or `jetgit /path/to/file`, with one-click install/uninstall to `~/.local/bin/jetgit` (no `sudo` required) and `PATH` diagnostics in Settings -> Command Line.
- **Quit & Close Guards**: Keeps the macOS process alive in the Dock when the last window closes (`Cmd+Q` or Dock/app Quit to exit), and prompts before closing or quitting when there are unsaved edits or active Git operations.
- **Fixes & Docs**: Eliminated Git Log virtual-list flicker, blank rows, and duplicate reloads; aligned `Cmd+Shift+K` / `Cmd+Option+K` with IntelliJ; made `Cmd+W` close the active dialog or tab first; fixed directory tree primary text color; and updated READMEs with workbench screenshots.

## [0.2.0] - 2026-12-04

自 `v0.1.0` 发布以来，JetGit 补齐了 Stash、Rebase、Tag、Push 预览、分支对比、Blame 注解、Quick Open、全局搜索与设置等工作流，并对项目树、标签页、Git Log 与弹窗交互进行了系统打磨。

### 新增功能

- **Stash 工作流**：新增侧栏 Stashes 面板（`Cmd+2`）与 Commit 面板快捷入口，支持保存 Stash（可选说明与未跟踪文件）、列表浏览、目录树只读 Diff 预览、Apply / Pop 与二次确认 Drop。
- **提交级操作**：Git Log 右键菜单支持 Cherry-Pick、Revert（合并提交按 mainline 1 处理）与带 Soft / Mixed / Hard 说明的 Reset；冲突时进入对应状态并可在 Commit 面板继续解决或一键中止。
- **Rebase 工作流**：支持在分支弹窗与 Git Log 右键将当前分支变基到目标分支或提交；发生冲突时进入 Rebasing 状态并禁止普通或局部提交，冲突解决后可通过顶部栏「Continue Rebase」继续或中止。
- **Git 标签管理**：分支与标签弹窗支持轻量与附注标签（Tag）的创建、列表过滤、推送及删除。
- **Push 预览对话框**：展示待推送提交列表、Ahead / Behind 计数，支持切换目标远程仓库、勾选 `-u` 设置上游及 `--force-with-lease` 安全强推。
- **分支与修订比较**：支持将任意分支或提交与当前分支比较，同屏查看 Ahead / Behind 提交与基于三点合并基准（merge-base）的变更文件树及只读 Range Diff。
- **文件与目录历史**：支持从项目树、变更树、标签页或编辑器工具栏打开「Show History」，Git Log 通过路径过滤条展示指定文件或目录历史（单文件支持穿透重命名跟踪）。
- **Blame / Annotate**：编辑器工具栏新增 Annotate 开关，支持行级归属行槽（连续同提交合并分组、按提交新旧着色、未提交行标记为 `Local`），点击提交行可直接跳转到 Git Log 对应提交。
- **Quick Open 与全局搜索**：新增 Quick Open 快速打开（`Cmd+P` / `Cmd+Shift+O`）与 Find in Files 全局文本搜索（`Cmd+Shift+F`），支持大小写敏感、文件后缀过滤及直达目标行。
- **设置对话框与持久化**：新增设置对话框（`Cmd+,`），支持深色（Darcula）/ 浅色 / 跟随系统主题、界面与编辑器字号、默认 Pull 策略及自定义 Git 可执行文件路径检测；支持工作区布局与分栏尺寸持久化。

### 界面与体验优化

- **项目树与编辑器标签页**：项目树新增文件类型图标与 VCS 状态着色；标签页新增右键菜单、批量关闭、拖拽排序与在项目树中定位。
- **分支弹窗、仓库切换与状态栏**：重构分支弹窗、最近仓库切换器及 Pull 策略切换（Merge / Rebase）；底部新增状态栏，展示光标行列号、换行符格式、当前分支与后台任务进度。
- **Git Log 与提交详情**：虚拟滚动列表支持键盘方向键导航、紧凑型提交拓扑图与 `date-order` 排序；提交详情区增强文件树分组、Refs 标签与父提交跳转。
- **统一弹窗与反馈系统**：以主题化通知、确认、输入与选择对话框替代原生 `window.confirm`，补齐键盘可访问的右键菜单、Select 与 Checkbox 组件。
- **应用图标与打包**：新增 macOS `.icns` / `.png` 应用图标包，优化 GitHub Actions CI/CD（区分 Ubuntu 前端校验与 macOS Rust/应用打包任务）。

### 安装提示（macOS）

- 提供 Apple Silicon（`arm64`）与 Intel（`x64`）对应的 `.dmg` 与 `.app.zip` 安装包及 `SHA256SUMS.txt` 校验文件。
- 当前安装包未经过 Apple Developer 签名与公证；首次打开若被 macOS 拦截，可通过右键「打开」或在终端执行 `xattr -cr /Applications/JetGit.app` 后运行。

---

## What's New in v0.2.0 (English)

- **Stash Workflow**: Dedicated Stashes sidebar (`Cmd+2`) and quick Stash button in Commit panel, supporting save (message & untracked files), read-only file-tree diff preview, Apply, Pop, and confirmed Drop.
- **Commit Actions**: Cherry-Pick, Revert (mainline 1 for merge commits), and Reset (Soft / Mixed / Hard) directly from the Git Log context menu, with conflict state handling and abort controls.
- **Rebase Workflow**: Branch & commit rebase from the branch popover or Git Log, pausing on conflicts with **Continue Rebase** and **Abort** actions.
- **Tag Management**: Create (lightweight & annotated), filter, push, and delete Git tags from the Branches & Tags popover.
- **Push Preview Dialog**: Inspect outgoing commits and ahead/behind counts before pushing, select remotes, set upstream (`-u`), or use `--force-with-lease`.
- **Branch & Revision Comparison**: Compare any branch or commit against current HEAD with ahead/behind commit lists and 3-dot merge-base range diffs.
- **File & Directory History**: Filter Git Log by file or directory path (with rename tracking for single files) from the project tree, change tree, tabs, or editor toolbar.
- **Blame / Annotate**: Toggleable CodeMirror Blame gutter with grouped consecutive lines, age coloring, `Local` markers for uncommitted lines, and click-to-jump to Git Log.
- **Quick Open & Find in Files**: Fuzzy file switcher (`Cmd+P` / `Cmd+Shift+O`) and repository-wide text search (`Cmd+Shift+F`) with case/glob filters and jump-to-line navigation.
- **Settings & Persistence**: Preferences dialog (`Cmd+,`) for theme (Dark / Light / System), UI & editor font sizes, default Pull strategy, and custom Git executable verification, plus persisted layout and split pane sizes.
- **UI & Workbench Polish**: File type icons, VCS status colors, status bar, draggable/bulk-closable tabs, redesigned branch/repo popovers, virtualized Git Log with richer commit details, themed dialogs/notifications, and macOS app icon bundle.
