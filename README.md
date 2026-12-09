<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="JetGit" />
  <h1>JetGit</h1>
  <p>
    <a href="README.md">中文</a> | <a href="README.en.md">English</a>
  </p>
</div>

JetGit 是面向 macOS 的轻量级桌面 Git 工作台，基于 Tauri v2 与 Rust 构建。应用复刻了 IntelliJ IDEA 的日常代码浏览、轻量编辑与 Git 提交、Diff、历史查看及三方合并体验，无需启动 JVM、Gradle 或重型项目索引。

![JetGit 工作台：目录分组变更树、可编辑的并排 Diff 与 Git Log 提交拓扑图](docs/screenshots/workbench.png)

## 核心能力

### 项目目录树与代码编辑

- **按需加载目录树**：支持打开任意本地目录与切换最近仓库，支持切换显示 `.gitignore` 忽略文件。
- **快速打开与全局搜索**：提供 Quick Open（`Cmd+P` / `Cmd+Shift+O`）模糊匹配跳转仓库文件，以及全局文本搜索 Find in Files（`Cmd+Shift+F`）按大小写或文件后缀过滤匹配行并直达目标行。
- **文件管理操作**：支持新建文件与目录、重命名、删除及在 Finder 中定位。
- **多标签代码编辑器**：基于 CodeMirror 6，提供深色（Darcula）、浅色与跟随系统主题切换，支持预览标签与固定标签、行号、括号匹配、查找替换（`Cmd+F`）以及外部文件变更检测与冲突提示。
- **符号跳转（Go to Definition）**：基于 `tree-sitter` 后台构建仓库符号索引（支持 Rust、TypeScript、TSX、JavaScript 与 Python，按文件变更增量更新），在编辑器中按住 `Cmd`（macOS）或 `Ctrl` 悬停可预览定义，点击直达目标行与符号（多候选时弹出列表选择）。
- **Markdown 源码 / 分栏 / 预览**：`.md` / `.markdown` 文件支持 `Source` / `Split` / `Preview` 三模式切换（按偏好记忆），支持 GFM、代码块高亮与一键复制、标题锚点、仓库内相对链接（含 `#L<行号>` 跳转）、本地图片安全加载与外部链接系统浏览器打开。
- **按需加载语法高亮**：支持 Kotlin、Java、Dart、Swift、Rust、TypeScript、JavaScript、Python、Shell、Groovy / Gradle、XML、JSON、YAML、HTML、CSS 与 Markdown。

### 免手动暂存的提交工作流

- **目录分组变更树**：将「Changes」与「Unversioned Files」按目录层级展示并折叠中间路径，支持目录与文件的三态勾选，以及回滚、加入 `.gitignore`、删除未跟踪文件等右键操作。
- **文件 / Hunk / 行级局部提交**：通过确定性内容合成与隔离的临时 `GIT_INDEX_FILE` 执行提交，无需手动 `git add`，未勾选的工作区修改保持原样。
- **完整提交流程**：支持 Amend（勾选后自动回填上一条提交信息）、最近提交信息历史复用、Commit 与 Commit and Push，并保留仓库原有的 Git Hooks 校验。

### 可编辑 Diff 视图

- **双模式切换**：支持 Side-by-Side 与 Unified 视图，支持上一处 / 下一处变更跳转。
- **工作区实时编辑**：右侧工作区窗格可直接修改并保存，保存后自动重算 Hunk 并保留未变动 Hunk 的勾选状态。
- **行内局部操作**：在工作区 Diff 行槽中支持按 Hunk 或按行勾选提交，以及单 Hunk 一键回滚。
- **非文本文件处理**：大于 5 MB 或包含二进制数据的文件展示轻量信息卡片；PNG、JPG、JPEG、GIF、WebP 与 SVG 图片提供对比预览。

### 分支管理、标签与远程同步

- **分支与标签弹窗**：支持按名称过滤本地分支、远程分支与 Tag，执行分支切换、新建、删除、合并与变基操作，以及轻量与附注标签的创建、查看、推送与删除。
- **Rebase 工作流**：支持在分支弹窗或 Git Log 右键将当前分支变基到目标分支或提交；发生冲突时进入 Rebasing 状态并禁止普通或局部提交，冲突解决后通过顶部栏「Continue Rebase」继续完成或一键中止。
- **远程同步与 Push 预览**：工具栏提供 Fetch、Pull（支持 Merge / Rebase 模式切换）与 Push 预览对话框；Push 对话框展示待推送提交列表、支持选择远程仓库、勾选 `-u` 设置上游及 `--force-with-lease` 安全强推，并显示当前分支 Ahead / Behind 计数。
- **分支与修订比较**：支持将任意分支或提交与当前分支比较，同屏查看 Ahead / Behind 提交与基于三点合并基准（merge-base）的变更文件及只读 Range Diff。
- **仓库状态与个性化设置**：处于 Merge、Rebase、Cherry-Pick 或 Revert 状态时，顶部栏显示状态标识与中止入口；非 Git 目录支持一键执行 `git init`；设置对话框（`Cmd+,`）支持切换深色 / 浅色 / 跟随系统主题、调整界面与编辑器字号、配置默认 Pull 策略及自定义 Git 可执行文件路径与版本检测。

