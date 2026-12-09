use thiserror::Error;

/// 统一的 Git 内核错误类型。
///
/// 设计约束：本 crate 不引入 UI、异步运行时或 HTTP 依赖，因此错误只覆盖
/// 「子进程失败」「输出无法解码」「选中行没有任何可合成变更」三类可预期情况。
#[derive(Debug, Error)]
pub enum GitError {
    #[error("failed to execute git command: {0}")]
    Io(#[from] std::io::Error),

    /// 保留 git 的原始 stderr 与退出码，供上层「Git 命令日志面板」原样回显。
    /// pre-commit hook、SSH 认证、merge 冲突等失败信息都在这里。
    #[error("git command failed (code {code:?}): {stderr}")]
    CommandFailed { code: Option<i32>, stderr: String },

    #[error("invalid utf-8 output from git: {0}")]
    InvalidUtf8(#[from] std::string::FromUtf8Error),

    #[error("no selectable changes found in requested lines")]
    EmptyPatch,
}

pub type Result<T> = std::result::Result<T, GitError>;
