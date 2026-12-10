# Changelog

## [Unreleased]

### 新增功能

- **全局文本搜索（Find in Files）**：`Cmd+Shift+F` 打开 dock 内搜索面板，跨仓库检索文本并提供行级结果列表，点击即可打开文件并定位到对应行列。文件索引走 `git ls-files --cached --others --exclude-standard -z`（天然尊重 `.gitignore`），非 Git 目录退化为目录遍历；索引缓存 30s 并在文件增删时立即失效。扫描并行度取 `min(cores, 8)`，取消采用「世代号丢弃过期结果 + 取消令牌真中断线程」双层机制，快速连续输入不会堆积全仓扫描。二进制文件（前 8KB 含 NUL）与超过 5 MB 的文件跳过。
- **最近打开的文件**：`Cmd+E` 打开最近文件列表，每仓库保留 30 条，按打开时间倒序且不做模糊重排。读取 `state.json` 新增的 `recent_files` 字段（`#[serde(default)]`，旧版会话文件零破坏兼容）。
- **跳转到定义**：`F12` 与 `Cmd+Click` 在 Python、Java、Swift、Rust、TypeScript/TSX、JavaScript 中跳转到符号定义；存在多个候选时弹出候选面板供键盘选择。符号索引下沉至 `jetgit-core` 并以可选 feature `symbols` 隔离，纯内核构建不引入 tree-sitter。
- **Diff 概览标尺与 Hunk 快捷键**：Diff 视图右侧新增 8px 概览标尺，按新增/删除/修改着色，点击按比例跳转。5,000 行 Diff 按像素行聚合为至多 400 个色块，绘制量与 Diff 大小无关。`Alt+Enter` 暂存/取消暂存当前 Hunk，`Shift+Alt+Backspace` 回滚当前 Hunk。
- **语法高亮扩展**：新增 YAML、Shell、Markdown（仅高亮）与 Java、Swift（高亮 + 符号）。Kotlin 高亮因单一 grammar 增加 5.54 MB 二进制体积、超出门禁，改为可选 feature `kotlin-highlight`。Dart 暂缓（依赖的 gpui-kit 无对应 grammar）。
- **符号跳转支持 Python**：符号索引新增 Python（`.py` / `.pyi`），跳转到定义覆盖自由函数、类、类方法与类属性，以及 PEP 695 `type` 别名。类内 `def` 在候选列表中标注为 `method` 而非 `function`，带装饰器的方法同样可跳转。`async def` 复用同一 `function_definition` 节点，无需额外规则。

### 快捷键变更

新增 `Cmd+Shift+F`（Find in Files）与 `Cmd+B`（分支弹窗）后，两个原有绑定让位：

| 动作 | 原键位 | 新键位 |
| :--- | :--- | :--- |
| Fetch | `Cmd+Shift+F` | `Cmd+Shift+Alt+F` |
| 行侧 Blame | `Cmd+B` | `Cmd+Shift+B` |

其余新增绑定：`Cmd+E`（最近文件）、`F12`（跳转到定义）、`Alt+Enter`（暂存/取消暂存 Hunk）、`Shift+Alt+Backspace`（回滚 Hunk）。标签弹窗只经菜单进入，不绑定键位。

## [0.6.0] - 2026-12-09

自 `v0.5.0` 发布以来，JetGit 新增基于 `tree-sitter` 的本地符号索引与 `Cmd+Click` / `Ctrl+Click` 跳转到定义能力，启用 macOS Ad-Hoc 签名，并修复了并排 Diff 长文件滚动与快捷键穿透问题。

### 新增功能

- **符号索引与跳转到定义**：后端集成 `tree-sitter` 与 `tree-sitter-tags`，为仓库内的 Rust、TypeScript、TSX 与 JavaScript 文件后台构建符号索引并随文件修改增量更新（尊重 `.gitignore`，跳过二进制与超限文件）。编辑器中按住 `Cmd`（macOS）或 `Ctrl` 悬停标识符可预览签名与位置，点击直达定义并选中符号；存在多个候选定义时弹出 `DefinitionPicker` 供键盘（`↑` / `↓` / `Enter` / `Esc`）或鼠标选择。
- **macOS Ad-Hoc 签名与安装指引**：`tauri.conf.json` 启用 `signingIdentity: "-"` 进行 macOS Ad-Hoc 签名，并在中英文 README 补充 Gatekeeper 放行步骤。

