# JetGit on Linux

本文件覆盖 Linux 上的**构建、运行与排查**，是 Linux 支持的权威说明。

目标平台：**Linux `x86_64`**，Wayland 与 X11 双会话，glibc ≥ 2.35
（Ubuntu 22.04 / Debian 12 及更新）。

---

## 1. 构建依赖

`gpui-pre-linux` 默认同时启用 `wayland` 与 `x11`，两者都拉 `gpui_wgpu`，
因此需要字体、键盘、Wayland/X11、D-Bus 与 Vulkan 五组开发库。

```bash
# Debian / Ubuntu
sudo apt-get update
sudo apt-get install -y \
  build-essential pkg-config \
  libfontconfig1-dev libfreetype-dev \
  libwayland-dev libxkbcommon-dev libxkbcommon-x11-dev libx11-xcb-dev \
  libdbus-1-dev libssl-dev libvulkan1 mesa-vulkan-drivers
```

```bash
# Fedora
sudo dnf install -y \
  gcc gcc-c++ make pkgconf-pkg-config \
  fontconfig-devel freetype-devel \
  wayland-devel libxkbcommon-devel libxkbcommon-x11-devel libxcb-devel \
  dbus-devel openssl-devel vulkan-loader mesa-vulkan-drivers
```

这份清单刻意**不含** `libgit2-dev`、`libasound2-dev` 与 WebRTC 相关包：
JetGit 只通过子进程调用系统 `git`，不链接 libgit2。

## 2. 构建与运行

```bash
cargo build -p jetgit-app --release
./target/release/jetgit-app /path/to/repo
```

`jetgit-core` 零 GUI 依赖，想快速验证内核：

```bash
cargo test -p jetgit-core
```

## 3. 打包与安装

```bash
./scripts/package_linux.sh --version v0.7.0
```

产出 `release-assets/JetGit-<ver>-linux-<arch>.tar.gz`，内含：

| 文件 | 用途 |
| :--- | :--- |
| `jetgit` | 可执行二进制 |
| `com.donglua.jetgit.desktop` | 桌面入口模板 |
| `jetgit.png` | 128×128 应用图标 |
| `install.sh` | 用户级安装脚本（无需 sudo） |

```bash
tar -xzf JetGit-*-linux-x86_64.tar.gz
cd jetgit
./install.sh
```

安装落点：

- `~/.local/bin/jetgit`
- `~/.local/share/icons/hicolor/128x128/apps/jetgit.png`
- `~/.local/share/applications/com.donglua.jetgit.desktop`

**卸载**：删除以上三个文件即可。

`install.sh` 会把 `Exec=jetgit %f` 改写成 `Exec="$HOME/.local/bin/jetgit" %f`。
这一步不能省：GNOME/KDE 图形会话的 `PATH` 通常不含 `~/.local/bin`，
只写裸命令名会导致点击图标毫无反应。

AppImage 仅在检测到 `appimagetool` 时生成；缺失时打印 `n/a` 并以退出码 0
继续，不影响 `.tar.gz` 产出。

## 4. Wayland 与 X11

运行期由 `GraphicalEnvironment::detect()` 自动选择。强制退回 X11：

```bash
WAYLAND_DISPLAY='' ./target/release/jetgit-app .
```

### `app_id` 与任务栏图标

`WindowOptions.app_id` 被设为 `com.donglua.jetgit`。Wayland 合成器靠它把窗口
关联到应用图标与任务栏分组。**三处必须逐字一致**，否则任务栏只显示占位图标：

1. `crates/jetgit-app/src/main.rs` 的 `APP_ID`；
2. `packaging/linux/com.donglua.jetgit.desktop` 的**文件名**；
3. 同一文件里的 `StartupWMClass`。

## 5. 等宽字体

Linux 没有事实标准等宽字体，因此候选表由
`platform::mono_font_families()` 给出，按序探测首个已安装项：

```text
DejaVu Sans Mono → Noto Sans Mono → Liberation Mono → Ubuntu Mono
```

全部缺失时回退 `.SystemUIFont`（`ui_kit::theme::FALLBACK_SYSTEM_FONT`）。
回退成比例字体后，代码、Diff 行号、拓扑泳道与 Blame 列会**全部错位**——
这是 Linux 上最容易出现也最容易被忽视的视觉缺陷。装一款等宽字体即可：

```bash
sudo apt-get install -y fonts-dejavu-core    # Debian / Ubuntu
sudo dnf install -y dejavu-sans-mono-fonts   # Fedora
```

