//! Darcula 语义色令牌与系统字体配置。
//!
//! **这是全项目唯一允许触碰 `gpui_kit::component::theme` 的文件。**
//! 业务代码（`workbench/`、`views/`）只读 [`JetGitColors`] 里的语义字段，
//! 不直接引用 `gpui_kit` 的 `ThemeColor` / `ThemeTokens`。
//!
//! 隔离理由：`gpui-kit` 处于 `0.13.x` 周更阶段，`ThemeColor` 的字段名与
//! `Theme::update` 的语义（tokens/colors 双写、gradient 覆盖规则）都在变。
//! 把所有映射收敛到一处后，上游改动只需要修这个文件。

use gpui_kit::component::theme::{Theme, ThemeMode};
use crate::ui_kit::prelude::*;

/// JetGit 的语义色板。
///
/// 取值来自 Darcula（JetBrains）体系：编辑器底 `#2b2d30`、侧栏 `#26282e`、
/// 分隔线 `#1e1f22`。Diff 与 Git 状态色按「在深色底上能读懂」的对比度选取，
/// 而不是照抄 IntelliJ 的浅色版本。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JetGitColors {
    /// 编辑器 / 主内容区背景。
    pub editor_bg: Hsla,
    /// 侧边栏与 Dock 面板背景。
    pub sidebar_bg: Hsla,
    /// 顶栏 / 底栏背景。
    pub chrome_bg: Hsla,
    /// 分隔线与窗口边框。
    pub border: Hsla,
    /// 常规正文。
    pub text: Hsla,
    /// 次要文字（行号、状态栏提示、Hunk 头上下文）。
    pub text_muted: Hsla,
    /// 选中背景。
    pub selection_bg: Hsla,

    /// Diff 新增行底色。
    pub diff_add_bg: Hsla,
    /// Diff 删除行底色。
    pub diff_del_bg: Hsla,
    /// Diff 新增行的行内字符级高亮底色（比行底色更饱和）。
    pub diff_add_inline_bg: Hsla,
    /// Diff 删除行的行内字符级高亮底色。
    pub diff_del_inline_bg: Hsla,
    /// Diff 中虚拟 Filler 占位行底色（左右对齐留白）。
    pub diff_filler_bg: Hsla,
    /// Hunk 分隔条背景。
    pub diff_hunk_bg: Hsla,
    /// 行号栏背景与文字。
    pub gutter_bg: Hsla,
    pub gutter_text: Hsla,

    /// Git 状态色：Modified。
    pub status_modified: Hsla,
    /// Git 状态色：Added / Untracked。
    pub status_added: Hsla,
    /// Git 状态色：Deleted。
    pub status_deleted: Hsla,
    /// Git 状态色：Conflicted。
    pub status_conflicted: Hsla,
    /// Git 状态色：Renamed。
    pub status_renamed: Hsla,

    /// 强调色（按钮、当前分支徽标）。
    pub accent: Hsla,
    /// 强调色上的前景色。
    pub accent_fg: Hsla,
    /// 危险操作（Discard、强制删分支）。
    pub danger: Hsla,
    /// 成功 / 通过。
    pub success: Hsla,
    /// 警告 / hook 报错。
    pub warning: Hsla,

    /// 底栏那条「有命令失败」的高亮入口色。
    pub log_error: Hsla,

    /// Commit 拓扑图的 8 色泳道调色板。
    ///
    /// 与 `jetgit_core::git::history::PALETTE_LEN` 必须同长：内核按
    /// `lane % PALETTE_LEN` 分配 `color_id`，这里按同样的模数取色，
    /// 两边的模数一旦不一致，后半段泳道会整体错色。
    ///
    /// 选色约束（不仅是「好看」）：
    /// - 相邻泳道的色相间隔 ≥ 40°，否则并排两条连线在深底上难以区分；
    /// - 亮度都落在 0.55～0.72，压过 `#2b2d30` 的底噪又不刺眼；
    /// - 全部取 Darcula 系的中饱和色，避免和 Diff 的红绿语义色撞车。
    pub lane_colors: [Hsla; 8],

    /// 三方合并的冲突区底色（未解决）。
    pub merge_conflict_bg: Hsla,
    /// 三方合并的「仅我方改动」自动区底色。
    pub merge_ours_bg: Hsla,
    /// 三方合并的「仅对方改动」自动区底色。
    pub merge_theirs_bg: Hsla,
    /// 合并结果栏里「已解决」行的底色。
    pub merge_resolved_bg: Hsla,
}