### 改进与修复

- **并排 Diff 滚动**：长文件的工作区 Diff 在 Side-by-Side 模式下无法用滚轮滚动到文件末尾，概览标尺点击跳转也毫无反应。`.cm-mergeViewEditors` 被固定为画布高度，使 `@codemirror/merge` 的滚动端口 `scrollHeight` 恒等于 `clientHeight`，超出部分被裁掉；改为按内容撑开并保留下限高度后恢复正常滚动，短文件仍铺满画布。概览标尺上的滚轮事件现在会转发给 Diff，在该区域滚动不再被吞掉。
- **工作台快捷键防穿透**：统一使用平台主修饰键判定（macOS 下仅匹配 `Cmd` 而不拦截编辑器内的 `Ctrl+<key>` 绑定），并完善 `defaultPrevented` 判定与事件拦截，避免工作台快捷键与 CodeMirror 按键同时触发。
- **依赖升级**：将 `similar` 升级至 `3`、`notify` 升级至 `9`，并引入 `tree-sitter` 相关解析依赖。

---

## What's New in v0.6.0

- **Tree-sitter symbol index & Go to Definition**: Indexes definitions across Rust, TypeScript, TSX, and JavaScript files in the repository with mtime-based incremental updates (respecting `.gitignore` and skipping binary or oversized files). Hold `Cmd` (macOS) or `Ctrl` and hover over a symbol to preview its signature and location, click to jump straight to the definition, or pick from a keyboard-navigable candidate list when multiple definitions exist.
- **macOS ad-hoc signing & install docs**: Enabled `signingIdentity: "-"` in `tauri.conf.json` and documented Gatekeeper allow steps in `README.md` and `README.en.md`.
- **Side-by-side Diff scrolling**: Let `.cm-mergeViewEditors` grow with its content (with `min-height: 100%`) so long diffs scroll properly in Side-by-Side mode and overview ruler jumps work again, and forwarded wheel events from the overview ruler to the diff scroller.
- **Workbench shortcut isolation**: Restricted primary shortcuts on macOS to `Cmd` (leaving `Ctrl+<key>` bindings intact for the editor) and prevented workbench shortcuts from also triggering CodeMirror keymaps.
- **Dependencies**: Updated `similar` to `3` and `notify` to `9`, and added `tree-sitter` / `tree-sitter-tags` and Rust/JS/TS grammar crates.

## [0.5.0] - 2026-12-09

自 `v0.4.0` 发布以来，JetGit 完成了一轮以「降噪、原生质感、键盘可达」为目标的界面打磨，并新增 Markdown 实时预览能力：引入 macOS 原生毛玻璃与标题栏融合、重建语义化表面色阶、支持 Markdown `Source / Split / Preview` 三模式切换，以及 Diff 变更标尺与 Hunk 快捷键等改进。

### 新增功能

- **Markdown 源码 / 分栏 / 预览模式**：打开 `.md` / `.markdown` 文件时，编辑器工具栏提供 `Source` / `Split` / `Preview` 切换（默认 `Preview` 并持久化偏好）；惰性加载 CodeMirror 与预览管线，切回 `Preview` 时仅隐藏编辑器实例以保留撤销历史与光标位置，按行跳转或开启 Annotate (Blame) 时自动展开为 `Split`。
- **GFM 渲染与安全链接 / 图片路由**：支持 GFM（表格、任务列表、删除线）、受控内联 HTML 净化、代码块语法高亮与一键复制、标题锚点跳转、仓库内相对链接点击跳转（支持 `#L<行号>` 定位）、`http(s)` / `mailto` 链接调用系统浏览器打开，以及安全读取仓库内本地图片。
- **macOS 原生窗口质感**：主窗口启用 `Overlay` 标题栏、红绿灯自定义位置与系统 `sidebar` 毛玻璃材质，外框（工具栏 / 导航条 / 侧边栏）透出桌面，中央源码与 Diff 画布保持完全不透明；窗口失焦时外框自动退回不透明低饱和底色并弱化工具栏。
- **Diff 变更概览标尺**：Diff 右缘标尺按新增 / 删除 / 修改着色标记每处变更，工具栏显示 `Change X/N` 读数，点击可跳转。
- **Diff Hunk 快捷键**：`Alt+Enter` 勾选 / 取消当前 Hunk，`Shift+Alt+Backspace` 回滚当前 Hunk（只读历史 Diff 自动禁用）。
- **Diff 窄屏提示**：并排模式下画布窄于 720px 时提供切换 Unified 的非阻塞提示，不会自动切换。
- **Amend 防错**：勾选 Amend 后主按钮切换为警告色并显示「Amend Commit」，提交信息框边框同步转暖色。
- **空状态最近仓库**：无标签页时直接列出最近打开的仓库，冷启动无需再走系统文件选择器。

