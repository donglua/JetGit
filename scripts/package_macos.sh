#!/usr/bin/env bash
set -euo pipefail

# 自包含 macOS .app / .app.zip / .dmg 打包脚本（零第三方打包工具依赖）。
# 用法: ./scripts/package_macos.sh <target-triple> <arch-label> <version>
# 示例: ./scripts/package_macos.sh aarch64-apple-darwin arm64 v0.7.0-beta.1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

if [[ $# -ne 3 ]]; then
  die "用法: $0 <target-triple> <arch-label> <version>"
fi

TARGET="$1"
ARCH="$2"
RAW_VERSION="$3"
VERSION="${RAW_VERSION#v}"

[[ -n "$TARGET" ]] || die "target-triple 不能为空"
[[ -n "$ARCH" ]] || die "arch-label 不能为空"
[[ -n "$VERSION" ]] || die "version 不能为空"
if [[ "$VERSION" == *"/"* || "$VERSION" == *"&"* || "$VERSION" == *"|"* ]]; then
  die "version 包含非法字符: $VERSION"
fi

# 磁盘空间守卫：默认至少 6 GB 可用，避免编译/链接阶段触发 os error 28。
# 设 PACKAGE_MIN_FREE_KB=0 可显式跳过。
PACKAGE_MIN_FREE_KB="${PACKAGE_MIN_FREE_KB:-$((6 * 1024 * 1024))}"

df_free_kb() {
  local dir="$1" line probe="$1"
  while [[ ! -d "$probe" ]] && [[ "$probe" != "/" ]] && [[ -n "$probe" ]]; do
    probe="$(dirname "$probe")"
  done
  line=$(df -k -P "$probe" 2>/dev/null | awk 'NR==2 {print $4}') || true
  if [[ -z "$line" ]]; then
    line=$(df -k "$probe" 2>/dev/null | awk 'NR==2 {print $4}') || true
  fi
  case "$line" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s' "$line"
}

disk_guard() {
  local limit_kb="$1" check_dir="$2" free_kb
  case "$limit_kb" in
    ''|*[!0-9]*) die "PACKAGE_MIN_FREE_KB 必须是非负整数（KB），当前值：$limit_kb" ;;
  esac

  if ! free_kb=$(df_free_kb "$check_dir"); then
    die "无法读取 $check_dir 的可用磁盘空间，拒绝开始。确知空间充足时可设 PACKAGE_MIN_FREE_KB=0。"
  fi

  printf '磁盘守卫：%s 可用 %s KB（约 %s MB），要求 ≥ %s KB（约 %s MB）\n' \
    "$check_dir" "$free_kb" "$(( free_kb / 1024 ))" "$limit_kb" "$(( limit_kb / 1024 ))"

  if (( limit_kb > 0 && free_kb < limit_kb )); then
    die "可用空间不足（缺口约 $(( (limit_kb - free_kb) / 1024 )) MB），请清理后重试。"
  fi
}

disk_guard "$PACKAGE_MIN_FREE_KB" "$REPO_ROOT/target"

PLIST_TEMPLATE="$REPO_ROOT/packaging/macos/Info.plist"
ICON_FILE="$REPO_ROOT/assets/icons/icon.icns"
[[ -f "$PLIST_TEMPLATE" ]] || die "缺少模板文件: $PLIST_TEMPLATE"
[[ -f "$ICON_FILE" ]] || die "缺少图标文件: $ICON_FILE"

OUT_DIR="$REPO_ROOT/release-assets"
APP_PATH="$OUT_DIR/JetGit.app"
ZIP_NAME="JetGit-${VERSION}-macos-${ARCH}.app.zip"
DMG_NAME="JetGit-${VERSION}-macos-${ARCH}.dmg"
ZIP_PATH="$OUT_DIR/$ZIP_NAME"
DMG_PATH="$OUT_DIR/$DMG_NAME"

mkdir -p "$OUT_DIR"
rm -rf "$APP_PATH" "$ZIP_PATH" "$DMG_PATH"

# 若目标三元组与本机 host 一致，省略 --target 直接复用 target/release 缓存，
# 避免在 target/<triple>/release 下重复构建一份完整依赖图、浪费时间和磁盘空间。
HOST_TRIPLE="$(rustc -vV | awk '/^host:/ {print $2}')"
[[ -n "$HOST_TRIPLE" ]] || die "无法通过 rustc -vV 获取 host triple"

if [[ "$TARGET" == "$HOST_TRIPLE" ]]; then
  printf '构建 jetgit-app（host=%s，复用 target/release）...\n' "$HOST_TRIPLE"
  cargo build -p jetgit-app --release
  BIN_PATH="$REPO_ROOT/target/release/jetgit-app"
else
  printf '构建 jetgit-app（target=%s）...\n' "$TARGET"
  cargo build -p jetgit-app --release --target "$TARGET"
  BIN_PATH="$REPO_ROOT/target/$TARGET/release/jetgit-app"
fi

[[ -f "$BIN_PATH" ]] || die "未找到编译产物: $BIN_PATH"

# 从编译产物的 Mach-O LC_BUILD_VERSION 读取实际 minos 作为 LSMinimumSystemVersion，禁止硬编码猜值。
MIN_MACOS="$(
  otool -l "$BIN_PATH" | awk '
    /cmd LC_BUILD_VERSION/ { in_bv = 1; next }
    in_bv && /minos / { print $2; exit }
    in_bv && /cmd / { in_bv = 0 }
  '
)"
[[ -n "$MIN_MACOS" ]] || die "无法从 $BIN_PATH 的 LC_BUILD_VERSION 读取 minos"
printf '实测 LC_BUILD_VERSION minos = %s\n' "$MIN_MACOS"

