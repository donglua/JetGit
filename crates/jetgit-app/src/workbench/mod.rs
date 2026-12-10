//! 工作台：Dock 装配、文件树、变更、Quick Open、状态栏、底栏、Tab 宿主。

pub mod bottom_bar;
pub mod branch_popover;
pub mod changes;
pub mod dialog_shell;
pub mod dock;
pub mod file_tree;
pub mod push_dialog;
pub mod quick_open;
pub mod stash;
pub mod status_bar;
pub mod tag_dialog;
pub mod tabs;

pub use bottom_bar::BottomBar;
pub use changes::{ChangesPanel, ChangesViewMode};
pub use dialog_shell as dialog;
pub use dock::{Workbench, WorkbenchEvent};
pub use file_tree::FileTreePanel;
pub use quick_open::QuickOpen;
pub use stash::{StashEvent, StashPanel};
pub use status_bar::StatusBar;
pub use tabs::TabHost;
