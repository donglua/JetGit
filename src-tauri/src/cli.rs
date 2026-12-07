//! `jetgit` command line launcher installation and status detection.
//!
//! The launcher is a generated POSIX `sh` script that is installed into a user
//! writable directory (`~/.local/bin` by default) so that no `sudo` and no extra
//! crate dependency (`dirs`, `open`, `which`) is required. The script pins the
//! path of the running `.app` bundle and hands the resolved absolute target to
//! macOS LaunchServices through `open -a`, which reuses the already running
//! instance and delivers the path through `RunEvent::Opened`.
//!
//! Everything here is platform gated: only macOS installs a launcher today, the
//! other platforms report `supported: false` while keeping the same IPC surface
//! for a future Linux wrapper / Windows `.cmd` shim.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// First line of the generated script; also the ownership marker that guards
/// install/uninstall against clobbering an unrelated user command.
pub const CLI_MARKER: &str = "# JetGit CLI";

/// File name of the installed launcher inside [`default_install_dir`].
pub const CLI_COMMAND_NAME: &str = "jetgit";

/// Shell snippet shown in the settings panel when the install directory is not
/// part of `PATH`.
pub const PATH_HINT: &str = "export PATH=\"$HOME/.local/bin:$PATH\"";

/// Entry separator used by the platform's `PATH` variable.
#[cfg(unix)]
const PATH_LIST_SEPARATOR: char = ':';
#[cfg(windows)]
const PATH_LIST_SEPARATOR: char = ';';

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub supported: bool,
    pub installed: bool,
    pub install_path: Option<String>,
    pub in_path: bool,
    pub path_hint: Option<String>,
}

/// Resolves the user's home directory from `$HOME`.
///
/// `$HOME` is exported by both macOS and Linux shells and needs no extra crate.
fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|home| !home.as_os_str().is_empty())
}

/// `~/.local/bin`, the `PATH` entry that needs no `sudo` on macOS.
pub fn default_install_dir() -> Option<PathBuf> {
    home_dir().map(|home| home.join(".local").join("bin"))
}

/// `~/.local/bin/jetgit`.
pub fn default_install_path() -> Option<PathBuf> {
    default_install_dir().map(|dir| dir.join(CLI_COMMAND_NAME))
}

/// Renders the launcher script for the given app bundle path.
///
/// The result is POSIX `sh` only: every expansion is quoted, the first
/// non-flag argument is turned into an absolute path by `cd`-ing into its
/// directory and asking for the physical working directory, `--` ends flag
/// parsing so a dash-prefixed path can still be opened, and a missing target
/// exits non-zero with a usage hint.
pub fn build_macos_cli_script(app_path: &str) -> String {
    let app = escape_for_double_quotes(app_path);
    format!(
        r#"#!/bin/sh
{CLI_MARKER}
# Installed by JetGit. Opens JetGit, reusing the running app, at an optional path.
# Remove it again from JetGit's Settings panel, or delete this file.
set -u

APP="{app}"

print_usage() {{
    printf '%s\n' 'usage: jetgit [--] [path]' >&2
    printf '%s\n' 'Open JetGit, optionally at the given repository or file path.' >&2
}}

target=
separator_seen=0

for argument in "$@"; do
    if [ "$separator_seen" -eq 1 ]; then
        target=$argument
        break
    fi
    case "$argument" in
        --)
            separator_seen=1
            ;;
        -*)
            # Flags are never treated as a path to open.
            ;;
        *)
            target=$argument
            break
            ;;
    esac
done

if [ -z "$target" ]; then
    exec open -a "$APP"
fi

# A dash-prefixed target such as "-notes" would be read as an option by cd,
# dirname and basename; "./-notes" names the same entry unambiguously.
case "$target" in
    -*) target="./$target" ;;
esac

if [ -d "$target" ]; then
    target_dir=$target
    target_name=
else
    target_dir=$(dirname "$target")
    target_name=$(basename "$target")
fi

if ! absolute_dir=$(cd "$target_dir" 2>/dev/null && pwd -P); then
    printf 'jetgit: no such file or directory: %s\n' "$target" >&2
    print_usage
    exit 1
fi

if [ -z "$target_name" ]; then
    absolute_target=$absolute_dir
elif [ "$absolute_dir" = / ]; then
    absolute_target="/$target_name"
else
    absolute_target="$absolute_dir/$target_name"
fi