### 改进与修复

- **表面色阶与对比度**：以 5 级语义化表面（rail / panel / editor / chrome / overlay）与半透明发丝边框取代密集 1px 边框；深色主题下抬升外框层级以突出编辑画布，修正毛玻璃叠加顺序并优化语法高亮色板区分度；所有正文文本在深浅两套主题下均达 WCAG AA (4.5:1)，并新增自动化对比度回归测试。毛玻璃外框采用双层叠色，即便叠加纯白壁纸也不低于 AA。
- **分栏自适应保护**：`SplitPane` 在容器变窄时自动让固定窗格让步，为弹性面板保留至少 160px 宽度而不改动已保存的尺寸偏好。
- **Tooltip 与热区**：以带延迟、可翻转、支持快捷键芯片的自绘 Tooltip 取代约 60 处原生 `title`；所有小于 24×24 的控件指针热区扩至 24×24 且不改变行高。
- **工具栏与标签页**：工具栏右侧按「搜索 / 审查与设置 / 同步」分组成簇；标签页按源码、Diff、合并、分支对比着色区分，激活态更清晰。
- **面板接缝**：分割线收敛为发丝线并附带约 5px 隐形拖拽热区，仅在悬停或拖拽时高亮。
- **弹窗拖拽**：模态弹窗遮住工具栏后窗口无法移动的问题已修复，弹窗空白区域与标题栏均作为拖拽面。

---

## What's New in v0.5.0

- **Markdown Source / Split / Preview**: `.md` and `.markdown` tabs offer a `Source` / `Split` / `Preview` toggle (defaulting to `Preview` and remembering the last mode), with lazy-loaded CodeMirror and preview rendering, preserved undo/cursor state across switches, automatic `Split` reveal on jump-to-line or Blame, GFM + sanitized HTML, highlighted code blocks with one-click copy, heading anchors, repo-relative file links (`#L<line>`), system-browser external links, and safe local repository image loading.
- **Native macOS window**: overlay title bar, custom traffic-light position and the system `sidebar` vibrancy material. The frame (toolbar, activity rail, sidebars) shows the desktop through it while the source and diff canvas stay fully opaque; an unfocused window drops back to an opaque, desaturated frame.
- **Diff overview ruler**: every change marked along the right edge by kind, a `Change X/N` readout in the toolbar, and click-to-jump.
- **Diff hunk keys**: `Alt+Enter` stages the current hunk, `Shift+Alt+Backspace` rolls it back (both unavailable in read-only history).
- **Narrow diff hint**: below 720px in side-by-side, a dismissible prompt offers the unified layout — never an automatic switch.
- **Amend fail-safe**: with Amend on, the primary button switches to the warning tone and reads "Amend Commit".
- **Recent projects in the empty state**, so a cold start no longer requires the system file picker.
- **Accessibility and polish**: five-level surface scale with translucent hairlines replacing stacked borders, elevated dark frame layering and sharper syntax token separation, WCAG AA enforced by an automated contrast test (including the translucent frame over any wallpaper), self-drawn tooltips replacing ~60 native `title` bubbles, 24×24 minimum pointer targets, narrow-container `SplitPane` protection (160px floor for the flexible pane), clustered toolbar groups, tab-kind colour identity, quiet panel seams with a hidden drag gutter, and window dragging restored while a modal dialog is open.

