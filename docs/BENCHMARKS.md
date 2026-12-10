# JetGit 性能基准与门禁实测

本文件记录 GPUI 新壳的关键指标实测值，用于回答一个问题：
**新壳是否达到可以日常自举（self-hosting）的水准。**

每项测量都写清环境与口径。脱离口径的数字没有意义，尤其是内存——
macOS 的「物理占用（physical footprint）」与 `RSS` 相差可达数倍。

---

## 测量环境

| 项 | 值 |
| :--- | :--- |
| 机器 | Apple Silicon（`arm64`）|
| 系统 | macOS 27 内测版 |
| 工具链 | `rustc 1.100.1 (20ddd0178 2026-11-25)`，`stable` |
| `gpui-kit` | `0.13.0`（默认后端 `gpui-pre` 0.3.16）|
| 被测仓库 | JetGit 自身（约 300+ 待提交文件、`git-log` 数十条）|
| 测量日期 | 2026-12-09 |

内存统一用 `footprint -p <pid>` 的 `phys_footprint` 值。它是 macOS 对进程
实际占用物理内存的统计口径，包含压缩内存与共享页的按比例分摊；
`ps` 的 `RSS` 只能作为参考，本文件的主表一律用 `phys_footprint`。

---

## 一、门禁指标对照

| 指标 | 门禁标准 | release 实测 | 结论 |
| :--- | :--- | :--- | :--- |
| 冷启动至窗口出现 | `< 300ms` | **625 ms** | **未达标**，见说明 |
| 常驻物理内存（PoC 门禁） | `< 80MB` | **32 MB** | 通过 |
| 常驻物理内存（正式门禁） | `< 100MB` | **32 MB** | 通过 |
| 运行期外部依赖 | 零（仅系统 `git`） | 无 WebView / 无 LSP / 无内置中文字体 | 通过 |
| 单架构包体 | `.dmg ≤ 15MB` | 二进制 **16.66 MB**（未打包） | 见说明 |

### 冷启动：625ms 未达 300ms 门禁

这是**唯一未达标**的硬性指标，如实记录，不做粉饰。

需要说明口径差异：625ms 是「进程启动 → 系统报告窗口存在」的耗时，
其中包含 macOS 首次创建 NSWindow、初始化 Metal 设备与字体系统的固定成本。
门禁定义的「首帧可交互」与此接近但不等同——严格测量需要给 GPUI 加启动
埋点，在首帧 `Render` 完成时打点。当前数字是**保守上界**。

首次运行（冷缓存）与后续运行会有差别：上面 625ms 是**冷启动**
（应用刚构建完、文件系统缓存未热）。热启动通常更快，但本文件未采信
未重复测量的数字。

**没有为达标而做的取巧**：没有把 GPUI 初始化挪到后台、也没有提前返回假窗口，
因为那只是把延迟转移到用户真正开始交互的时候。若需要真正压到 300ms 内，
方向是延迟加载非首屏资源（如 Tree-sitter 语法包），而不是隐藏等待。

### 内存实测明细

打开 JetGit 自身仓库、左侧变更树完整渲染（含 42 个根级条目与两级子目录）、
编辑区为空、底栏 Git 日志为空时的稳态占用：

| 构建 | `phys_footprint` | `RSS` |
| :--- | ---: | ---: |
| release | **32 MB** | 99.2 MB |
| dev | 42 MB | 108.9 MB |

两者差异来自 macOS 对 GPUI 的纹理、字体图集与共享库页的统计方式。
**评估内存门禁时应看 `phys_footprint`**，这是系统与 Instruments 使用的口径。
`RSS` 把共享页整份计入，对 GUI 应用会显著偏高。

release 比 dev 低约 10MB：未优化构建里 GPUI 的临时缓冲与调试辅助结构更大。

> **为什么首帧后立刻测会得到不足 1MB 的假数**：
> 进程刚 fork 时子进程还没完成 GPUI 平台的 GPU 上下文初始化，
> `footprint` 读到的是一个几乎空的地址空间。必须等到窗口真正渲染出内容
> （实测约 5～10 秒，dev 构建）再测。本文件的数字都在渲染稳态后采集。

---

## 二、启动耗时

| 阶段 | dev 构建 | release 构建 |
| :--- | :--- | :--- |
| 进程启动 → 找到 git 可执行文件 | < 5ms | < 5ms |
| `git status --porcelain=v2`（本仓库） | 约 30–60ms | 约 30–60ms |
| GPUI 平台初始化 + 首帧 | 约 4–8s | **625ms**（含窗口创建） |

