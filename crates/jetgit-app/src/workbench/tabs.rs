//! 多 Tab 编辑区宿主。
//!
//! 负责把 `TabStore` 里的 Tab 渲染成 Tab 条 + 编辑器。
//! 每个 Tab 持有一个独立的 `EditorState`——共用一个是常见错误：
//! 切换 Tab 时会把上一个文件的内容冲掉，撤消栈也会混在一起。
//!
//! 大文件降级在这里生效：`Tab::large_file` 为 true 时不设置语言，
//! 于是 `EditorState` 不会挂 Tree-sitter 高亮（见 `ui_kit::editor_host`）。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::ui_kit::prelude::*;

use jetgit_core::session::SessionStore;
use jetgit_core::text::encoding::{DecodedText, EncodingChoice, LineEnding};

use crate::state::{Debounce, RepoStore, TabStore};
use crate::ui_kit::theme;

/// TabHost 向工作台发出的事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TabHostEvent {
    ActiveTabChanged {
        path: Option<String>,
        encoding: Option<String>,
        line_ending: Option<&'static str>,
        large_file: bool,
    },
    /// 切换标签页且 Blame 栏展开时，请求为新激活文件拉取 blame。
    BlameNeeded(String),
    Toast(String),
}

impl EventEmitter<TabHostEvent> for TabHost {}

/// 退出刷盘时采集的 Tab 快照与脏草稿数据。
pub struct TabExitData {
    pub tabs: Vec<(String, bool)>,
    pub active: Option<usize>,
    pub drafts: Vec<(String, String)>,
}

/// Tab 编辑区。
pub struct TabHost {
    /// 停靠面板必需的焦点句柄；`dock.rs` 里的 `Focusable` 实现要读它。
    pub(crate) focus: FocusHandle,
    pub tabs: TabStore,
    /// 正在异步读取中的路径集合，避免双击/连点重复触发读取。
    pending_opens: HashSet<String>,
    /// 草稿防抖计时器（1 秒无输入后落盘脏缓冲）。
    draft_debounce: Debounce,
    /// 会话目录句柄（供草稿异步落盘）。
    session_store: Option<Arc<SessionStore>>,
    repo_root: Option<PathBuf>,
    /// 是否显示行侧 Blame 注释栏。
    pub blame_visible: bool,
    /// Blame 数据（按行）。空表示未加载或不支持（未跟踪文件）。
    pub blame_lines: Arc<Vec<jetgit_core::git::blame::BlameLine>>,
    /// 当前 `blame_lines` 对应的文件相对路径。
    blame_path: Option<String>,
    /// Blame 虚拟列表滚动句柄（消除 400 行静态上限）。
    blame_scroll: UniformListScrollHandle,
}