启动日志里若出现 `failed to resolve font`，说明连系统兜底字体都不可用。

## 6. 常见问题

### `Ctrl+O` 按了没有反应

目录选择器依赖 `xdg-desktop-portal`。缺失时应用会在状态栏给出 Toast：

> 无法打开目录选择器：…（Linux 需安装 xdg-desktop-portal 及桌面后端，如 xdg-desktop-portal-gtk）

按会话类型装对应后端：

```bash
# GNOME
sudo apt-get install -y xdg-desktop-portal xdg-desktop-portal-gtk
# KDE
sudo apt-get install -y xdg-desktop-portal xdg-desktop-portal-kde
```

### 启动即退出，日志报 wgpu / backend 初始化失败

需要图形会话与可用的 Vulkan 驱动：

```bash
vulkaninfo --summary 2>/dev/null | head      # 应能列出 device
sudo apt-get install -y mesa-vulkan-drivers  # 软件渲染兜底
```

纯 SSH 无图形会话下无法启动 GUI，这是预期行为。

### 大仓库文件监听失效

`inotify` 默认 watch 上限偏低（通常 8192）：

```bash
cat /proc/sys/fs/inotify/max_user_watches
sudo sysctl fs.inotify.max_user_watches=524288
# 永久生效
echo 'fs.inotify.max_user_watches=524288' | sudo tee -a /etc/sysctl.d/99-jetgit.conf
```

### 快捷键被窗口管理器拦截

P1 新增的 `alt-enter`、`shift-alt-Backspace`、`F12` 在部分桌面环境会被
WM 或终端复用。若确认冲突，可在桌面设置的快捷键面板里解除冲突，或改用菜单进入同一功能。

## 7. CI 镜像迁移（重要，勿当作永久方案）

Linux CI job 固定使用 **`ubuntu-22.04`**（glibc 2.35）。原因是 glibc
向后兼容而非向前兼容：在 24.04（glibc 2.39）上编出的二进制到 22.04 会直接报
`GLIBC_2.39 not found`；在 22.04 上编出的能跑遍 22.04 及更新的发行版。

**但该镜像正在退场**（已核实
[actions/runner-images#14254](https://github.com/actions/runner-images/issues/14254)）：

| 时间 | 状态 |
| :--- | :--- |
| 2026-09-17 | 开始弃用，排队变慢 |
| 2027 年 3、4 月 | 安排 brownout，`ubuntu-22.04` job 会被**故意判失败** |
| 2027-04-17 | 完全停止支持 |

**届时的迁移方向**（三选一，按偏好排序）：

1. 在 `ubuntu-latest` 上用 glibc 2.35 容器编 Rust（保留旧发行版兼容，代价是多一层 Docker）；
2. 改用 `ubuntu-24.04` 并放弃 Ubuntu 22.04 / Debian 12 兼容，在 Release Notes 标注最低要求；
3. 改用 musl 静态链接（体积与字体/图形库兼容性都需重新验证，成本最高）。

## 8. 尚未完成的人工验收

以下项目**需要在真实 Linux 桌面上人工执行**，自动化无法替代。
Wayland 与 X11 各跑一遍：

- [ ] 启动进入工作台无 panic，日志无 `failed to resolve font`。
- [ ] `Ctrl+O` 弹出目录选择器并正常打开仓库；无 portal 环境能弹出明确错误 Toast。
- [ ] 文件树、变更列表、Diff 行号、拓扑泳道与 Blame 列等宽对齐。
- [ ] 行级勾选暂存、跨 Hunk 操作、提交与分支切换正常。
- [ ] Git 拓扑图、Blame、三方 Merge 视图渲染与交互正常。
- [ ] 中文输入法（Fcitx5 / IBus）候选窗跟随光标、退格不吞字、选区替换准确。
- [ ] `Ctrl+Q` 与关窗无弹窗正常刷盘退出，重开后 Tab 与窗口几何恢复。
- [ ] `.tar.gz` 解包运行 `./install.sh` 后，应用菜单出现 JetGit、图标正确、
      点击可直接启动，且文件管理器「打开方式」可正确打开含空格路径的目录。
- [ ] P1 新增快捷键（`alt-enter`、`shift-alt-Backspace`、`F12`）在 GNOME / KDE
      桌面下不被窗口管理器或桌面环境拦截。

> 如实记录：以上 9 项**尚未执行**。本阶段的自动化门禁（编译、Clippy、
> 单测、脚本语法）已闭环，人工项不因此视作通过。
