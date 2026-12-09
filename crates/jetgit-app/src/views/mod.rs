//! 自研视图。
//!
//! Commit 拓扑图与三方合并 UI 不在本阶段范围内，因此这里只有可勾选 Diff 一个视图。

pub mod editable_diff;

pub use editable_diff::{DiffEvent, DiffMode, DiffSelection, EditableDiff, Side};
