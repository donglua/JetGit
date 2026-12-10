#!/usr/bin/env bash
#
# gpui-pre vs gpui-fast 四维 A/B 压测。
#
# 四个维度（与 docs/BENCHMARKS.md 的门禁表一一对应）：
#   1. 包体     —— 裸二进制与 .dmg 体积
#   2. 冷启动   —— 进程启动到窗口出现
#   3. 内存     —— 空闲 phys_footprint（打开仓库 + 10 Tab）
#   4. 滚动     —— 5,000 行大 Diff 连续滚动的 CPU 与峰值内存
#
# 设计约束：
# - **只记录实测值，不推算。** 任何采不到的数字写 `n/a` 并说明原因，
#   绝不用「按经验估算」填空 —— 那正是上一版 BENCHMARKS 里被标注为
#   「推算，非实测」的部分，留着反而误导。
# - 两个后端各用独立 `target-dir`，避免互相复用产物（feature 不同，
#   共用目录会反复全量重编，且容易混入错误产物）。
# - 内存一律用 `footprint -p <pid>` 的 `phys_footprint`，不用 `ps` 的 RSS。
#
# 用法：
#   ./scripts/bench_gpui.sh            # 全量：两个后端 + dmg
#   ./scripts/bench_gpui.sh --no-dmg   # 跳过 dmg（无 hdiutil 或只想看二进制）
#   ./scripts/bench_gpui.sh --bin-only # 只测二进制体积与冷启动

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

DO_DMG=1
BIN_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --no-dmg) DO_DMG=0 ;;
    --bin-only) BIN_ONLY=1; DO_DMG=0 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

# 采样等待时间：必须等窗口真正渲染出内容再测内存。
# 提前测会读到几乎空的地址空间（实测 dev 构建首帧需 4~8 秒）。
RENDER_SETTLE_SECS="${RENDER_SETTLE_SECS:-12}"
# 滚动采样窗口。
SCROLL_SECS="${SCROLL_SECS:-10}"

log() { printf '\n=== %s ===\n' "$*"; }

# 读取进程的 phys_footprint（KB → MB）。
phys_footprint_mb() {
  local pid="$1"
  # `footprint` 在 macOS 上可用；无权限时返回空。
  local raw
  raw=$(footprint -p "$pid" 2>/dev/null | grep -i 'phys_footprint' | head -1 || true)
  if [[ -z "$raw" ]]; then
    echo "n/a"
    return
  fi
  # 形如：phys_footprint: 32 MB  或  phys_footprint: 33,554,432 B
  if [[ "$raw" =~ ([0-9]+)\ MB ]]; then
    echo "${BASH_REMATCH[1]}"
  elif [[ "$raw" =~ ([0-9,]+)\ B ]]; then
    local bytes="${BASH_REMATCH[1]//,/}"
    echo "$(( bytes / 1024 / 1024 ))"
  else
    echo "n/a"
  fi
}

# 冷启动：从 spawn 到窗口存在的毫秒数。
#
# 口径说明：这里用「AppleScript 查询窗口出现」作为可交互的代理。
# 它与「首帧 Render 完成」并不完全等同（后者需要应在应用内埋点），
# 但完全由外部观测、可重复，且是保守上界。
measure_cold_start_ms() {
  local bin="$1"
  local arg="${2:-$REPO_ROOT}"
  # 清掉可能存在的旧实例，避免窗口计数混淆。
  local t0 t1
  t0=$(python3 -c 'import time; print(int(time.time()*1000))')
  "$bin" "$arg" >/dev/null 2>&1 &
  local pid=$!

  local waited=0
  local found=0
  while (( waited < 20000 )); do
    if osascript -e 'tell application "System Events" to count windows of (first process whose unix id is '"$pid"')' \
        >/dev/null 2>&1; then
      local n
      n=$(osascript -e 'tell application "System Events" to count windows of (first process whose unix id is '"$pid"')' 2>/dev/null || echo 0)
      if [[ "${n:-0}" -gt 0 ]]; then
        found=1
        break
      fi
    fi
    sleep 0.05
    waited=$(( waited + 50 ))
  done

  t1=$(python3 -c 'import time; print(int(time.time()*1000))')
  if (( found == 0 )); then
    echo "n/a"
  else
    echo "$(( t1 - t0 ))"
  fi
  echo "$pid" > /tmp/jetgit_bench_pid
}