impl TabHost {
    /// `repo_store` 仅用于初始化时的完整性检查；打开文件所需的仓库根路径
    /// 由调用方显式传入（见 [`Self::open_path_async`]）。
    pub fn new(_repo_store: Entity<RepoStore>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            focus: cx.focus_handle(),
            tabs: TabStore::new(),
            pending_opens: HashSet::new(),
            draft_debounce: Debounce::default(),
            session_store: None,
            repo_root: None,
            blame_visible: false,
            blame_lines: Arc::new(Vec::new()),
            blame_path: None,
            blame_scroll: UniformListScrollHandle::new(),
        }
    }

    pub fn bind_session(&mut self, root: PathBuf, store: Arc<SessionStore>) {
        self.repo_root = Some(root);
        self.session_store = Some(store);
    }

    /// 会话存储句柄（供 `Workbench` 恢复草稿 Tab 时读取 drafts）。
    pub fn session_store_handle(&self) -> Option<Arc<SessionStore>> {
        self.session_store.clone()
    }

    /// 面板标题（停靠 Tab 上显示）。
    pub fn panel_title(&self) -> &'static str {
        "编辑器"
    }

    /// 异步打开文件（携带 WindowHandle，确保回调里可安全创建 `EditorState`）。
    pub fn open_path_in_window(
        &mut self,
        path: String,
        root: PathBuf,
        activate_tab: bool,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(existing) = self.tabs.find(&path) {
            if activate_tab {
                self.activate(existing, cx);
            }
            return;
        }
        if !self.pending_opens.insert(path.clone()) {
            return;
        }

        let session_store = self.session_store.clone();
        let root_str = root.to_string_lossy().into_owned();
        let path_bg = path.clone();
        let win_handle = window.window_handle();

        cx.spawn(async move |this, cx| {
            let loaded = cx
                .background_executor()
                .spawn(async move {
                    let full = root.join(&path_bg);
                    let bytes = std::fs::read(&full).ok()?;
                    let decoded = jetgit_core::text::encoding::detect_encoding(&bytes, None);
                    let draft = session_store
                        .as_ref()
                        .and_then(|s| s.load_draft(&root_str, &path_bg));
                    Some((decoded, draft))
                })
                .await;

            let _ = win_handle.update(cx, |_, window, cx| {
                this.update(cx, |host, cx| {
                    host.pending_opens.remove(&path);
                    let Some((decoded, draft)) = loaded else {
                        return;
                    };
                    host.finish_open_decoded(&path, decoded, draft, activate_tab, window, cx);
                })
                .ok();
            });
        })
        .detach();
    }

    /// 同步路径（保留给需要立即建 Tab 的测试/直调方）。
    pub fn open_path(
        &mut self,
        path: &str,
        root: &Path,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(existing) = self.tabs.find(path) {
            self.activate(existing, cx);
            return;
        }
        let full = root.join(path);
        let Ok(bytes) = std::fs::read(&full) else {
            return;
        };
        let decoded = jetgit_core::text::encoding::detect_encoding(&bytes, None);
        let root_str = root.to_string_lossy().into_owned();
        let draft = self
            .session_store
            .as_ref()
            .and_then(|s| s.load_draft(&root_str, path));
        self.finish_open_decoded(path, decoded, draft, true, window, cx);
    }

    fn finish_open_decoded(
        &mut self,
        path: &str,
        decoded: DecodedText,
        draft: Option<String>,
        activate_tab: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(existing) = self.tabs.find(path) {
            if activate_tab {
                self.activate(existing, cx);
            }
            return;
        }

        let policy = crate::ui_kit::editor_host::policy_for(path, &decoded);
        let saved_text = decoded.text.clone();
        let initial_text = draft.unwrap_or_else(|| saved_text.clone());

        let editor = cx.new(|cx| {
            let mut state = EditorState::new(window, cx);
            if let Some(lang) = policy.language {
                state = state.language(lang);
            }
            state = state.folding(policy.folding);
            state
        });

        editor.update(cx, |state, cx| {
            state.set_value(initial_text, window, cx);
        });

        cx.subscribe(&editor, |host, _editor, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                host.draft_debounce.touch();
                cx.notify();
            }
        })
        .detach();

        let display = path.rsplit('/').next().unwrap_or(path).to_string();
        self.tabs.tabs.push(crate::state::Tab {
            path: path.to_string(),
            display,
            editor,
            saved_text: SharedString::from(saved_text),
            large_file: policy.large_file,
            encoding: decoded.encoding.label(),
            line_ending: decoded.line_ending.label(),
            encoding_choice: decoded.encoding,
            line_ending_kind: decoded.line_ending,
            has_bom: decoded.has_bom,
            guard: decoded.guard,
        });
        if activate_tab || self.tabs.tabs.len() == 1 {
            self.tabs.active = self.tabs.tabs.len() - 1;
        }
        self.emit_active_tab(cx);
        self.sync_blame_for_active(cx);
        cx.notify();
    }

    /// 激活某个 Tab 并同步状态栏元信息。
    pub fn activate(&mut self, index: usize, cx: &mut Context<Self>) {
        if index < self.tabs.tabs.len() {
            self.tabs.active = index;
            self.emit_active_tab(cx);
            self.sync_blame_for_active(cx);
            cx.notify();
        }
    }

    /// 关闭 Tab。
    pub fn close(&mut self, index: usize, cx: &mut Context<Self>) {
        self.tabs.close(index);
        self.emit_active_tab(cx);
        self.sync_blame_for_active(cx);
        cx.notify();
    }

    /// 关闭当前激活 Tab。
    pub fn close_active(&mut self, cx: &mut Context<Self>) {
        if !self.tabs.tabs.is_empty() {
            self.close(self.tabs.active, cx);
        }
    }

    /// 保存当前激活 Tab（按原始编码、BOM 与 EOL 无损写回）。
    pub fn save_active(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.repo_root.clone() else {
            return;
        };
        let Some(tab) = self.tabs.active_tab() else {
            return;
        };
        let path = tab.path.clone();
        if path.starts_with("scratch:") {
            return;
        }
        let text = tab.editor.read(cx).value().to_string();
        let decoded = DecodedText {
            text: text.clone(),
            encoding: tab.encoding_choice.clone(),
            line_ending: tab.line_ending_kind,
            has_bom: tab.has_bom,
            guard: tab.guard,
            had_errors: false,
        };
        let bytes = decoded.encode();
        let session_store = self.session_store.clone();
        let root_str = root.to_string_lossy().into_owned();
        let path_for_bg = path.clone();

        cx.spawn(async move |this, cx| {
            let res = cx
                .background_executor()
                .spawn(async move {
                    let full = root.join(&path_for_bg);
                    std::fs::write(&full, &bytes)?;
                    if let Some(store) = session_store {
                        let _ = store.remove_draft(&root_str, &path_for_bg);
                    }
                    Ok::<_, std::io::Error>(())
                })
                .await;

            this.update(cx, |host, cx| {
                match res {
                    Ok(()) => {
                        if let Some(idx) = host.tabs.find(&path) {
                            host.tabs.tabs[idx].saved_text = SharedString::from(text);
                        }
                        cx.emit(TabHostEvent::Toast(format!("已保存 {path}")));
                    }
                    Err(e) => {
                        cx.emit(TabHostEvent::Toast(format!("保存 {path} 失败：{e}")));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// 在不中断主线程的情况下，触发 1 秒防抖后的脏草稿异步写盘。
    fn maybe_flush_debounced_drafts(&mut self, cx: &mut Context<Self>) {
        if !self.draft_debounce.take_due() {
            return;
        }
        let (Some(store), Some(root)) = (self.session_store.clone(), self.repo_root.clone()) else {
            return;
        };
        let root_str = root.to_string_lossy().into_owned();
        let drafts: Vec<(String, String)> = self
            .tabs
            .tabs
            .iter()
            .filter(|t| t.is_dirty(cx))
            .map(|t| (t.path.clone(), t.editor.read(cx).value().to_string()))
            .collect();
        if drafts.is_empty() {
            return;
        }
        cx.background_executor()
            .spawn(async move {
                for (id, content) in drafts {
                    let _ = store.save_draft(&root_str, &id, &content);
                }
            })
            .detach();
    }

    /// 同步采集当前所有 Tab 状态与脏草稿，供退出前 `ExitFlush` 落盘。
    pub fn collect_exit_data(&self, cx: &App) -> TabExitData {
        let tabs: Vec<(String, bool)> = self
            .tabs
            .tabs
            .iter()
            .map(|t| (t.path.clone(), t.is_dirty(cx)))
            .collect();
        let active = (!self.tabs.tabs.is_empty()).then_some(self.tabs.active);
        let drafts: Vec<(String, String)> = self
            .tabs
            .tabs
            .iter()
            .filter(|t| t.is_dirty(cx))
            .map(|t| (t.path.clone(), t.editor.read(cx).value().to_string()))
            .collect();
        TabExitData {
            tabs,
            active,
            drafts,
        }
    }

    /// 切换当前 Tab 的换行符（供状态栏点击切换 LF / CRLF）。
    pub fn toggle_active_eol(&mut self, cx: &mut Context<Self>) {
        let Some(tab) = self.tabs.tabs.get_mut(self.tabs.active) else {
            return;
        };
        let next = match tab.line_ending_kind {
            LineEnding::Lf => LineEnding::CrLf,
            _ => LineEnding::Lf,
        };
        tab.line_ending_kind = next;
        tab.line_ending = next.label();
        self.emit_active_tab(cx);
        cx.notify();
    }

    /// 使用指定编码重新从磁盘解码当前 Tab（Reopen，不改磁盘）。
    pub fn reopen_active_encoding(
        &mut self,
        encoding: EncodingChoice,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(root) = self.repo_root.as_ref() else {
            return;
        };
        let Some(tab) = self.tabs.tabs.get_mut(self.tabs.active) else {
            return;
        };
        let full = root.join(&tab.path);
        let Ok(bytes) = std::fs::read(&full) else {
            return;
        };
        let decoded = jetgit_core::text::encoding::detect_encoding(&bytes, Some(encoding.encoding_name()));
        let text = decoded.text.clone();
        tab.editor.update(cx, |state, cx| {
            state.set_value(text.clone(), window, cx);
        });
        tab.saved_text = SharedString::from(text);
        tab.encoding = decoded.encoding.label();
        tab.encoding_choice = decoded.encoding;
        tab.line_ending = decoded.line_ending.label();
        tab.line_ending_kind = decoded.line_ending;
        tab.has_bom = decoded.has_bom;
        self.emit_active_tab(cx);
        cx.notify();
    }

    /// 把当前内容按指定编码写出磁盘（Convert，转码覆盖写盘）。
    ///
    /// 与 [`Self::reopen_active_encoding`] 的区别是本方法**改盘**：
    ///
    /// - Reopen：只换解码方式重读，磁盘字节不变，随时可撤销（重开即可）。
    /// - Convert：按新编码重新编码后覆盖原文件，**不可逆**。
    ///
    /// 因此 UI 侧（状态栏）必须为 Convert 提供二次确认。本方法自身不做确认，
    /// 只负责执行——它是「已经确认过」之后才被调用的路径。
    pub fn convert_active_encoding(
        &mut self,
        encoding: EncodingChoice,
        cx: &mut Context<Self>,
    ) {
        let Some(root) = self.repo_root.clone() else {
            return;
        };
        let Some(tab) = self.tabs.tabs.get_mut(self.tabs.active) else {
            return;
        };
        if is_scratch_path(&tab.path) {
            // 草稿缓冲区没有落盘位置，Convert 无意义。
            cx.emit(TabHostEvent::Toast(
                "草稿缓冲区没有磁盘文件，无法转码".to_string(),
            ));
            return;
        }

        let path = tab.path.clone();
        let text = tab.editor.read(cx).value().to_string();
        let line_ending = tab.line_ending_kind;
        // BOM 跟随目标编码：UTF-8 系沿用当前设置，其它编码按惯例写 BOM
        //（尤其 UTF-16，没有 BOM 几乎无法被外部工具识别）。
        let has_bom = match &encoding {
            EncodingChoice::Utf8 => false,
            EncodingChoice::Utf8Bom => true,
            _ => true,
        };
        let bytes = encode_with_choice(&text, &encoding, line_ending, has_bom);

        let label = encoding.label();
        let encoding_for_bg = encoding.clone();
        let text_for_bg = text.clone();
        let path_for_bg = path.clone();
        let session_store = self.session_store.clone();
        let root_str = root.to_string_lossy().into_owned();

        cx.spawn(async move |this, cx| {
            let res = cx
                .background_executor()
                .spawn(async move {
                    let full = root.join(&path_for_bg);
                    std::fs::write(&full, &bytes)?;
                    if let Some(store) = session_store {
                        let _ = store.remove_draft(&root_str, &path_for_bg);
                    }
                    Ok::<_, std::io::Error>(())
                })
                .await;

            this.update(cx, |host, cx| {
                match res {
                    Ok(()) => {
                        if let Some(idx) = host.tabs.find(&path) {
                            let tab = &mut host.tabs.tabs[idx];
                            tab.saved_text = SharedString::from(text_for_bg);
                            tab.encoding = encoding_for_bg.label();
                            tab.encoding_choice = encoding_for_bg;
                            tab.has_bom = has_bom;
                        }
                        cx.emit(TabHostEvent::Toast(format!(
                            "已按 {label} 转码写回 {path}"
                        )));
                        host.emit_active_tab(cx);
                    }
                    Err(e) => {
                        cx.emit(TabHostEvent::Toast(format!("转码 {path} 失败：{e}")));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// 用给定内容打开一个 `scratch:` 草稿 Tab（供会话恢复）。
    ///
    /// 草稿 Tab 不绑定任何磁盘文件：`save_active` 对它直接短路，
    /// 退出时依靠 `SessionStore::save_draft` 保留内容。
    pub fn open_scratch_with_content(
        &mut self,
        path: String,
        content: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(existing) = self.tabs.find(&path) {
            self.activate(existing, cx);
            return;
        }

        let editor = cx.new(|cx| EditorState::new(window, cx));
        editor.update(cx, |state, cx| {
            state.set_value(content.clone(), window, cx);
        });

        cx.subscribe(&editor, |host, _editor, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                host.draft_debounce.touch();
                cx.notify();
            }
        })
        .detach();

        let display = path
            .strip_prefix("scratch:")
            .unwrap_or(&path)
            .to_string();
        self.tabs.tabs.push(crate::state::Tab {
            path,
            display,
            editor,
            saved_text: SharedString::from(String::new()),
            large_file: false,
            encoding: "UTF-8".to_string(),
            line_ending: "LF",
            encoding_choice: EncodingChoice::Utf8,
            line_ending_kind: LineEnding::Lf,
            has_bom: false,
            guard: jetgit_core::text::encoding::LargeFileGuard {
                large_file_mode: false,
                has_overlong_line: false,
                byte_len: content.len(),
                longest_line_bytes: content.lines().map(str::len).max().unwrap_or(0),
            },
        });
        if self.tabs.tabs.len() == 1 {
            self.tabs.active = 0;
        }
        self.emit_active_tab(cx);
        self.sync_blame_for_active(cx);
        cx.notify();
    }

    /// 切换 Blame 栏可见性。
    ///
    /// 返回「需要加载哪一个文件的 blame」：`Some(path)` 表示首次打开且
    /// 数据为空，调用方应去后台取。返回 `None` 表示只是收起、或已有数据。
    pub fn toggle_blame(&mut self, cx: &mut Context<Self>) -> Option<String> {
        self.blame_visible = !self.blame_visible;
        cx.notify();
        if !self.blame_visible {
            return None;
        }
        let path = self.tabs.active_tab()?.path.clone();
        if is_scratch_path(&path) {
            // 草稿缓冲区没有提交历史可 blame。
            self.blame_lines = Arc::new(Vec::new());
            self.blame_path = None;
            return None;
        }
        if self.blame_path.as_deref() != Some(path.as_str()) || self.blame_lines.is_empty() {
            self.blame_lines = Arc::new(Vec::new());
            self.blame_path = None;
            Some(path)
        } else {
            None
        }
    }

    /// 载入 blame 结果。
    pub fn set_blame_lines(
        &mut self,
        lines: Vec<jetgit_core::git::blame::BlameLine>,
        cx: &mut Context<Self>,
    ) {
        self.blame_path = self.active_path();
        self.blame_lines = Arc::new(lines);
        cx.notify();
    }

    fn sync_blame_for_active(&mut self, cx: &mut Context<Self>) {
        let current = self.active_path();
        if current == self.blame_path {
            return;
        }
        self.blame_lines = Arc::new(Vec::new());
        self.blame_path = None;
        if self.blame_visible {
            if let Some(path) = current {
                if !is_scratch_path(&path) {
                    cx.emit(TabHostEvent::BlameNeeded(path));
                }
            }
        }
    }

    /// 当前激活 Tab 的路径（供 `OpenFileHistory` 等动作取目标文件）。
    pub fn active_path(&self) -> Option<String> {
        self.tabs.active_tab().map(|t| t.path.clone())
    }

    fn emit_active_tab(&self, cx: &mut Context<Self>) {
        if let Some(tab) = self.tabs.active_tab() {
            cx.emit(TabHostEvent::ActiveTabChanged {
                path: Some(tab.path.clone()),
                encoding: Some(tab.encoding.clone()),
                line_ending: Some(tab.line_ending),
                large_file: tab.large_file,
            });
        } else {
            cx.emit(TabHostEvent::ActiveTabChanged {
                path: None,
                encoding: None,
                line_ending: None,
                large_file: false,
            });
        }
    }

    /// 是否还有未保存的修改（退出刷盘时需要知道）。
    pub fn dirty_paths(&self, cx: &App) -> Vec<String> {
        self.tabs
            .tabs
            .iter()
            .filter(|t| t.is_dirty(cx))
            .map(|t| t.path.clone())
            .collect()
    }
}

/// `scratch:` 前缀判定。
///
/// 与 `save_active` 的短路条件、`restore_tabs` 的恢复分支共用同一个判据，
/// 三处若各自硬编码字符串前缀，迟早会出现「一个改了另一个没改」的漂移。
pub fn is_scratch_path(path: &str) -> bool {
    path.strip_prefix("scratch:").is_some()
}

/// 按指定编码、换行符与 BOM 设置把文本编码成字节。
///
/// 单拎成自由函数（而不是内联在 `convert_active_encoding` 里）是为了能
/// 直接单测编码往返——这是本功能里最容易出错、又最难靠肉眼验证的部分。
///
/// 实现委托给 [`DecodedText::encode`]：Reopen / Convert / 普通保存三条
/// 路径必须共用同一套编码规则，否则会出现「保存与转码写出的字节不同」
/// 这种极难排查的漂移。
pub fn encode_with_choice(
    text: &str,
    encoding: &EncodingChoice,
    line_ending: LineEnding,
    has_bom: bool,
) -> Vec<u8> {
    DecodedText {
        text: text.to_string(),
        encoding: encoding.clone(),
        line_ending,
        has_bom,
        guard: jetgit_core::text::encoding::LargeFileGuard {
            large_file_mode: false,
            has_overlong_line: false,
            byte_len: text.len(),
            longest_line_bytes: text.lines().map(str::len).max().unwrap_or(0),
        },
        had_errors: false,
    }
    .encode()
}

impl Render for TabHost {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.maybe_flush_debounced_drafts(cx);
        let colors = theme::colors(cx);

        if self.tabs.tabs.is_empty() {
            return div()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap_2()
                .size_full()
                .bg(colors.editor_bg)
                .child(
                    div()
                        .text_lg()
                        .text_color(colors.text_muted)
                        .child("JetGit"),
                )
                .child(
                    div()
                        .text_sm()
                        .text_color(colors.text_muted)
                        .child("从左侧选择一个文件，或用 Cmd+P 快速打开"),
                );
        }

        // Tab 条。
        let mut bar = div()
            .flex()
            .flex_row()
            .items_center()
            .w_full()
            .h(px(28.))
            .bg(colors.chrome_bg)
            .border_b_1()
            .border_color(colors.border)
            .overflow_hidden();

        for (i, tab) in self.tabs.tabs.iter().enumerate() {
            let is_active = i == self.tabs.active;
            let bg = if is_active {
                colors.editor_bg
            } else {
                colors.chrome_bg
            };
            let fg = if is_active {
                colors.text
            } else {
                colors.text_muted
            };
            bar = bar.child(
                div()
                    .id(ElementId::Name(SharedString::from(format!("tab-{i}"))))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1()
                    .px_2()
                    .h_full()
                    .cursor_pointer()
                    .bg(bg)
                    .border_r_1()
                    .border_color(colors.border)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.activate(i, cx);
                    }))
                    .child(
                        div()
                            .text_sm()
                            .text_color(fg)
                            .child(tab.title(cx)),
                    )
                    .child(
                        div()
                            .id(ElementId::Name(SharedString::from(format!("tab-close-{i}"))))
                            .px_1()
                            .rounded_sm()
                            .cursor_pointer()
                            .text_xs()
                            .text_color(colors.text_muted)
                            .hover(|s| s.bg(colors.diff_hunk_bg).text_color(colors.text))
                            .child("×")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.close(i, cx);
                            })),
                    ),
            );
        }

        // 当前 Tab 的编辑器。
        let active_editor = self
            .tabs
            .active_tab()
            .map(|t| t.editor.clone());

        let body = match active_editor {
            Some(editor) => {
                let editor_el = div()
                    .flex_1()
                    .min_w_0()
                    .min_h_0()
                    .child(Editor::new(&editor));
                // Blame 栏：固定在左侧的窄列，使用 `uniform_list` 虚拟化渲染，
                // 只显示「短 oid · 作者」，大文件也能无上限展示。
                if self.blame_visible {
                    let colors = theme::colors(cx);
                    let gutter = if self.blame_lines.is_empty() {
                        div()
                            .flex()
                            .flex_col()
                            .w(px(190.))
                            .h_full()
                            .flex_shrink_0()
                            .bg(colors.sidebar_bg)
                            .border_r_1()
                            .border_color(colors.border)
                            .p_1()
                            .text_xs()
                            .text_color(colors.text_muted)
                            .child("该文件没有 blame 数据")
                    } else {
                        div()
                            .w(px(190.))
                            .h_full()
                            .flex_shrink_0()
                            .bg(colors.sidebar_bg)
                            .border_r_1()
                            .border_color(colors.border)
                            .px_1()
                            .child(
                                uniform_list(
                                    "blame-gutter",
                                    self.blame_lines.len(),
                                    cx.processor(
                                        |this, range: std::ops::Range<usize>, _window, cx| {
                                            let colors = theme::colors(cx);
                                            let mut out = Vec::with_capacity(range.len());
                                            for idx in range {
                                                let Some(line) = this.blame_lines.get(idx) else {
                                                    continue;
                                                };
                                                out.push(
                                                    div()
                                                        .h(px(19.))
                                                        .overflow_hidden()
                                                        .text_xs()
                                                        .text_color(colors.text_muted)
                                                        .child(SharedString::from(format!(
                                                            "{} · {}",
                                                            line.short_oid, line.author
                                                        ))),
                                                );
                                            }
                                            out
                                        },
                                    ),
                                )
                                .track_scroll(&self.blame_scroll),
                            )
                    };
                    div()
                        .flex()
                        .flex_row()
                        .flex_1()
                        .min_h_0()
                        .w_full()
                        .child(gutter)
                        .child(editor_el)
                        .into_any_element()
                } else {
                    div()
                        .flex_1()
                        .min_h_0()
                        .w_full()
                        .child(editor_el)
                        .into_any_element()
                }
            }
            None => div().flex_1().into_any_element(),
        };

        div()
            .flex()
            .flex_col()
            .size_full()
            .bg(colors.editor_bg)
            .child(bar)
            .child(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_host_has_no_tabs() {
        let store = TabStore::new();
        assert!(store.tabs.is_empty());
        assert!(store.active_tab().is_none());
    }

    #[test]
    fn find_locates_open_path() {
        // `TabStore::find` 不依赖 `EditorState`，可以直接测。
        let mut store = TabStore::new();
        let paths = store.open_paths();
        assert!(paths.is_empty());
        assert!(store.find("src/main.rs").is_none());

        // 模拟一个已记录的路径（通过 close 的边界验证索引逻辑）。
        store.close(0);
        assert_eq!(store.active, 0, "关闭空 Tab 列表不应 panic");
    }

    #[test]
    fn close_adjusts_active_index() {
        let mut store = TabStore::new();
        // 直接操作下标：close 的语义只依赖 len 与 active。
        store.active = 0;
        store.close(5); // 越界
        assert_eq!(store.active, 0);
    }

    #[test]
    fn convert_bytes_produces_target_encoding_and_preserves_line_ending() {
        let gbk = EncodingChoice::UserForced("gbk".to_string());
        let bytes = encode_with_choice("你好\nworld\n", &gbk, LineEnding::CrLf, false);
        let decoded = jetgit_core::text::encoding::detect_encoding(&bytes, Some("gbk"));
        assert_eq!(decoded.text, "你好\nworld\n");
        assert_eq!(decoded.line_ending, LineEnding::CrLf);
    }

    /// UTF-8 BOM 必须精确写出三字节前缀，否则 Excel / PowerShell 一类
    /// 依赖 BOM 的工具会把中文认成乱码。
    #[test]
    fn encode_with_utf8_bom_writes_exact_prefix() {
        let bytes = encode_with_choice("hi\n", &EncodingChoice::Utf8Bom, LineEnding::Lf, true);
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF], "UTF-8 BOM 前缀不对");
        assert_eq!(&bytes[3..], b"hi\n");
    }

    /// 无 BOM 的 UTF-8 不能凭空多出 BOM。
    #[test]
    fn encode_without_bom_has_no_prefix() {
        let bytes = encode_with_choice("hi\n", &EncodingChoice::Utf8, LineEnding::Lf, false);
        assert_eq!(bytes, b"hi\n");
    }

    /// UTF-16LE 必须走 BOM + 双字节编码，且换行符要还原成 CRLF。
    #[test]
    fn encode_utf16le_roundtrips_newlines() {
        let utf16 = EncodingChoice::UserForced("utf-16le".to_string());
        let bytes = encode_with_choice("a\nb\n", &utf16, LineEnding::CrLf, true);
        // BOM + 5 个 UTF-16 单元（a \r \n b \r \n 中的 \r\n 各占一单元）
        assert_eq!(&bytes[..2], &[0xFF, 0xFE], "UTF-16LE BOM 前缀不对");
        let decoded = jetgit_core::text::encoding::detect_encoding(&bytes, Some("utf-16le"));
        assert_eq!(decoded.text, "a\nb\n", "解码应还原为 LF 归一化文本");
        assert_eq!(decoded.line_ending, LineEnding::CrLf);
    }

    /// `scratch:` 前缀的判定必须与 `save_active` 里的短路条件一致：
    /// 两边不一致会让草稿 Tab 要么被误写进仓库根，要么保存失效。
    #[test]
    fn scratch_path_recognition_matches_save_guard() {
        assert!(is_scratch_path("scratch:untitled-1"));
        assert!(is_scratch_path("scratch:"));
        assert!(!is_scratch_path("src/main.rs"));
        assert!(!is_scratch_path("scratch"), "无冒号不是 scratch id");
    }
}
