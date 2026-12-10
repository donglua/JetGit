//! Git 相关能力：状态解析、Diff 解析、行级补丁合成与 CLI 门面。

pub mod actions;
pub mod align;
pub mod blame;
pub mod diff;
pub mod history;
pub mod merge;
pub mod patch;
pub mod repo;
pub mod stash;
pub mod status;

pub use actions::{BranchEntry, CommandOutcome};
pub use align::{align_file_diff, inline_spans, AlignedDiffRow, AlignedRowKind, AlignedSideCell, InlineSpan};
pub use blame::{parse_blame_porcelain, BlameLine};
pub use history::{assign_lanes, parse_log_output, GraphEdge, GraphRow, HistoryPage, RawCommit};
pub use merge::{build_merge_regions, ConflictResolution, MergeFile, MergeRegion, MergeRegionKind};
pub use diff::{parse_unified_diff, DiffHunk, DiffLine, DiffLineKind, FileDiff};
pub use patch::{
    build_partial_patch, select_by_file_lines, select_entire_file, select_entire_hunk, LineSelection,
    PatchDirection,
};
pub use repo::{resolve_git_program, GitRepo};
pub use stash::{parse_stash_list, StashEntry};
pub use status::{parse_porcelain_v2_z, BranchInfo, FileStatusEntry, FileStatusKind, RepoStatus};
