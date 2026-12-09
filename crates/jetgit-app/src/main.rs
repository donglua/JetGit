//! JetGit 桌面壳（RFC-002 Stage A 最小验证壳）。
//!
//! 本文件当前只做一件事：把 `gpui-kit` 真正拉进编译链路并打开一个窗口，
//! 用于 Go/No-Go 门禁 2（中文 IME）与门禁 3（滚动性能/内存/体积）实测。
//! 完整工作台骨架在 Stage B / C 逐模块补入。

use gpui_kit::*;

struct Placeholder;

impl Render for Placeholder {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().child("JetGit")
    }
}

fn main() {
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            gpui_kit::init(cx);
            gpui_kit::open_window(WindowOptions::default(), cx, |_, cx| {
                cx.new(|_| Placeholder)
            })
            .detach_and_log_err(cx);
        });
}
