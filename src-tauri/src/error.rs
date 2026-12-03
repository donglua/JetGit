use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Git command failed ({command}): {stderr}")]
    GitFailed {
        command: String,
        stderr: String,
        exit_code: Option<i32>,
    },
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Not a Git repository: {0}")]
    NotAGitRepo(String),
    #[error("Nothing selected to commit")]
    NothingToCommit,
    #[error("Binary or oversized file: {0}")]
    BinaryOrLargeFile(String),
    #[error("File is not valid UTF-8: {0}")]
    InvalidUtf8(String),
    #[error("Invalid request: {0}")]
    InvalidRequest(String),
    #[error("Repository has unresolved conflicts")]
    ConflictState,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerializedError {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    stderr: Option<String>,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let (code, stderr) = match self {
            AppError::GitFailed { stderr, .. } => ("GIT_FAILED", Some(stderr.clone())),
            AppError::Io(_) => ("IO_ERROR", None),
            AppError::NotAGitRepo(_) => ("NOT_A_GIT_REPO", None),
            AppError::NothingToCommit => ("NOTHING_TO_COMMIT", None),
            AppError::BinaryOrLargeFile(_) => ("BINARY_OR_LARGE", None),
            AppError::InvalidUtf8(_) => ("INVALID_UTF8", None),
            AppError::InvalidRequest(_) => ("INVALID_REQUEST", None),
            AppError::ConflictState => ("CONFLICT_STATE", None),
        };
        SerializedError {
            code,
            message: self.to_string(),
            stderr,
        }
        .serialize(serializer)
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_git_failed_with_stderr() {
        let err = AppError::GitFailed {
            command: "git push".into(),
            stderr: "non-fast-forward".into(),
            exit_code: Some(1),
        };
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "GIT_FAILED");
        assert_eq!(json["stderr"], "non-fast-forward");
    }
}