mkdir -p "$APP_PATH/Contents/MacOS" "$APP_PATH/Contents/Resources"
cp "$BIN_PATH" "$APP_PATH/Contents/MacOS/jetgit"
chmod +x "$APP_PATH/Contents/MacOS/jetgit"
cp "$ICON_FILE" "$APP_PATH/Contents/Resources/icon.icns"

sed -e "s|__VERSION__|${VERSION}|g" \
    -e "s|__MIN_MACOS__|${MIN_MACOS}|g" \
    "$PLIST_TEMPLATE" > "$APP_PATH/Contents/Info.plist"

plutil -lint "$APP_PATH/Contents/Info.plist"

codesign --force --deep --sign - "$APP_PATH"
codesign --verify --deep --strict "$APP_PATH"

ditto -c -k --sequesterRsrc --keepParent "$APP_PATH" "$ZIP_PATH"

DMG_STAGE="$(mktemp -d "${TMPDIR:-/tmp}/jetgit-dmg.XXXXXX")"
trap 'rm -rf "$DMG_STAGE"' EXIT
ditto "$APP_PATH" "$DMG_STAGE/JetGit.app"
ln -s /Applications "$DMG_STAGE/Applications"

hdiutil create \
  -volname "JetGit" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH" >/dev/null

(
  cd "$OUT_DIR"
  shasum -a 256 "$ZIP_NAME" "$DMG_NAME" > SHA256SUMS.txt
)

BIN_BYTES="$(stat -f%z "$BIN_PATH")"
DMG_BYTES="$(stat -f%z "$DMG_PATH")"
LIMIT_BYTES=$((15 * 1024 * 1024))
DMG_MB="$(awk -v b="$DMG_BYTES" 'BEGIN { printf "%.2f", b / (1024 * 1024) }')"

if (( DMG_BYTES <= LIMIT_BYTES )); then
  GATE_STATUS="PASS"
else
  GATE_STATUS="FAIL"
fi

printf '打包完成：\n'
printf '  二进制  : %s (%s bytes)\n' "$BIN_PATH" "$BIN_BYTES"
printf '  App     : %s\n' "$APP_PATH"
printf '  Zip     : %s\n' "$ZIP_PATH"
printf '  DMG     : %s (%s bytes, %s MB)\n' "$DMG_PATH" "$DMG_BYTES" "$DMG_MB"
printf '  门禁判定: %s (<= 15 MiB / %s bytes)\n' "$GATE_STATUS" "$LIMIT_BYTES"