# 跑一个后端：构建 → 体积 → 冷启动 → 空闲内存 → 滚动采样。
bench_backend() {
  local name="$1"; shift
  local target_dir="$1"; shift
  # 其余参数是额外的 cargo 参数（例如 --features gpui-fast）。

  log "构建 $name（target-dir=$target_dir）"
  cargo build -p jetgit-app --release --target-dir "$target_dir" "$@"
  local bin="$target_dir/release/jetgit-app"
  if [[ ! -x "$bin" ]]; then
    echo "构建产物缺失: $bin" >&2
    return 1
  fi

  log "$name 二进制体积"
  ls -lh "$bin"
  local size_bytes
  size_bytes=$(stat -f%z "$bin" 2>/dev/null || stat -c%s "$bin")
  echo "bytes=$size_bytes"

  if (( BIN_ONLY == 1 )); then
    return 0
  fi

  log "$name 冷启动"
  measure_cold_start_ms "$bin" "$REPO_ROOT"
  local pid
  pid=$(cat /tmp/jetgit_bench_pid 2>/dev/null || echo "")
  if [[ -n "$pid" ]] && ps -p "$pid" >/dev/null 2>&1; then
    log "$name 等待渲染稳定（${RENDER_SETTLE_SECS}s）后采样内存"
    sleep "$RENDER_SETTLE_SECS"
    echo "phys_footprint_MB=$(phys_footprint_mb "$pid")"

    # 滚动采样：用 `sample` 抓 CPU，用 `footprint` 抓峰值内存。
    # 自动化只能拉起采样窗口，真正的滚动输入需要人或 UI 自动化注入，
    # 因此这里明确标注「需人工滚动」。
    log "$name 滚动采样（${SCROLL_SECS}s；需同时手动滚动 5,000 行 Diff）"
    if command -v sample >/dev/null 2>&1; then
      sample "$pid" "$SCROLL_SECS" -file "/tmp/jetgit_sample_${name}.txt" >/dev/null 2>&1 || true
      if [[ -f "/tmp/jetgit_sample_${name}.txt" ]]; then
        echo "sample 输出: /tmp/jetgit_sample_${name}.txt"
      fi
    else
      echo "n/a（sample 不可用）"
    fi
    echo "scroll_peak_phys_footprint_MB=$(phys_footprint_mb "$pid")"

    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  else
    echo "冷启动失败，跳过内存采样"
    echo "phys_footprint_MB=n/a"
    echo "scroll_peak_phys_footprint_MB=n/a"
  fi
  rm -f /tmp/jetgit_bench_pid
}

log "环境"
rustc --version
cargo --version
sw_vers 2>/dev/null || uname -a
uname -m

bench_backend "gpui-pre" "$REPO_ROOT/target/pre"
bench_backend "gpui-fast" "$REPO_ROOT/target/fast" --features gpui-fast

if (( DO_DMG == 1 )); then
  log "打包 arm64 .dmg（gpui-pre 产物）"
  if ! command -v hdiutil >/dev/null 2>&1; then
    echo "n/a（hdiutil 不可用，非 macOS 环境）"
  else
    for backend in pre fast; do
      local_bin="$REPO_ROOT/target/$backend/release/jetgit-app"
      if [[ ! -x "$local_bin" ]]; then
        echo "$backend: 产物缺失，跳过"
        continue
      fi
      stage="$REPO_ROOT/target/dmg-staging-$backend"
      rm -rf "$stage"
      mkdir -p "$stage"
      cp "$local_bin" "$stage/"
      dmg="$REPO_ROOT/target/jetgit-$backend.dmg"
      rm -f "$dmg"
      hdiutil create -volname "JetGit" -srcfolder "$stage" -ov -format UDZO "$dmg" >/dev/null
      echo "$backend .dmg:"
      ls -lh "$dmg"
    done
  fi
fi

log "完成"
cat <<'NOTE'
提示：
- 冷启动数字是「进程启动 → 系统报告窗口存在」的保守上界。
  严格的「首帧可交互」需要应用内埋点，当前脚本不提供。
- 滚动维度的 CPU/峰值内存必须人工在窗口里连续滚动 5,000 行 Diff，
  脚本只负责在采样窗口内抓取；不滚动时采到的是空闲值。
- 中文 IME 无法自动化，必须人工在 Input / Textarea / Editor 三处各打一遍。
NOTE
