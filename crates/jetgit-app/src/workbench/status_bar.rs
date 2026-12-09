//! 状态栏：分支、编码（Reopen / Convert）、EOL（LF / CRLF）。
//!
//! 单列一个模块而不是塞进 `dock.rs`，因为它是**唯一**一个
//! 跨"仓库 + 当前文件"两个维度展示状态的地方：左边是仓库级信息（分支、
//! ahead/behind），右边是文件级信息（编码、换行符、大文件降级）。
//!
//! 编码的两个动作要区分清楚，这是最容易混淆的地方：
//!
//! - **Reopen**：只改变解码方式重新读盘，不写盘。用于「文件其实是 GBK」。
//! - **Convert**：把当前内容按新编码写出磁盘。用于「我要把它变成 UTF-8」。
//!
//! 前者可撤销（重开就行），后者不可逆，所以 Convert 必须有二次确认。

use crate::ui_kit::prelude::*;

use crate::state::{sync_summary, RepoStore};
use crate::ui_kit::theme;

/// 状态栏向工作台发出的点击事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StatusBarEvent {
    OpenBottomBar,
    UndoDiscard,
    ToggleLineEnding,
}

impl EventEmitter<StatusBarEvent> for StatusBar {}

/// 状态栏根视图。
pub struct StatusBar {
    repo_store: Entity<RepoStore>,
    /// 当前显示的分支（跨仓库保留最近一次），未打开仓库时为空。
    pub branch: String,
    pub encoding: String,
    pub line_ending: String,
    /// 大文件降级提示；`None` 表示正常。
    pub degrade_reason: Option<String>,
    /// 最近一条失败命令的摘要，点击可展开底栏。
    pub last_failure: Option<String>,
    /// 最近操作提示（Toast）。
    pub toast: Option<String>,
    /// 撤销栈是否非空（非空时在状态栏显示「撤销回滚」）。
    pub can_undo_discard: bool,
    /// 是否正在加载状态。
    pub loading: bool,
}

impl StatusBar {
    pub fn new(repo_store: Entity<RepoStore>) -> Self {
        Self {
            repo_store,
            branch: String::new(),
            encoding: String::new(),
            line_ending: String::new(),
            degrade_reason: None,
            last_failure: None,
            toast: None,
            can_undo_discard: false,
            loading: false,
        }
    }

    /// 从 `RepoStore` 同步一次展示状态。
    ///
    /// 每帧调用一次即可：状态栏字段全是廉价拷贝，没有 I/O。
    /// 之所以不在 `RepoStore` 变化时推送，是因为状态栏要读的数据分散在
    /// 状态、当前文件、日志三处，拉取式同步比分三处推送更不容易漏。
    pub fn sync_from(&mut self, cx: &App) {
        let store = self.repo_store.read(cx);
        self.branch = store.branch_name().to_string();
        self.encoding = store.active_encoding.clone().unwrap_or_default();
        self.line_ending = store.active_line_ending.unwrap_or("").to_string();
        self.loading = store.loading_status;
        self.can_undo_discard = !store.undo_ring.is_empty();
        self.degrade_reason = if store.large_file_mode {
            Some("大文件模式".to_string())
        } else {
            None
        };
    }
}

/// 状态栏右侧的编码标签。
///
/// 大文件降级时显示 `纯文本` 而不是猜测的编码——因为此时高亮已关闭，
/// 显示成 `UTF-8` 会让用户以为语法高亮「坏了」而不是「被有意关掉」。
pub fn encoding_label(encoding: &str, large_file: bool) -> String {
    if large_file {
        return "纯文本（大文件）".to_string();
    }
    if encoding.is_empty() {
        return String::new();
    }
    encoding.to_string()
}

/// EOL 标签。`Mixed` 必须显式提示——混行是很多补丁冲突的根因。
pub fn eol_label(line_ending: &str) -> String {
    match line_ending {
        "LF" => "LF".to_string(),
        "CRLF" => "CRLF".to_string(),
        "Mixed" => "Mixed ⚠".to_string(),
        other => other.to_string(),
    }
}

