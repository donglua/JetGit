# Changelog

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