## [0.4.0] - 2026-12-08

自 `v0.3.0` 发布以来，JetGit 新增多协议 AI Commit 与 Code Review 能力、Recent Files (`Cmd+E`) 快速切换及 Commit 面板快捷键，并针对大仓库与高频交互进行了全链路性能优化（编辑器 LRU 保活、Git Log 增量图布局与分页索引、树与列表虚拟化、IPC 并发与刷新协调）。

### 新增功能

- **AI Commit 与 Code Review**：支持多协议（OpenAI / Anthropic / 自定义端点）AI 模型配置，提供 Commit 消息生成与代码变更审查流式体验，支持自定义 Prompt、Diff 上下文控制与取消中断。
- **Recent Files (`Cmd+E` / `Ctrl+E`)**：按仓库持久化最近打开文件（MRU）列表，支持弹窗过滤与快速跳转切换。
- **Commit 面板快捷键**：为 Commit 输入框与提交操作补充键盘快捷键支持。

### 性能优化与修复

- **编辑器与标签页**：引入 LRU 标签页保活、实时编辑缓冲区注册表、大文件模式策略、增量重载与主题/语言缓存；优化 GutterMarker 与 Merge 装饰计算，修复状态栏光标短路更新及浅色/深色主题适配。
- **Git Log 与提交详情**：采用静态分层渲染消除 WKWebView 滚动闪烁与裁剪；增量计算分支拓扑图布局、`date-order` 哈希索引 O(1) 分页缓存、限制提交详情文件载荷并虚拟化详情文件列表，保障跨分支与 Worktree 的缓存一致性。
- **文件树、搜索与对比**：虚拟化 ProjectTree、ChangeTree、全局搜索结果与比较列表；使用 O(N) 勾选状态映射、缓存仓库文件索引并预建模糊匹配索引，优先使用 `git grep` 与紧凑 porcelain Blame。
- **IPC、文件系统与窗口调度**：新增 `RefreshCoordinator` 合并刷新并抑制自身变更触发的重复刷新；批量 `stat_repo_paths`、并行化 `openRepo` 与只读 Git 查询；增加只读并发信号量、超时保护与仓库元数据缓存，预过滤文件监听事件并错峰恢复多窗口会话。
- **UI 与稳定性**：修复较大字号下的文本换行与溢出、树节点自动滚动与虚拟定位、以及多处 AI 交互与测试竞态问题；同步更新工作台截图与 demo 数据。

---

## What's New in v0.4.0

- **AI Commit & Code Review**: Added multi-protocol AI model configuration with streaming commit message generation, code review UX, diff context controls, and cancellation support.
- **Recent Files (`Cmd+E` / `Ctrl+E`)**: Added per-repository MRU recent files tracking, session persistence, and a filterable Recent Files dialog.
- **Commit Panel Shortcuts**: Added keyboard shortcuts to the commit composer.
- **Performance & Architecture**:
  - **Editor & Tabs**: LRU tab keep-alive, live buffer registry, large-file policy, incremental reload, theme/language caches, O(1) commit gutter index, and light/dark theme color fixes.
  - **Git Log & Details**: Stationary chunked layers to prevent WKWebView scroll flicker/clipping, incremental graph layout, cached `date-order` hash index for O(1) pagination, virtualized commit detail files, and ref/worktree cache consistency.
  - **Trees, Search & Compare**: Virtualized ProjectTree, ChangeTree, search, and compare lists; O(N) check-state map, cached repo file index, `git grep`, and compact porcelain blame.
  - **IPC, FS & Concurrency**: `RefreshCoordinator` with in-flight coalescing and self-mutation suppression, batched `stat_repo_paths`, read-only concurrency semaphore with timeout guard, repo metadata cache, pre-filtered watcher events, and staggered multi-window restore.
- **UI & Docs**: Fixed text wrapping/overflow at larger UI font sizes, tree auto-scroll/virtual reveal, and refreshed workbench screenshots and demo fixtures.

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