impl Render for StatusBar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.sync_from(cx);
        let colors = theme::colors(cx);

        let mut left = div().flex().flex_row().items_center().gap_3();

        if self.loading {
            left = left.child(
                div()
                    .text_xs()
                    .text_color(colors.text_muted)
                    .child("读取中…"),
            );
        }

        if !self.branch.is_empty() {
            // 分支 + ahead/behind 合并成一个徽标，节省横向空间。
            let sync = self
                .repo_store
                .read(cx)
                .status
                .as_ref()
                .map(|s| sync_summary(s))
                .unwrap_or_default();
            let label = if sync.is_empty() {
                self.branch.clone()
            } else {
                format!("{} {}", self.branch, sync)
            };
            left = left.child(
                div()
                    .px_2()
                    .rounded_sm()
                    .bg(colors.chrome_bg)
                    .text_xs()
                    .text_color(colors.accent)
                    .child(SharedString::from(label)),
            );
        }

        if let Some(reason) = self.degrade_reason.clone() {
            left = left.child(
                div()
                    .px_2()
                    .rounded_sm()
                    .bg(colors.diff_hunk_bg)
                    .text_xs()
                    .text_color(colors.warning)
                    .child(SharedString::from(reason)),
            );
        }

        if let Some(failure) = self.last_failure.clone() {
            // 失败入口：高亮提醒 + 点击展开底栏。
            left = left.child(
                div()
                    .id("statusbar-failure")
                    .px_2()
                    .rounded_sm()
                    .cursor_pointer()
                    .bg(colors.log_error)
                    .text_xs()
                    .text_color(colors.danger)
                    .child(SharedString::from(failure))
                    .on_click(cx.listener(|_, _, _, cx| {
                        cx.emit(StatusBarEvent::OpenBottomBar);
                    })),
            );
        }

        if let Some(toast) = self.toast.clone() {
            left = left.child(
                div()
                    .px_2()
                    .rounded_sm()
                    .bg(colors.selection_bg)
                    .text_xs()
                    .text_color(colors.text)
                    .child(SharedString::from(toast)),
            );
        }

        if self.can_undo_discard {
            left = left.child(
                div()
                    .id("statusbar-undo-discard")
                    .px_2()
                    .rounded_sm()
                    .cursor_pointer()
                    .bg(colors.diff_hunk_bg)
                    .text_xs()
                    .text_color(colors.accent)
                    .child("撤销回滚 (Cmd+Z)")
                    .on_click(cx.listener(|_, _, _, cx| {
                        cx.emit(StatusBarEvent::UndoDiscard);
                    })),
            );
        }

        let mut right = div().flex().flex_row().items_center().gap_3();

        let enc = encoding_label(&self.encoding, self.degrade_reason.is_some());
        if !enc.is_empty() {
            right = right.child(
                div()
                    .id("statusbar-encoding")
                    .px_2()
                    .rounded_sm()
                    .bg(colors.chrome_bg)
                    .text_xs()
                    .text_color(colors.text_muted)
                    .child(SharedString::from(enc)),
            );
        }

        let eol = eol_label(&self.line_ending);
        if !eol.is_empty() {
            let eol_color = if self.line_ending == "Mixed" {
                colors.warning
            } else {
                colors.text_muted
            };
            right = right.child(
                div()
                    .id("statusbar-eol")
                    .px_2()
                    .rounded_sm()
                    .cursor_pointer()
                    .bg(colors.chrome_bg)
                    .text_xs()
                    .text_color(eol_color)
                    .child(SharedString::from(eol))
                    .on_click(cx.listener(|_, _, _, cx| {
                        cx.emit(StatusBarEvent::ToggleLineEnding);
                    })),
            );
        }

        div()
            .flex()
            .flex_row()
            .items_center()
            .justify_between()
            .w_full()
            .h(px(24.))
            .px_2()
            .bg(colors.chrome_bg)
            .border_t_1()
            .border_color(colors.border)
            .child(left)
            .child(right)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encoding_label_hides_when_unknown() {
        assert_eq!(encoding_label("", false), "");
    }

    #[test]
    fn encoding_label_reports_plain_text_in_large_file_mode() {
        // 关键：大文件模式下必须显示"纯文本"，否则用户会以为高亮坏了。
        assert_eq!(encoding_label("UTF-8", true), "纯文本（大文件）");
    }

    #[test]
    fn eol_label_marks_mixed_with_warning() {
        assert_eq!(eol_label("LF"), "LF");
        assert_eq!(eol_label("CRLF"), "CRLF");
        assert!(eol_label("Mixed").contains("⚠"), "混行必须显式警告");
    }

    #[test]
    fn eol_label_passes_through_unknown() {
        assert_eq!(eol_label(""), "");
        assert_eq!(eol_label("X"), "X");
    }
}