### 提交操作与 Stash

- **Cherry-Pick / Revert / Reset**：在 Git Log 右键菜单中对提交执行 Cherry-Pick、Revert（合并提交按 mainline 1 处理），以及带 Soft / Mixed / Hard 说明的 Reset；产生冲突时进入 Cherry-Pick / Revert 状态并在 Commit 面板中解决或中止。
- **Stash 全套操作**：侧栏 Stashes 面板支持保存（可选说明与未跟踪文件）、列表浏览、按文件树预览只读 Diff、Apply / Pop 与二次确认的 Drop；Commit 面板头部提供快捷 Stash 入口。

### Git Log 与提交拓扑图

- **分页历史与拓扑图**：底部可折叠抽屉展示分页提交记录与 SVG 分支拓扑图，支持按本地分支与关键词过滤。
- **提交详情查看**：选中提交后展示完整提交信息与变更文件树，点击文件即可打开只读历史 Diff。
- **文件与目录历史**：从项目树、变更树、标签页或编辑器工具栏打开「Show History」，Git Log 以路径过滤条展示该文件 / 目录的历史，单文件历史可穿透重命名跟踪。

### Blame / Annotate

- **行级归属**：编辑器顶部工具栏的 Annotate 开关通过 CodeMirror `Compartment` 无损开关 Blame 行槽，连续提交行合并为同一分组并按提交新旧着色，未提交行标记为 `Local`。
- **跳转提交**：点击已提交的 Blame 行会自动打开 Git Log 并定位到对应提交详情。

![Annotate 行级归属：按提交分组着色，并标注提交者与日期](docs/screenshots/blame.png)

### 三方冲突合并工具

- **三栏同步编辑**：从 Git 索引阶段（`:1:`、`:2:`、`:3:`）提取 Base、Ours 与 Theirs 内容，以「Ours」「Result」「Theirs」三栏同步滚动展示。
- **冲突块操作**：支持逐冲突块选择接受 Ours（`>>`）、接受 Theirs（`<<`）、同时保留（`Both`）或忽略（`×`），也支持批量应用非冲突改动与直接编辑中间结果。
- **一键标记已解决**：确认结果后写入工作区并自动执行 `git add`。

### 多窗口与仓库会话

- **多仓库并行窗口**：支持同时打开多个仓库窗口，每个窗口独立维护自己的仓库与标签页；打开已在其他窗口打开的仓库时直接聚焦该窗口，不重复开窗；`⌘N` / `Ctrl+N` 新建窗口；重启应用后恢复上次的仓库窗口，最多 3 个。
- **按仓库持久化编辑会话**：每个仓库独立记录打开的标签页、活动标签、预览标签、展开目录与侧栏 / Log 布局，切回该仓库时自动还原；切换仓库前校验未保存修改，并先保存旧仓库的会话；恢复时跳过磁盘上已删除或不可读的源文件标签；`merge` 冲突标签属于实时冲突状态，不参与持久化。
- **关闭与退出**：macOS 关闭最后一个窗口后进程保留在 Dock，只有 `⌘Q` 与应用菜单、Dock 菜单中的退出才会结束进程；其他平台关闭最后一个窗口即退出应用。两种情况下，存在未保存修改或进行中的 Git 操作时都会先弹出二次确认。

### 拖拽、系统集成与命令行启动器