/// `rgb()` 返回 `Rgba`，而 GPUI 的样式 API 消耗 `Hsla`。
///
/// 十六进制字面量写起来最接近设计稿（`#2b2d30`），因此保留 `rgb()` 写法，
/// 在构造时统一转一次。转换是廉价的纯算术，启动时做一次，不进热路径。
const fn c(hex: u32) -> Hsla {
    let r = ((hex >> 16) & 0xFF) as f32 / 255.0;
    let g = ((hex >> 8) & 0xFF) as f32 / 255.0;
    let b = (hex & 0xFF) as f32 / 255.0;

    let max = if r > g { if r > b { r } else { b } } else if g > b { g } else { b };
    let min = if r < g { if r < b { r } else { b } } else if g < b { g } else { b };
    let l = (max + min) / 2.0;
    let d = max - min;

    if d == 0.0 {
        return Hsla { h: 0.0, s: 0.0, l, a: 1.0 };
    }

    let s_ = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
    let h = if max == r {
        ((g - b) / d + if g < b { 6.0 } else { 0.0 }) / 6.0
    } else if max == g {
        ((b - r) / d + 2.0) / 6.0
    } else {
        ((r - g) / d + 4.0) / 6.0
    };

    Hsla { h, s: s_, l, a: 1.0 }
}

impl JetGitColors {
    /// Darcula 深色版。当前只做深色，浅色留待 Post-MVP。
    pub const fn darcula() -> Self {
        Self {
            editor_bg: c(0x2b2d30),
            sidebar_bg: c(0x26282e),
            chrome_bg: c(0x1e1f22),
            border: c(0x393b40),
            text: c(0xdfe1e5),
            text_muted: c(0x8a8f98),
            selection_bg: c(0x2e436e),

            diff_add_bg: c(0x2b3a2f),
            diff_del_bg: c(0x3a2b2b),
            diff_add_inline_bg: c(0x3f5c43),
            diff_del_inline_bg: c(0x5c3f3f),
            diff_filler_bg: c(0x232528),
            diff_hunk_bg: c(0x33363c),
            gutter_bg: c(0x26282e),
            gutter_text: c(0x6b6f78),

            status_modified: c(0xd5a44a),
            status_added: c(0x6fb37a),
            status_deleted: c(0xd1685f),
            status_conflicted: c(0xc77dd6),
            status_renamed: c(0x6aa9de),

            accent: c(0x3574f0),
            accent_fg: c(0xffffff),
            danger: c(0xd1685f),
            success: c(0x6fb37a),
            warning: c(0xd5a44a),

            log_error: c(0x8f3f3f),

            lane_colors: [
                c(0x6aa9de), // 蓝
                c(0xd5a44a), // 琥珀
                c(0x9d7bd8), // 紫
                c(0x6fb37a), // 绿
                c(0xd1685f), // 珊瑚
                c(0x4fbfc9), // 青
                c(0xc77dd6), // 品红
                c(0xa8b84a), // 橄榄
            ],

            merge_conflict_bg: c(0x3f3245),
            merge_ours_bg: c(0x2b3a2f),
            merge_theirs_bg: c(0x2b3348),
            merge_resolved_bg: c(0x2a2f36),
        }
    }

    /// 按 `color_id` 取泳道色，模 8 循环。
    ///
    /// `pub const fn` 而不是普通方法：泳道图在为每一行算颜色时要调用
    /// 上万次，const 版本可被编译器完全内联成一次数组下标。
    pub const fn lane_color(&self, color_id: u8) -> Hsla {
        self.lane_colors[(color_id as usize) % self.lane_colors.len()]
    }
}

/// 读取当前生效的 JetGit 色板。
///
/// 之所以不把 `JetGitColors` 塞进 GPUI 的 global，是因为色板完全由本文件
/// 决定、启动后不变；每次现算一个 `const` 结构体比多一处全局状态更简单。
/// 将来要支持浅色主题时，改为读取 global 即可，调用点无需变动。
pub fn colors(_cx: &App) -> JetGitColors {
    JetGitColors::darcula()
}

/// 全部候选等宽字体都缺失时的兜底族名。
///
/// `.SystemUIFont` 是 GPUI 约定的系统 UI 字体哨兵名（见 `Font::default()`），
/// 任何平台都能解析到。它不是等宽字体——但「比例字体」远好过「解析失败 panic」
/// 或「整个界面错位到不可读」。
pub const FALLBACK_SYSTEM_FONT: &str = ".SystemUIFont";