if [ ! -e "$absolute_target" ]; then
    printf 'jetgit: no such file or directory: %s\n' "$target" >&2
    print_usage
    exit 1
fi

exec open -a "$APP" "$absolute_target"
"#
    )
}

/// Escapes a value so it can be embedded inside a double quoted `sh` string.
fn escape_for_double_quotes(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len() + 8);
    for character in value.chars() {
        if matches!(character, '\\' | '"' | '$' | '`') {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

/// Reads `path` and reports whether it is one of our launchers.
#[cfg(target_os = "macos")]
fn is_jetgit_script(path: &Path) -> bool {
    std::fs::read(path)
        .map(|bytes| contains_bytes(&bytes, CLI_MARKER.as_bytes()))
        .unwrap_or(false)
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|window| window == needle)
}

/// Writes `script` to `dir/jetgit`, creating `dir` and marking the file `0o755`.
///
/// An existing `jetgit` file is only replaced when it carries [`CLI_MARKER`], so
/// an unrelated user command of the same name is never clobbered.
pub fn install_script_to(dir: &Path, script: &str) -> AppResult<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(CLI_COMMAND_NAME);
    if let Ok(existing) = std::fs::read(&path) {
        if !contains_bytes(&existing, CLI_MARKER.as_bytes()) {
            return Err(AppError::InvalidRequest(format!(
                "{} already exists and is not a JetGit CLI script; move it out of the way first",
                path.display()
            )));
        }
    }
    std::fs::write(&path, script)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(path)
}