- **拖拽打开**：把文件夹拖入空窗口时直接打开该目录；拖入已有仓库的窗口时新开一个窗口；把当前仓库内的文件拖入窗口时直接打开对应的源码标签。
- **macOS 系统集成**：支持把文件夹拖到 Dock 图标、在 Finder 中通过「打开方式」交给 JetGit 打开，并在窗口全部关闭后点击 Dock 图标重新唤起窗口。
- **macOS 原生外观**：主窗口采用 `Overlay` 标题栏与系统 `sidebar` 毛玻璃材质，工具栏、导航条与侧边栏透出桌面，而源码与 Diff 画布保持完全不透明以保证代码对比度；窗口失去焦点时外框自动退回不透明低饱和底色。外框的半透明叠加经过计算，即便壁纸为纯白，正文与次要文本仍不低于 WCAG AA (4.5:1)。
- **`jetgit` 命令行启动器**：安装后可在终端执行 `jetgit`、`jetgit .`、`jetgit /path/to/repo` 与 `jetgit /path/to/file`，分别对应启动应用、打开当前目录、打开指定仓库与打开指定文件。设置面板的 Command Line 区块提供一键安装与卸载，默认写入 `~/.local/bin/jetgit`，无需 sudo；安装目录不在 `PATH` 中时，区块会给出提示。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Cmd+1` | 切换左侧 Project 面板 |
| `Cmd+0` | 切换左侧 Commit 面板 |
| `Cmd+2` | 切换左侧 Stashes 面板 |
| `Cmd+9` | 切换底部 Git Log 抽屉 |
| `Cmd+P` / `Cmd+Shift+O` | 快速打开仓库文件（Quick Open） |
| `Cmd+Shift+F` | 全局文本搜索（Find in Files） |
| `Cmd+,` | 打开设置对话框 |
| `Cmd+S` | 保存当前标签页 |
| `Cmd+W` | 关闭当前标签页或弹窗 |
| `Cmd+K` | 执行 Commit |
| `Cmd+Option+K` | 执行 Commit and Push |
| `Cmd+Shift+K` | 打开 Push 预览对话框 |
| `F7` / `Shift+F7` | 在 Diff 视图中跳转到下一处 / 上一处变更 |
| `Alt+Enter` | 在 Diff 中勾选 / 取消当前 Hunk |
| `Shift+Alt+Backspace` | 在 Diff 中回滚当前 Hunk |
| `Cmd+F` | 在编辑器或 Diff 视图中打开查找面板 |
| `Cmd+Click` / `Ctrl+Click` | 跳转到符号定义（按住修饰键悬停可预览） |
| `Cmd+O` | 打开仓库 |
| `Cmd+N` / `Ctrl+N` | 新建窗口 |
| `↑` / `↓` / `PageUp` / `PageDown` / `Home` / `End` | 在 Git Log 中切换提交 |

表中 `Cmd` 对应 macOS 的 ⌘ 键；其他平台把 `Cmd` 换成 `Ctrl`，`Option` 换成 `Alt`。

## 技术栈

- **桌面端与后端**：Tauri v2、Rust（edition 2021）、`tokio`、`similar`、`notify`、`tree-sitter`、`serde`、`base64`
- **Git 引擎**：异步调用系统 `git` CLI，自动继承本机 SSH Agent、凭据助手、`.gitconfig`、GPG 签名与 Git Hooks
- **前端界面**：React 19、TypeScript、Vite、Tailwind CSS v4、Zustand、CodeMirror 6、Lucide
- **测试框架**：Rust `cargo test`（单元测试与临时 Git 仓库集成测试）、Vitest

## 能力边界

- 当前版本面向 macOS 桌面端（通过 Tauri v2 与原生 `WKWebView` 构建），暂未提供 Windows 与 Linux 打包配置。
- 定位为轻量代码浏览与 Git 工作台，不包含构建系统、调试器、内置终端或完整 LSP 语义分析（当前内置基于 `tree-sitter` 的 Rust / TS / JS / Python 轻量定义跳转）。
- 暂不包含交互式 Rebase 编辑器与远程 SSH 编辑。

## 安装

从 [GitHub Releases](https://github.com/donglua/JetGit/releases) 下载对应架构的 `.dmg` 或 `.app.zip` 安装包（提供 Apple Silicon `arm64` 与 Intel `x64` 构建及 `SHA256SUMS.txt` 校验文件），将 `JetGit.app` 拖入 `/Applications`。

安装包采用 macOS Ad-Hoc 签名，未经 Apple Developer ID 签名与公证。首次打开若被 Gatekeeper 提示「未识别的开发者」或无法验证开发者，可任选以下方式放行：

- 在「系统设置 → 隐私与安全性」中点击「仍要打开」
- 或在终端移除隔离属性后打开：

```bash
xattr -cr /Applications/JetGit.app
```

## 开发与构建

### 环境要求

- macOS（Apple Silicon 或 Intel）
- 系统已安装 `git` CLI
- Node.js 与 pnpm（构建配置同时依赖 `npm` 执行前端脚本）
- Rust 工具链与 Xcode Command Line Tools

### 安装与启动

```bash
# 安装前端依赖
pnpm install

# 启动 Tauri 开发模式（前端运行在 http://localhost:1420）
pnpm tauri dev
```

### 打包应用

```bash
# 构建 macOS .app 应用包
pnpm tauri build
```

### 运行测试

```bash
# 前端单元测试
pnpm test

# Rust 后端单元测试与 Git 集成测试
cargo test --manifest-path src-tauri/Cargo.toml
```
