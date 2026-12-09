//! [`ui_kit`] 防腐层的统一二次导出。
//!
//! **业务代码禁止直接 `use gpui_kit::...`，也禁止 `use gpui_pre::...`。**
//! 所有第三方 UI 类型必须经这里中转。这样 `gpui-kit` 0.x 的破坏性升级
//! （字段改名、feature 拆分、未来切换到官方 GPUI crate）只需要改这一个目录。
//!
//! 例外：`main.rs` 需要 `gpui_kit::application()` 启动平台、`gpui_kit::init()`
//! 初始化图层，这两处直接引用是必要的——它们是**入口**而非业务渲染代码。

pub mod editor_host;
pub mod theme;

// ---- 基础 UI 类型 ----
pub use gpui_kit::{
    div, entity, img, px, rgb, rgba, relative, size, transparent_black, white, App, AnyElement,
    AnyView, AppContext as _, Bounds, Context, Div, ElementId, Entity, EventEmitter, FocusHandle,
    Focusable, Hsla, InteractiveElement, IntoElement, MouseButton, ParentElement as _, Pixels,
    Render, RenderOnce, SharedString, StatefulInteractiveElement as _, Styled as _, Task, Window,
    WindowOptions,
};

// ---- 组件库（gpui-component） ----
pub use gpui_kit::component::button::{Button, ButtonVariants as _};
pub use gpui_kit::component::checkbox::Checkbox;
pub use gpui_kit::component::dock::{
    register_panel, DockArea, DockAreaState, DockEvent, DockLayout, DockPlacement, Panel,
};
pub use gpui_kit::component::input::{Editor, EditorState, Input, InputEvent, InputState};
pub use gpui_kit::component::label::Label;
pub use gpui_kit::component::list::{List, ListDelegate, ListEvent, ListItem};
pub use gpui_kit::component::theme::Theme;

pub use crate::ui_kit::theme::JetGitColors;

/// 一次性的 UI 图层初始化。
///
/// 包一层是为了让 `main.rs` 不必知道 `gpui_kit::init` 之外还有哪些图层要初始化。
/// 将来 `gpui-kit` 若把初始化拆成多个函数，只改这里。
pub fn init(cx: &mut App) {
    gpui_kit::init(cx);
    theme::install(cx);
}

/// 应用级数据目录。
///
/// macOS 上是 `~/Library/Application Support/JetGit`。
/// 之所以自己拼而不引 `directories` crate：只需要拼装，不需要跨平台路径推导表，
/// 多一个依赖会直接进包体（RFC §2.3 红线 `.dmg <= 15MB`）。
pub fn app_data_dir() -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return std::path::PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("JetGit");
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return std::path::PathBuf::from(appdata).join("JetGit");
        }
    }
    // Linux 与兜底：遵循 XDG Base Directory。
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
        return std::path::PathBuf::from(xdg).join("jetgit");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return std::path::PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("jetgit");
    }
    std::env::temp_dir().join("jetgit")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_data_dir_is_absolute_and_named() {
        let dir = app_data_dir();
        assert!(dir.is_absolute(), "数据目录必须是绝对路径: {dir:?}");
        let name = dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        assert_eq!(name, "jetgit", "目录名应为 jetgit/JetGit");
    }
}