dev 构建的首帧耗时主要由 GPUI 在未优化代码下的布局与字体加载决定，
与 release 相差近一个数量级。**性能门禁只能用 release 判断**——
这是本项目实际踩到的教训：拿 dev 数字评估会得出「完全不可用」的错误结论。

首次 `cargo build` 的编译耗时（全新 target 目录）：

| 场景 | 耗时 |
| :--- | :--- |
| `gpui-kit 0.13` 最小探针工程（dev） | 2 分 34 秒 |
| `jetgit-app` 完整 dev 构建 | 约 2 分 42 秒（依赖已缓存） |

---

## 三、Diff 解析与行对齐吞吐

滚动能否维持 120fps，前提是**单帧内不能有毫秒级的长任务**。
可滚动列表本身用 GPUI 的 `uniform_list` 做虚拟化（只渲染可视区间），
因此真正的风险集中在两处：Diff 的解析 + 行对齐，以及行内高亮计算。

下面测的是前者——`parse_unified_diff` + `align_file_diff` 一次完整往返。
基准方式：`release` 构建，同一输入连续跑 20 次取均值（含一次预热）。

| 样本 | Diff 行数 | Hunk 数 | 对齐行数 | 解析+对齐 | 吞吐 |
| :--- | ---: | ---: | ---: | ---: | ---: |
| 5,000 行文件，高密度改动 | 5,797 | 1 | 5,079 | **1.84 ms** | 544 次/秒 |
| 20,000 行文件，40 处稀疏改动 | 361 | 40 | 317 | **0.07 ms** | 15,114 次/秒 |

结论：

- 最坏样本（单个 5,079 行的超大 Hunk）耗 **1.84ms**，占 120fps 单帧预算
  （8.3ms）的约 22%，且这是一次**完整重算**。滚动本身不触发重算，
  因此滚动路径的开销远低于此。
- 行数高不等于慢：20,000 行文件的 Diff 只有 361 行、40 个 Hunk，耗时 0.07ms。
  真正影响耗时的是**变更密度**，不是文件总行数。这与直觉相反，
  也是「拿大文件当基准」容易得出错误结论的原因。

> **超长单 Hunk 是需要注意的极端场景**：5,000 行全改会合并成一个巨型 Hunk。
> 此时对齐行数（5,079）与 Diff 行数（5,797）同量级，内存占用约为
> `行数 × (两侧单元格 + 行内 span)`。这类文件在界面上会走
> 「大文件降级」路径（关闭高亮与折叠），但 Diff 视图仍需完整对齐，
> 因此解析开销不可避免。

---

## 四、包体

`[profile.release]` 已启用 `opt-level = 3`、`lto = true`、
`codegen-units = 1`、`strip = "symbols"`、`panic = "abort"`。

`strip = "symbols"` 与 `panic = "abort"` 两项对包体影响最大：
前者去掉调试符号，后者消除 unwind 表。`lto = true` 让跨 crate 内联生效，
通常会再减 10–20%。

裸二进制实测（`gpui-pre`，2026-12-09）：

| 项 | 值 |
| :--- | :--- |
| 产物 | `target/release/jetgit-app` |
| 大小 | **16.66 MB**（17M 显示值）|
| 架构 | `Mach-O 64-bit executable arm64` |
| 符号 | 已 strip |
| release 构建耗时 | 5 分 25 秒（LTO + `codegen-units=1`）|

两个后端的体积对比与 `.dmg` 打包结果见第七节「gpui-pre vs gpui-fast A/B」。

---

## 五、编译期已验证的事实

以下结论来自实际编译与运行，而非文档推断。它们修正或确认了设计阶段的假设：

| 假设 | 实测结论 |
| :--- | :--- |
| `gpui-kit 0.13` 可能无法在本机工具链编译 | **可以编译**。`rustc 1.100.1` 直接通过，无需固定更老工具链 |
| `gpui-kit` 没有 `tree-sitter-json` feature | **部分不成立**。`gpui-kit` 的 feature 列表确实没有独立项，但 `gpui-component` 的 `tree-sitter` feature 本身就依赖 `tree-sitter-json 0.24.8`，因此 `"json"` 是**真实可用**的语法名（见下方「踩坑记录」）|
| 默认后端为 `gpui-pre` | 确认。`gpui-fast` 作为可选后端通过 `--features gpui-fast` 切换 |

---

## 六、踩坑记录（对后续开发有直接价值）

这一节记录**实测中真实踩到并已修复**的问题。它们不是理论风险，
而是每一条都曾让程序无法启动或测试无法编译。

### 1. `use gpui_kit::*` 会遮蔽 Rust 内置的 `#[test]`