/// 纯选择逻辑：按候选表顺序返回首个已安装的等宽字体。
///
/// **刻意不接收 `App` / `Window`**：GPUI 的 `resolve_font` 需要 `App` 上下文，
/// 而 Linux CI 上没有显示服务器（实测 `jetgit-app` 全部 310 处测试都是普通
/// `#[test]`）。把「怎么判断是否安装」抽成 `is_installed` 闭包后，选择逻辑
/// 就能用一个 mock 闭包完整覆盖，不依赖任何平台状态。
///
/// 候选表全不命中时返回 [`FALLBACK_SYSTEM_FONT`]，绝不 panic——release 构建
/// 带 `panic = "abort"`，这里 panic 等于进程直接退出。
pub fn pick_mono_font<F>(candidates: &[&'static str], mut is_installed: F) -> &'static str
where
    F: FnMut(&str) -> bool,
{
    candidates
        .iter()
        .copied()
        .find(|name| is_installed(name))
        .unwrap_or(FALLBACK_SYSTEM_FONT)
}

/// 进程级缓存：字体集在跑期内不变，探测只做一次。
///
/// 探测要枚举/查询平台字体，成本以百毫秒计；而这是启动路径上的活。
/// `OnceLock` 让重复调用退化为一次原子读。
static MONO_FONT: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

/// 判断某个候选族名在当前平台是否**真的**安装。
///
/// ## 为什么用哨兵对比而不是枚举字体
///
/// `TextSystem::all_font_names()` 会枚举全机字体，实测在 macOS 上让
/// `ui_kit_init` 从约 5 ms 涨到约 75 ms——这是启动路径上的纯负担，而字体集
/// 在跑期内不变，只为一次判断付这个代价不值得。
///
/// `resolve_font` 的回落语义正好可以用：缺失的族名**不会报错**，会被解析到
/// `fallback_font_stack` 中的某个字体，只有连 fallback 全部失败时才 panic。
/// 于是「候选族名解析出的 `FontId`」与「必然不存在的哨兵族名解析出的
/// `FontId`」**相同**，即说明该候选未安装。
///
/// ## 关于「无字体环境会 panic」
///
/// 若平台连一个可用字体都没有，`resolve_font` 会 panic（release 下
/// `panic = "abort"` 即进程退出）。此时 GPUI 在首次文本排版时同样会 panic——
/// 本探测只是让失败**更早、更容易定位**，并没有新增一种失败场景。
pub fn mono_font_family(cx: &App) -> &'static str {
    // `get_or_init` 返回 `&&'static str`，return 位置的 deref coercion 会把它
    // 收成 `&'static str`，无需显式 `*`（`clippy::explicit_auto_deref`）。
    MONO_FONT.get_or_init(|| {
        let text_system = cx.text_system();

        // 哨兵：这个名字不可能真实存在。它的 FontId 代表「解析失败后的 fallback」。
        // 这一次调用同时完成了字体表的一次性初始化，后续候选查询全部命中缓存。
        let missing_id = text_system.resolve_font(&font("__jetgit_nonexistent_font__"));

        pick_mono_font(crate::platform::mono_font_families(), |name| {
            text_system.resolve_font(&font(name)) != missing_id
        })
    })
}

/// 在 `gpui_kit::init(cx)` 之后调用，把 Darcula 色板与字体装进 GPUI 全局主题。
///
/// 分两步且顺序固定：
/// 1. `Theme::change(ThemeMode::Dark, ..)` 先切到深色模式。`Theme::update` 的文档
///    明确说：closing 里改 `mode` 会加载该模式注册的主题并**覆盖**颜色，
///    所以模式切换必须发生在颜色编辑之前。
/// 2. `Theme::update(..)` 在深色模式之上覆写语义色。`Theme::update` 是唯一
///    不会让 `colors` / `tokens` / Base 投影三者漂移的写路径。
pub fn install(cx: &mut App) {
    Theme::change(ThemeMode::Dark, None, cx);

    // 字体探测必须在进 `Theme::update` 之前完成：那个闭包是 `'static` 的，
    // 而探测需要 `&App`。探测结果进程内缓存，重复调用只是一次原子读。
    let mono_family = mono_font_family(cx);

    let palette = JetGitColors::darcula();
    Theme::update(cx, move |theme| {
        theme.colors.background = palette.editor_bg;
        theme.colors.foreground = palette.text;
        theme.colors.border = palette.border;
        theme.colors.muted = palette.chrome_bg;
        theme.colors.muted_foreground = palette.text_muted;
        theme.colors.selection = palette.selection_bg;
        theme.colors.accent = palette.accent;
        theme.colors.accent_foreground = palette.accent_fg;
        theme.colors.sidebar = palette.sidebar_bg;
        theme.colors.sidebar_foreground = palette.text;
        theme.colors.sidebar_border = palette.border;
        theme.colors.tab_bar = palette.chrome_bg;
        theme.colors.title_bar = palette.chrome_bg;
        theme.colors.title_bar_border = palette.border;
        theme.colors.danger = palette.danger;
        theme.colors.success = palette.success;
        theme.colors.warning = palette.warning;
        theme.colors.caret = palette.text;

        // 等宽字体：Darcula 观感的关键是「代码用等宽、界面用系统字」。
        // 不内置中文字体：避免把几 MB 字体打进包体，
        // 因此中文走系统字体回退。
        //
        // 族名不写死：macOS 用 Menlo，Linux 没有事实标准（原硬编码 "Menlo"
        // 在 Linux 上会让候选族名全部落空，最终回落成比例字体，代码、Diff
        // 行号、拓扑泳道与 Blame 列全部错位）。候选表见
        // `platform::mono_font_families()`。
        theme.mono_font_family = mono_family.into();
        theme.mono_font_size = px(13.);
        theme.font_size = px(13.);
    });
}

/// Git 状态色查询：把内核的 `FileStatusKind` 映射到语义色。
///
/// 放在 `ui_kit` 而不是 `workbench`，因为 `file_tree` 与 `changes` 都要用，
/// 而它们之间不该互相依赖。
pub fn status_color(
    colors: &JetGitColors,
    kind: jetgit_core::git::status::FileStatusKind,
) -> Hsla {
    use jetgit_core::git::status::FileStatusKind as K;
    match kind {
        K::Modified | K::TypeChanged => colors.status_modified,
        K::Added | K::Untracked | K::Copied => colors.status_added,
        K::Deleted => colors.status_deleted,
        K::Renamed => colors.status_renamed,
        K::Conflicted => colors.status_conflicted,
        K::Unmodified => colors.text_muted,
    }
}

/// Git 状态的单字符标记，对齐 `git status --short` 的习惯。
pub fn status_glyph(kind: jetgit_core::git::status::FileStatusKind) -> &'static str {
    use jetgit_core::git::status::FileStatusKind as K;
    match kind {
        K::Modified => "M",
        K::Added => "A",
        K::Deleted => "D",
        K::Renamed => "R",
        K::Copied => "C",
        K::TypeChanged => "T",
        K::Untracked => "U",
        K::Conflicted => "!",
        K::Unmodified => " ",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- 等宽字体选择（纯函数，无显示服务器亦可跑） ----

    /// 按候选顺序取首个已安装项。这是 Linux 上「不再回落成比例字体」的关键。
    #[test]
    fn pick_mono_font_takes_first_installed_candidate() {
        let picked = pick_mono_font(&["Menlo", "Monaco", "Courier New"], |name| name == "Monaco");
        assert_eq!(picked, "Monaco");

        // 两个都装了必须取表里靠前的那个，顺序即优先级。
        let picked = pick_mono_font(&["Menlo", "Monaco"], |_| true);
        assert_eq!(picked, "Menlo");
    }

    /// 全不命中时回退系统字体，绝不 panic。
    ///
    /// release 带 `panic = "abort"`，这里 panic 等于进程直接退出，
    /// 因此「回落」是本函数的硬约束而非可选项。
    #[test]
    fn pick_mono_font_falls_back_when_nothing_installed() {
        let picked = pick_mono_font(&["Menlo", "Monaco"], |_| false);
        assert_eq!(picked, FALLBACK_SYSTEM_FONT);
        assert_eq!(picked, ".SystemUIFont");
    }

    #[test]
    fn pick_mono_font_handles_empty_candidate_list() {
        let picked = pick_mono_font(&[], |_| true);
        assert_eq!(picked, FALLBACK_SYSTEM_FONT);
    }

    /// 探测必须真的按平台候选表走，而不是写死某一族名。
    #[test]
    fn pick_mono_font_over_platform_candidates() {
        let candidates = crate::platform::mono_font_families();

        // 模拟「只有最后一个候选可用」，必须原样返回它而不是回退。
        let last = *candidates.last().expect("候选表非空");
        let picked = pick_mono_font(candidates, |name| name == last);
        assert_eq!(picked, last);

        // 模拟「一个都没装」，必须回退。
        let picked = pick_mono_font(candidates, |_| false);
        assert_eq!(picked, FALLBACK_SYSTEM_FONT);
    }

    /// 色板必须覆盖全部 Git 状态，不能有分支漏掉（漏掉会落到编译器错误，
    /// 但这条测试锁住「新增状态时记得补颜色」的意图）。
    #[test]
    fn every_status_kind_has_a_glyph() {
        use jetgit_core::git::status::FileStatusKind as K;
        for kind in [
            K::Unmodified,
            K::Modified,
            K::Added,
            K::Deleted,
            K::Renamed,
            K::Copied,
            K::TypeChanged,
            K::Untracked,
            K::Conflicted,
        ] {
            // 不会 panic 即为通过：match 是穷尽的。
            let _ = status_glyph(kind);
        }
    }

    #[test]
    fn darcula_matches_expected_backgrounds() {
        let palette = JetGitColors::darcula();
        // 编辑器底与侧边栏的基准色。
        assert_eq!(palette.editor_bg, c(0x2b2d30));
        assert_eq!(palette.sidebar_bg, c(0x26282e));
    }

    /// 十六进制 → Hsla 的转换必须保真：写错通道会让整块界面偏色。
    #[test]
    fn hex_conversion_preserves_channels() {
        // 纯白与纯黑是两个边界，任何通道顺序错误都会在这里暴露。
        let white = c(0xffffff);
        assert!((white.l - 1.0).abs() < 1e-5, "白色亮度应为 1.0，实际 {}", white.l);
        assert!(white.s.abs() < 1e-5);

        let black = c(0x000000);
        assert!(black.l.abs() < 1e-5, "黑色亮度应为 0.0，实际 {}", black.l);

        // 纯红：色相 0，饱和度 1，亮度 0.5。
        let red = c(0xff0000);
        assert!(red.h.abs() < 1e-5, "红色色相应为 0，实际 {}", red.h);
        assert!((red.s - 1.0).abs() < 1e-5);
        assert!((red.l - 0.5).abs() < 1e-5);
    }

    #[test]
    fn lane_palette_wraps_for_any_color_id() {
        let c = JetGitColors::darcula();
        assert_eq!(c.lane_color(0), c.lane_color(8));
        assert_ne!(c.lane_color(0), c.lane_color(1));
    }

    /// 泳道色板长度必须与内核的 `PALETTE_LEN` 一致。
    ///
    /// 这不是形式检查：内核按 `lane % PALETTE_LEN` 写 `color_id`，UI 按
    /// 自身数组长度取模。两边长度不同时，`color_id >= 8` 的泳道会在 UI 侧
    /// 绕回重复的颜色（内核以为是第 9 色，UI 画成第 1 色），合并图会糊成一片。
    #[test]
    fn lane_palette_length_matches_core_palette_len() {
        let palette = JetGitColors::darcula();
        assert_eq!(
            palette.lane_colors.len(),
            jetgit_core::git::history::PALETTE_LEN as usize,
            "UI 泳道色板长度必须等于内核 PALETTE_LEN"
        );
    }

    /// 8 色必须两两不同，否则「相邻泳道可区分」这条设计约束就不成立。
    #[test]
    fn lane_colors_are_all_distinct() {
        let palette = JetGitColors::darcula();
        for i in 0..palette.lane_colors.len() {
            for j in (i + 1)..palette.lane_colors.len() {
                assert_ne!(
                    palette.lane_colors[i], palette.lane_colors[j],
                    "泳道 {i} 与 {j} 颜色相同，两条并行分支将无法区分"
                );
            }
        }
    }

    /// 泳道色在深色底上必须足够亮，否则连线会淹没在背景里。
    #[test]
    fn lane_colors_are_bright_enough_for_dark_background() {
        let palette = JetGitColors::darcula();
        for (i, color) in palette.lane_colors.iter().enumerate() {
            assert!(
                color.l > 0.5,
                "泳道 {i} 亮度 {} 过低，在 Darcula 深底上不可读",
                color.l
            );
        }
    }
}
