//! 平台差异收敛：修饰键、路径归一化与数据目录。

pub mod menus;

/// 主修饰键的语义名。
///
/// 代码里一律用 [`Modifiers::primary`] 判断，不写死 `Cmd` 或 `Ctrl`。
/// 这样同一份快捷键注册在 macOS 与 Windows/Linux 上都能用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimaryModifier {
    /// macOS 的 ⌘。
    Meta,
    /// Windows / Linux 的 Ctrl。
    Control,
}

impl PrimaryModifier {
    /// 当前平台的主修饰键。
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Meta
        } else {
            Self::Control
        }
    }

    /// 快捷键提示里显示的前缀符号。
    ///
    /// macOS 习惯用 `⌘`，其它平台用 `Ctrl+`。
    pub const fn label(self) -> &'static str {
        match self {
            Self::Meta => "⌘",
            Self::Control => "Ctrl+",
        }
    }
}

/// 把路径归一化成「相对路径 + `/` 分隔」的仓库内表示。
///
/// 三件必须处理的事：
/// 1. Windows 的反斜杠统一成正斜杠，否则变更列表与 Diff 的键对不上。
/// 2. 去掉 `./` 前缀与重复分隔符。
/// 3. 越界的 `..` 直接返回 `None`，不静默夹取——静默夹取会让一个越界路径
///    变成合法路径，进而读写到错误的文件。
pub fn normalize_repo_path(input: &str) -> Option<String> {
    let unified = input.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in unified.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                // 上跳一层；已经在顶层则越界。
                if parts.pop().is_none() {
                    return None;
                }
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

/// 从仓库相对路径取显示用的文件名。
pub fn file_name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// 从仓库相对路径取所在目录（不含文件名），根目录返回空串。
pub fn dir_of(path: &str) -> &str {
    match path.rsplit_once('/') {
        Some((dir, _)) => dir,
        None => "",
    }
}

/// 路径是否指向 `.git` 内部。
///
/// 变更列表、文件树都不应展示 `.git` 里的内容，
/// 但 `git status` 不会返回它们，此处是给文件树遍历用的兜底。
pub fn is_git_internal(path: &str) -> bool {
    path == ".git" || path.starts_with(".git/")
}

/// 打开 Finder / 资源管理器定位到文件。
///
/// macOS 用 `open -R`（在 Finder 里选中该文件），
/// 其它平台退化为打开所在目录。失败时不 panic——这是便利功能，
/// 打不开不应该让应用崩溃。
pub fn reveal_in_file_manager(full_path: &std::path::Path) -> bool {
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        c.arg("-R").arg(full_path);
        c
    } else if cfg!(target_os = "windows") {
        let mut c = std::process::Command::new("explorer");
        c.arg(format!("/select,{}", full_path.display()));
        c
    } else {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(full_path.parent().unwrap_or(full_path));
        c
    };

    cmd.stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primary_modifier_matches_platform() {
        let m = PrimaryModifier::current();
        if cfg!(target_os = "macos") {
            assert_eq!(m, PrimaryModifier::Meta);
            assert_eq!(m.label(), "⌘");
        } else {
            assert_eq!(m, PrimaryModifier::Control);
            assert_eq!(m.label(), "Ctrl+");
        }
    }

    #[test]
    fn normalizes_separators_and_dot_segments() {
        assert_eq!(normalize_repo_path("src/main.rs").as_deref(), Some("src/main.rs"));
        assert_eq!(normalize_repo_path("./src/main.rs").as_deref(), Some("src/main.rs"));
        assert_eq!(normalize_repo_path("src//main.rs").as_deref(), Some("src/main.rs"));
        assert_eq!(
            normalize_repo_path("src\\git\\diff.rs").as_deref(),
            Some("src/git/diff.rs"),
            "Windows 反斜杠必须归一化"
        );
        assert_eq!(normalize_repo_path("a/./b/../c.rs").as_deref(), Some("a/c.rs"));
    }

    #[test]
    fn rejects_paths_escaping_root() {
        assert_eq!(normalize_repo_path("../etc/passwd"), None);
        assert_eq!(normalize_repo_path("a/../../x"), None);
        assert_eq!(normalize_repo_path(""), None);
        assert_eq!(normalize_repo_path("."), None);
    }

    #[test]
    fn extracts_file_name_and_dir() {
        assert_eq!(file_name_of("src/git/diff.rs"), "diff.rs");
        assert_eq!(file_name_of("README.md"), "README.md");
        assert_eq!(dir_of("src/git/diff.rs"), "src/git");
        assert_eq!(dir_of("README.md"), "");
    }

    #[test]
    fn handles_non_ascii_paths() {
        assert_eq!(
            normalize_repo_path("docs/中文 文档/说明.md").as_deref(),
            Some("docs/中文 文档/说明.md")
        );
        assert_eq!(file_name_of("docs/中文 文档/说明.md"), "说明.md");
    }

    #[test]
    fn detects_git_internal_paths() {
        assert!(is_git_internal(".git"));
        assert!(is_git_internal(".git/HEAD"));
        assert!(is_git_internal(".git/objects/ab/cdef"));
        assert!(!is_git_internal("src/.gitignore"));
        assert!(!is_git_internal("git/mod.rs"));
    }
}