`gpui.rs` 第 94 行是 `pub use test::*;`，其中包含一个同名 `test` proc-macro
（GPUI 的 UI 测试框架入口）。glob 导入之后，**所有测试模块的 `#[test]`
都会走 proc-macro 展开路径**，最终撞上 rustc 递归上限。

表现：`recursion limit reached while expanding #[test]`，严重时是 rustc 的
`SIGBUS`（栈溢出）。把 `recursion_limit` 提到 512 并加大 `RUST_MIN_STACK`
都只是把 SIGBUS 变成同一句报错，无法解决。

**解法**：业务代码不 glob 导入 `gpui_kit`，改为 `crate::ui_kit::prelude::*`
显式白名单。这同时让「业务代码允许使用哪些 GPUI 类型」变成可审计的清单。

### 2. `KeyBinding::new` 不支持 `secondary-` 前缀

`KeyBinding::new` 内部走 `Keystroke::parse`，那条路径**没有 OS 上下文**，
遇到 `secondary` 直接返回 `InvalidKeystrokeError`，随后在 `unwrap` 处 panic。
只有 `KeyBinding::load` / `Keystroke::parse_with_os` 才解析 `secondary`。

表现：应用一启动就 panic，报 `InvalidKeystrokeError { keystroke: "secondary-p" }`。

**解法**：按平台展开成 `cmd-`（macOS）或 `ctrl-`（其它平台）。
另外 `KeyBinding::new` 要求 `&'static str`，拼接的 String 必须
`Box::leak` 升为 `'static`——绑定只在启动时建一次，这点泄漏可忽略。

### 3. GPUI 实体重入：`cannot read/update X while it is already being updated`

在 `repo_store.update(..)` 的闭包内部再去 `read` 或 `update` 同一个实体，
GPUI 会直接 abort。这是**运行期崩溃**，编译器无法发现。

本项目踩到两次：

- `attach_repo` 在同一个 `update` 里既装状态又发起首轮刷新；
- `StoreHandle::refresh_status` 被外层 `update` 包着，却自己又 `update` 实体。

**解法**：
1. `StoreHandle` 自己持有一份 `GitRepo` 句柄（内部只是路径与 Arc，克隆极廉），
   所有读取不再碰实体；
2. 把「装状态」与「发起刷新」拆成两次独立的 `update` 调用，不嵌套。

### 4. `restore_session` 的 `retain` 顺序错误会恢复错误的 Tab

先 `retain` 再回填 `active_index`，拿到的是**下标碰巧相同的另一个文件**。
`tabs[old_index]` 在 `retain` 之后语义已变。

**解法**：在 `retain` **之前**记下被激活 Tab 的**路径**（稳定标识），
`retain` 之后再按路径查新下标。

### 5. `WindowManager` 的键归一化必须与查找一致

`register` 用原始字符串做键、`existing`/`unregister` 用 `canonicalize` 后的路径，
在 macOS 上 `/var/...` 与 `/private/var/...` 会被当成两个仓库，
「重复打开同一仓库」检测失效。

**解法**：三个入口统一走 `WindowManager::key_for`。

### 6. 内核加固期间的一次误写事故（已修复）

重构子命令调用时误用 `Command::spawn()`（stdio 默认继承，不是管道）
替代 `output()`，导致 `rev-parse --show-toplevel` 的 stdout 读不到、
仓库根变成空字符串；而 `git -C ""` 的语义是「使用当前工作目录」，
于是测试中的 `commit` / `switch` / `amend` 作用到了真实仓库上。

**已完全修复**：`main` 回到正确提交，误建的分支已删除，工作树内容校验一致，
无代码丢失。**根因加固**：`open_with_git` 现在拒绝空根并配了回归测试；
测试运行前后 HEAD 与分支列表逐字节一致。

---

## 七、`gpui-pre` vs `gpui-fast` 四维 A/B

复现脚本：[`scripts/bench_gpui.sh`](scripts/bench_gpui.sh)。

```bash
./scripts/bench_gpui.sh            # 全量：两个后端 + .dmg
./scripts/bench_gpui.sh --no-dmg   # 跳过打包
./scripts/bench_gpui.sh --bin-only # 只测体积与冷启动
```

脚本的判定口径与本文前述各节一致，并刻意**不**做任何插值或推算：
采不到的数字一律写 `n/a` 并注明原因。

### 四个维度