/// Removes a previously installed launcher.
///
/// Returns `Ok(false)` when there is nothing to remove or the file at `path` is
/// not ours; it is never deleted in that case.
pub fn uninstall_script_from(path: &Path) -> AppResult<bool> {
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if !metadata.is_file() {
        return Ok(false);
    }
    let existing = match std::fs::read(path) {
        Ok(existing) => existing,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if !contains_bytes(&existing, CLI_MARKER.as_bytes()) {
        return Ok(false);
    }
    std::fs::remove_file(path)?;
    Ok(true)
}

/// Expands a leading `~`, `$HOME` or `${HOME}` so `PATH` entries written either
/// way compare equal.
fn expand_home_reference(entry: &str) -> String {
    let Some(home) = home_dir() else {
        return entry.to_string();
    };
    let home = home.to_string_lossy().into_owned();
    if let Some(rest) = entry.strip_prefix('~') {
        if rest.is_empty() {
            return home;
        }
        if rest.starts_with('/') || rest.starts_with('\\') {
            return format!("{home}{rest}");
        }
        return entry.to_string();
    }
    for prefix in ["$HOME", "${HOME}"] {
        if let Some(rest) = entry.strip_prefix(prefix) {
            if rest.is_empty() {
                return home;
            }
            let separator = if cfg!(windows) { '\\' } else { '/' };
            if rest.starts_with('/') || rest.starts_with(separator) {
                return format!("{home}{rest}");
            }
        }
    }
    entry.to_string()
}

/// Drops trailing separators so `~/.local/bin` matches `~/.local/bin/`, while
/// keeping the filesystem root intact.
fn trim_trailing_separators(value: &str) -> &str {
    let separator = std::path::MAIN_SEPARATOR as u8;
    let mut end = value.len();
    while end > 1 {
        let last = value.as_bytes()[end - 1];
        if last == b'/' || last == separator {
            end -= 1;
        } else {
            break;
        }
    }
    &value[..end]
}

fn normalize_path_entry(entry: &str) -> String {
    let expanded = expand_home_reference(entry);
    trim_trailing_separators(&expanded).to_string()
}

/// Reports whether `dir` is one of the entries of the given `PATH` value.
pub fn is_dir_in_path(dir: &Path, path_env: &str) -> bool {
    let target = normalize_path_entry(&dir.to_string_lossy());
    if target.is_empty() {
        return false;
    }
    path_env
        .split(PATH_LIST_SEPARATOR)
        .filter(|entry| !entry.is_empty())
        .any(|entry| normalize_path_entry(entry) == target)
}

/// Locates the running `.app` bundle.
///
/// Release builds run from `.../JetGit.app/Contents/MacOS/jetgit`, so the first
/// `.app` ancestor of the executable is the bundle. `cargo tauri dev` runs from
/// the target directory instead, which is why the conventional install location
/// is used as a fallback.
#[cfg(target_os = "macos")]
pub fn resolve_app_bundle_path() -> Option<PathBuf> {
    if let Ok(current_exe) = std::env::current_exe() {
        for ancestor in current_exe.ancestors() {
            let is_bundle = ancestor
                .file_name()
                .map(|name| name.to_string_lossy().ends_with(".app"))
                .unwrap_or(false);
            if is_bundle {
                return Some(ancestor.to_path_buf());
            }
        }
    }
    let fallback = PathBuf::from("/Applications/JetGit.app");
    fallback.exists().then_some(fallback)
}

#[cfg(not(target_os = "macos"))]
pub fn resolve_app_bundle_path() -> Option<PathBuf> {
    None
}

/// Install path, ownership and `PATH` detection for the current platform.
pub fn status() -> AppResult<CliStatus> {
    platform_status()
}

#[cfg(target_os = "macos")]
fn platform_status() -> AppResult<CliStatus> {
    let install_path = default_install_path();
    let installed = install_path
        .as_deref()
        .map(is_jetgit_script)
        .unwrap_or(false);
    let path_env = std::env::var("PATH").unwrap_or_default();
    let in_path = default_install_dir()
        .as_deref()
        .map(|dir| is_dir_in_path(dir, &path_env))
        .unwrap_or(false);
    Ok(CliStatus {
        supported: true,
        installed,
        install_path: install_path.map(|path| path.to_string_lossy().into_owned()),
        in_path,
        path_hint: if in_path {
            None
        } else {
            Some(PATH_HINT.to_string())
        },
    })
}

#[cfg(not(target_os = "macos"))]
fn platform_status() -> AppResult<CliStatus> {
    Ok(CliStatus {
        supported: false,
        installed: false,
        install_path: None,
        in_path: false,
        path_hint: None,
    })
}

/// Installs the launcher and returns the refreshed status.
pub fn install() -> AppResult<CliStatus> {
    platform_install()
}

#[cfg(target_os = "macos")]
fn platform_install() -> AppResult<CliStatus> {
    let app_bundle = resolve_app_bundle_path().ok_or_else(|| {
        AppError::InvalidRequest(
            "could not locate the JetGit.app bundle; run this from an installed JetGit build"
                .to_string(),
        )
    })?;
    let install_dir = default_install_dir().ok_or_else(|| {
        AppError::InvalidRequest("could not resolve the home directory from $HOME".to_string())
    })?;
    let script = build_macos_cli_script(&app_bundle.to_string_lossy());
    install_script_to(&install_dir, &script)?;
    status()
}

#[cfg(not(target_os = "macos"))]
fn platform_install() -> AppResult<CliStatus> {
    status()
}

/// Removes the launcher (when it is ours) and returns the refreshed status.
pub fn uninstall() -> AppResult<CliStatus> {
    platform_uninstall()
}

#[cfg(target_os = "macos")]
fn platform_uninstall() -> AppResult<CliStatus> {
    if let Some(path) = default_install_path() {
        uninstall_script_from(&path)?;
    }
    status()
}

#[cfg(not(target_os = "macos"))]
fn platform_uninstall() -> AppResult<CliStatus> {
    status()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;
    use tempfile::TempDir;

    fn sample_script() -> String {
        build_macos_cli_script("/Applications/JetGit.app")
    }

    #[cfg(unix)]
    fn file_mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    fn make_executable(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn builds_script_with_marker_open_command_and_app_path() {
        let script = sample_script();
        let mut lines = script.lines();
        assert_eq!(lines.next(), Some("#!/bin/sh"));
        assert_eq!(lines.next(), Some("# JetGit CLI"));
        assert!(script.contains(CLI_MARKER));
        assert!(script.contains("open -a"));
        assert!(script.contains("/Applications/JetGit.app"));
        assert!(script.contains("APP=\"/Applications/JetGit.app\""));
        assert!(script.contains("exec open -a \"$APP\" \"$absolute_target\""));
        assert!(script.ends_with('\n'));
    }

    #[test]
    fn quotes_app_path_when_building_script() {
        let script = build_macos_cli_script("/tmp/My \"Odd\" $Home.app");
        assert!(script.contains("APP=\"/tmp/My \\\"Odd\\\" \\$Home.app\""));
    }

    #[test]
    fn creates_install_directory_and_writes_executable_script() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path().join(".local/bin");
        assert!(!dir.exists());

        let script = sample_script();
        let path = install_script_to(&dir, &script).unwrap();

        assert_eq!(path, dir.join(CLI_COMMAND_NAME));
        assert!(dir.is_dir());
        assert_eq!(fs::read_to_string(&path).unwrap(), script);
        #[cfg(unix)]
        assert_eq!(file_mode(&path), 0o755);
    }

    #[test]
    fn refuses_to_overwrite_foreign_file() {
        let temp = TempDir::new().unwrap();
        let path = temp.path().join(CLI_COMMAND_NAME);
        let foreign = "#!/bin/sh\necho not jetgit\n";
        fs::write(&path, foreign).unwrap();

        let error = install_script_to(temp.path(), &sample_script()).unwrap_err();
        match error {
            AppError::InvalidRequest(message) => {
                assert!(
                    message.contains(&path.display().to_string()),
                    "message should name the file: {message}"
                );
                assert!(
                    message.contains("JetGit"),
                    "message should explain it is not a JetGit CLI script: {message}"
                );
            }
            other => panic!("expected InvalidRequest, got {other:?}"),
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), foreign);
    }

    #[test]
    fn uninstall_removes_jetgit_script() {
        let temp = TempDir::new().unwrap();
        let path = install_script_to(temp.path(), &sample_script()).unwrap();

        assert!(uninstall_script_from(&path).unwrap());
        assert!(!path.exists());
    }

    #[test]
    fn uninstall_keeps_foreign_file() {
        let temp = TempDir::new().unwrap();
        let path = temp.path().join(CLI_COMMAND_NAME);
        let foreign = "#!/bin/sh\necho not jetgit\n";
        fs::write(&path, foreign).unwrap();

        assert!(!uninstall_script_from(&path).unwrap());
        assert!(path.exists());
        assert_eq!(fs::read_to_string(&path).unwrap(), foreign);
    }

    #[test]
    fn uninstall_missing_file_is_not_an_error() {
        let temp = TempDir::new().unwrap();
        assert!(!uninstall_script_from(&temp.path().join(CLI_COMMAND_NAME)).unwrap());
    }

    #[test]
    fn reinstalling_over_jetgit_script_succeeds() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path().join("bin");
        let first = install_script_to(&dir, &sample_script()).unwrap();

        let updated = build_macos_cli_script("/Applications/JetGit 2.app");
        let second = install_script_to(&dir, &updated).unwrap();

        assert_eq!(first, second);
        assert_eq!(fs::read_to_string(&second).unwrap(), updated);
        #[cfg(unix)]
        assert_eq!(file_mode(&second), 0o755);
    }

    #[test]
    fn detects_directory_in_compound_path() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path();
        let dir_str = dir.to_string_lossy().into_owned();
        let compound = format!("/usr/local/bin:/opt/homebrew/bin:{dir_str}:/usr/bin:/bin");

        assert!(is_dir_in_path(dir, &compound));
        assert!(is_dir_in_path(dir, &format!("{dir_str}/")));
        assert!(is_dir_in_path(Path::new(&format!("{dir_str}/")), &dir_str));
        assert!(!is_dir_in_path(
            Path::new("/definitely/not/on/path"),
            &compound
        ));
        assert!(!is_dir_in_path(dir, ""));
        assert!(!is_dir_in_path(Path::new("/usr/bi"), "/usr/bin"));
        assert!(is_dir_in_path(dir, &format!(":/usr/bin::{dir_str}:")));
    }

    #[test]
    fn expands_home_prefix_when_comparing_path_entries() {
        let Some(home) = home_dir() else {
            return;
        };
        let bin = home.join(".local").join("bin");
        assert!(is_dir_in_path(&bin, "~/.local/bin"));
        assert!(is_dir_in_path(&bin, "/usr/bin:$HOME/.local/bin:/bin"));
        assert!(is_dir_in_path(&bin, "${HOME}/.local/bin/"));
        assert!(is_dir_in_path(&bin, "$HOME/.local/bin"));
    }

    #[test]
    fn default_install_path_uses_command_name() {
        if let Some(path) = default_install_path() {
            assert_eq!(path.file_name().unwrap(), CLI_COMMAND_NAME);
            assert_eq!(path.parent(), default_install_dir().as_deref());
        }
    }

    #[test]
    fn resolved_app_bundle_is_an_app_directory() {
        if let Some(path) = resolve_app_bundle_path() {
            assert!(path.to_string_lossy().ends_with(".app"));
        }
    }

    #[test]
    fn status_reports_consistent_fields() {
        let status = super::status().unwrap();
        #[cfg(target_os = "macos")]
        {
            assert!(status.supported);
            if let Some(path) = status.install_path.as_deref() {
                assert!(path.ends_with(CLI_COMMAND_NAME));
            }
            if status.in_path {
                assert!(status.path_hint.is_none());
            } else {
                assert_eq!(status.path_hint.as_deref(), Some(PATH_HINT));
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            assert!(!status.supported);
            assert!(!status.installed);
            assert!(status.install_path.is_none());
            assert!(!status.in_path);
            assert!(status.path_hint.is_none());
        }
    }

    #[test]
    fn status_serializes_to_camel_case() {
        let status = CliStatus {
            supported: true,
            installed: false,
            install_path: Some("/Users/me/.local/bin/jetgit".into()),
            in_path: true,
            path_hint: None,
        };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["supported"], true);
        assert_eq!(json["installed"], false);
        assert_eq!(json["installPath"], "/Users/me/.local/bin/jetgit");
        assert_eq!(json["inPath"], true);
        assert!(json["pathHint"].is_null());
    }

    #[cfg(unix)]
    #[test]
    fn generated_script_is_valid_posix_sh() {
        let temp = TempDir::new().unwrap();
        let script_path = temp.path().join("jetgit");
        fs::write(&script_path, sample_script()).unwrap();

        let output = std::process::Command::new("/bin/sh")
            .arg("-n")
            .arg(&script_path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[cfg(unix)]
    #[test]
    fn generated_script_opens_absolute_targets_and_skips_flags() {
        let temp = TempDir::new().unwrap();
        let app = temp.path().join("JetGit.app");
        fs::create_dir_all(&app).unwrap();

        let stub_dir = temp.path().join("stub");
        fs::create_dir_all(&stub_dir).unwrap();
        let stub = stub_dir.join("open");
        fs::write(
            &stub,
            "#!/bin/sh\n: > \"$JETGIT_TEST_OPEN_LOG\"\nfor arg in \"$@\"; do printf '%s\\n' \"$arg\" >> \"$JETGIT_TEST_OPEN_LOG\"; done\n",
        )
        .unwrap();
        make_executable(&stub);

        let script_path = temp.path().join(CLI_COMMAND_NAME);
        fs::write(
            &script_path,
            build_macos_cli_script(&app.to_string_lossy()),
        )
        .unwrap();
        make_executable(&script_path);

        let repo = temp.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        let log = temp.path().join("open.log");
        let app_arg = app.to_string_lossy().into_owned();

        let run = |args: &[&str]| -> (bool, String, Vec<String>) {
            // Each invocation starts without a log, so an empty read proves this
            // run never reached `open` rather than showing a previous run's argv.
            let _ = fs::remove_file(&log);
            let output = std::process::Command::new("/bin/sh")
                .arg(&script_path)
                .args(args)
                .current_dir(temp.path())
                .env("PATH", format!("{}:/usr/bin:/bin", stub_dir.display()))
                .env("JETGIT_TEST_OPEN_LOG", &log)
                .output()
                .unwrap();
            let recorded = fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .map(|line| line.to_string())
                .collect();
            (
                output.status.success(),
                String::from_utf8_lossy(&output.stderr).into_owned(),
                recorded,
            )
        };

        let (ok, stderr, recorded) = run(&["--verbose", "repo"]);
        assert!(ok, "stderr: {stderr}");
        assert_eq!(recorded[0], "-a");
        assert_eq!(recorded[1], app_arg);
        assert_eq!(
            recorded[2],
            fs::canonicalize(&repo).unwrap().display().to_string()
        );

        let (ok, stderr, recorded) = run(&["--verbose"]);
        assert!(ok, "stderr: {stderr}");
        assert_eq!(recorded, vec!["-a".to_string(), app_arg.clone()]);

        let (ok, stderr, recorded) = run(&["--", "-missing-dir"]);
        assert!(!ok, "a dash-prefixed path after -- is a target");
        assert!(stderr.contains("-missing-dir"), "stderr: {stderr}");
        assert!(stderr.contains("usage"), "stderr: {stderr}");
        assert!(recorded.is_empty());

        let (ok, stderr, recorded) = run(&["does-not-exist"]);
        assert!(!ok);
        assert!(stderr.contains("does-not-exist"), "stderr: {stderr}");
        assert!(recorded.is_empty());
    }
}
