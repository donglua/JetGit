//! JetGit GPUI 桌面壳（RFC-002）。
//!
//! 模块依赖方向是单向的，从上到下逐层依赖，禁止反向引用：
//!
//! ```text
//! main.rs（入口：启动平台、装菜单、开窗）
//!    │
//!    ├── workbench/   （Dock 装配、文件树、变更、Quick Open、状态栏、底栏）
//!    ├── views/       （可勾选 Side-by-Side Diff）
//!    │        │
//!    │        ▼
//!    ├── state.rs     （RepoStore / TabStore / GitLogStore / UndoRing / 后台调度）
//!    │        │
//!    ▼        ▼
//! ui_kit/  platform/   （防腐层与平台差异；不依赖 workbench/views）
//!    │        │
//!    └────────┴──────► jetgit-core（纯 Rust 内核，零 UI 依赖）
//! ```
//!
//! 为什么先有 `lib.rs` 再有 `main.rs`：`cargo test -p jetgit-app` 只能测
//! 库目标。把逻辑放进 `lib.rs` 后，`state.rs` 的模糊匹配、变更树聚合、
//! 撤销环形栈这些纯逻辑就能在没有 GPUI 窗口的情况下单测——否则每跑一次测试
//! 都要先起一个真实窗口。

pub mod platform;
pub mod state;
pub mod workbench;
pub mod views;
pub mod window_manager;
pub mod ui_kit;

pub use state::{GitLogStore, RepoStore, TabStore, UndoRing};
pub use window_manager::WindowManager;