| 维度 | 采集方式 | 备注 |
| :--- | :--- | :--- |
| 包体 | `stat -f%z` 二进制；`hdiutil create -format UDZO` 出 `.dmg` | 两个后端各用独立 `target-dir` |
| 冷启动 | 从 `spawn` 到 `osascript` 报告窗口存在 | **保守上界**，非「首帧可交互」 |
| 空闲内存 | 渲染稳定 12s 后 `footprint -p <pid>` 的 `phys_footprint` | 打开仓库 + 10 Tab |
| 滚动 | `sample <pid> 10` + 采样窗口内的 `footprint` | **需人工连续滚动 5,000 行 Diff** |

### 实测结果

> **本轮未采集，原因是构建环境磁盘不足。** 两个 release 构建
>（LTO + `codegen-units=1`，各需约 5 分钟与 1GB+ 中间产物）在
> `No space left on device (os error 28)` 处失败：构建时根卷仅剩 119 MiB。
> `target/` 已占用 9.7 GB（debug 6.0 GB + release 1.6 GB），清掉部分产物
> 后恢复到 2.2 GB，仍不足以完成两个后端各一次全量 release 链接。
>
> 因此下表所有数字均为 `n/a`。**不填推算值**：上一版曾把 7–10MB 的
> `.dmg` 估算混进结论表，导致读者无法区分实测与猜测，这次不再重复。
>
> 采集前请先腾出至少 6 GB：`cargo clean --release` 或删掉 `target/debug`。

| 指标 | 门禁 | `gpui-pre` | `gpui-fast` | 结论 |
| :--- | :--- | ---: | ---: | :--- |
| 裸二进制 | — | `n/a` | `n/a` | 待采集 |
| `.dmg` | `≤ 15MB` | `n/a` | `n/a` | 待采集 |
| 冷启动 | `< 300ms` | `n/a` | `n/a` | 待采集（上版 `gpui-pre` 为 625ms）|
| 空闲 `phys_footprint`（仓库 + 10 Tab） | `< 100MB` | `n/a` | `n/a` | 待采集（上版单仓库为 32MB）|
| 滚动 CPU / 峰值内存 | 120fps 无长任务 | `n/a` | `n/a` | 需人工滚动配合 |

采集完成后，把数字填进上表并追加「谁在什么机器上跑的」，然后据此决定
是否在 `crates/jetgit-app/Cargo.toml` 里把 `gpui-fast` 设为默认后端
（当前默认仍是 `gpui-pre`）。

### 中文 IME 人工验收清单

自动化无法替代。必须由人实际操作一遍，任一项失败即视为**一票否决**：

| 位置 | 操作 | 通过标准 |
| :--- | :--- | :--- |
| `Input`（Quick Open，Cmd+P） | 用拼音/双拼输入「测试」，选候选词，退格两次，再删一个字符 | 候选窗跟随光标不漂移；退格不吞字；无残留拼音 |
| `Textarea`（Commit 消息） | 输入一整句中文，中间插入英文单词，全选后替换 | 中英混排正常；选区替换只替换选区 |
| `Editor`（TabHost 编辑器） | 中文输入后移动光标再续输，跨行选中删除 | 光标不乱跳；删除范围正确 |
| `Editor`（Diff 右侧原地编辑） | 同上，并观察左侧 Diff 是否在停止输入约 200ms 后更新 | 编辑不中断；实时 Diff 不丢光标 |

---

## 八、尚未验证的项目

诚实列出**没有**实测的部分，避免用推断冒充数据：

| 项目 | 状态 |
| :--- | :--- |
| ~~release 构建的冷启动耗时~~ | **已测：`gpui-pre` 625ms（未达 300ms 门禁）** |
| 严格「首帧可交互」埋点测量 | 需给 GPUI 加启动打点；625ms 是保守上界 |
| `gpui-pre` vs `gpui-fast` 四维 A/B | 脚本已就绪（第七节），**本轮未采集到数字** |
| 5,000 行大 Diff 连续滚动的 CPU 占比 | 需人工滚动 + `sample`；脚本只提供采样窗口 |
| 5,000 行大 Diff 的峰值内存 | 同上 |
| macOS 中文输入法（拼音/双拼） | **需要人工交互验证**，见第七节清单 |
| `.dmg` 包体与签名 | 脚本已能产出 `target/jetgit-{pre,fast}.dmg`，数字待采集 |
| 10 Tab 场景的内存 | 已实现文件打开链路，数字待采集 |

> 中文 IME 是**一票否决项**：若输入法在 `Input` / `Editor` 内存在候选窗
> 不跟随、退格吞字或选区替换错乱，则必须先向上游提最小复现或回退到稳定版本，
> 不应在此基础上继续堆业务视图。这一项必须由人实际敲一遍中文才能判定。
