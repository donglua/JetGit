<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="JetGit" />
  <h1>JetGit</h1>
  <p>
    <a href="README.md">中文</a> | <a href="README.en.md">English</a>
  </p>
</div>

JetGit is a lightweight desktop Git workbench for macOS built with Tauri v2 and Rust. It reproduces the daily code-browsing, lightweight editing, and Git commit, diff, history, and 3-way merge workflow of IntelliJ IDEA without requiring a JVM, Gradle, or heavy project indexing.

![The JetGit workbench: directory-grouped changes, an editable side-by-side diff, and the Git Log graph](docs/screenshots/workbench.png)

## Key Features

### Project Tree & Code Editor

- **Lazy-Loaded Directory Tree**: Open any local folder, switch between recent repositories, and toggle visibility for `.gitignore`-ignored files.
- **Quick Open & Find in Files**: Fuzzy-match and jump to repository files (`Cmd+P` / `Cmd+Shift+O`), or search across tracked and working files (`Cmd+Shift+F`) with case sensitivity, glob filters, and jump-to-line navigation.
- **File Management**: Create files and folders, rename, delete, and reveal entries in Finder.
- **Multi-Tab Code Editor**: Powered by CodeMirror 6 with Dark (Darcula), Light, and System themes, supporting preview and pinned tabs, line numbers, bracket matching, find and replace (`Cmd+F`), and external disk-change detection with conflict prompts.
- **Go to Definition**: Backed by a `tree-sitter` repository symbol index (Rust, TypeScript, TSX, JavaScript, and Python, updated incrementally on file changes); hold `Cmd` (macOS) or `Ctrl` to preview a symbol's signature and click to jump or pick from multiple definitions.
- **Markdown Source / Split / Preview**: `.md` and `.markdown` tabs support `Source`, `Split`, and `Preview` modes with remembered preference, GFM rendering, syntax-highlighted code blocks with copy, heading anchors, repo-relative file links (`#L<line>`), safe local image loading, and external links via the system browser.
- **On-Demand Syntax Highlighting**: Supports Kotlin, Java, Dart, Swift, Rust, TypeScript, JavaScript, Python, Shell, Groovy / Gradle, XML, JSON, YAML, HTML, CSS, and Markdown.

### Staging-Free Commit Workflow

- **Directory-Grouped Change Tree**: Organizes Changes and Unversioned Files into a directory tree with middle-package folding, tri-state checkboxes on directories and files, and context menu actions for rollback, adding to `.gitignore`, and deleting untracked files.
- **File / Hunk / Line Partial Commits**: Uses deterministic content synthesis and an isolated temporary `GIT_INDEX_FILE` so commits run without manual `git add`, leaving unchecked working-tree edits untouched.
- **Complete Commit Flow**: Supports Amend (auto-filling the last commit message when checked), recent commit message history reuse, Commit, and Commit and Push while preserving repository Git hooks.

### Editable Diff Viewer

- **Dual View Modes**: Switch between Side-by-Side and Unified diff modes, and jump between changes (`F7` / `Shift+F7`).
- **Live Working-Tree Editing**: Edit and save directly in the right-hand working-tree pane; saving recalculates hunks while preserving checkbox states for unchanged hunks.
- **Inline Partial Controls**: Toggle commit selection per hunk or per line in the diff gutter, or roll back individual hunks in one click.
- **Non-Text File Handling**: Files larger than 5 MB or containing binary data display a lightweight info card; PNG, JPG, JPEG, GIF, WebP, and SVG files render side-by-side image previews.

### Branch Management, Tags & Remote Sync

- **Branches & Tags Popover**: Filter local branches, remote branches, and tags by name; check out, create, delete, merge, or rebase branches, and create, inspect, push, or delete lightweight and annotated tags.
- **Rebase Workflow**: Start branch or commit rebases from the branch popover or Git Log context menu; pauses in `Rebasing` state on conflict (blocking normal and partial commits) and provides **Continue Rebase** and **Abort** actions in the toolbar once conflicts are resolved.
- **Remote Sync & Push Preview**: Toolbar actions for Fetch, Pull (configurable Merge / Rebase mode), and a Push Preview dialog showing outgoing commits, remote selector, `--set-upstream`, `--force-with-lease`, and ahead/behind counts.
- **Branch & Revision Comparison**: Compare any branch or revision against current HEAD/branch, inspecting ahead/behind commits and 3-dot merge-base file changes with read-only range diffs.
- **Repository State & Settings**: Displays a status indicator and abort action during Merge, Rebase, Cherry-Pick, or Revert states, offers one-click `git init` for non-Git directories, and provides a Settings dialog (`Cmd+,`) for theme, UI/editor font sizes, default Pull strategy, and custom Git executable path with version check.

### Commit Actions & Stash

- **Cherry-Pick / Revert / Reset**: Run Cherry-Pick, Revert (merge commits use mainline parent 1), and Reset with explained Soft / Mixed / Hard modes from the Git Log context menu; conflicts enter the Cherry-Pick / Revert state for resolution or abort in the Commit panel.
- **Full Stash Support**: A Stashes sidebar panel covers save (with an optional message and untracked files), browsing, read-only per-file diffs from a directory tree, Apply / Pop, and Drop behind a confirmation; the Commit panel header adds a quick Stash entry.

### Git Log & Commit Graph

- **Paginated History & Topology Graph**: Collapsible bottom drawer displaying paginated commit history with an SVG branch topology graph, filterable by local branch and search keyword.
- **Commit Details**: Selecting a commit shows its full message, metadata, and directory-grouped changed files tree; clicking any file opens a read-only historical diff.
- **File & Directory History**: "Show History" from the project tree, change tree, tab context menu, or editor toolbar filters Git Log with a path chip; single-file history follows renames.

### Blame / Annotate

- **Line Attribution**: The editor toolbar's Annotate toggle switches the Blame gutter on and off losslessly through a CodeMirror `Compartment`; consecutive lines from one commit share a group, commits are colored by age, and uncommitted lines are marked `Local`.
- **Jump to Commit**: Clicking a committed blame line opens the Git Log and selects that commit's details.

![Annotate gutter grouping lines by commit, with author and date](docs/screenshots/blame.png)

### 3-Way Merge Conflict Tool

- **Synchronized 3-Pane Editor**: Extracts Base (`:1:`), Ours (`:2:`), and Theirs (`:3:`) stages from the Git index and presents synchronized scrolling across **Ours**, **Result**, and **Theirs** panes.
- **Per-Conflict Actions**: Accept Ours (`>>`), accept Theirs (`<<`), accept both (`Both`), or dismiss (`×`) for each conflict block, apply non-conflicting changes automatically, or edit the center Result pane directly.
- **Apply & Mark Resolved**: Writes the resolved buffer to disk and runs `git add` on the file.

### Multiple Windows & Repository Sessions

- **Parallel Repository Windows**: Open several repository windows at once, each keeping its own repository and tabs. Opening a repository that another window already shows focuses that window instead of opening a second one; `⌘N` / `Ctrl+N` opens a new window; on restart the previous repository windows are restored, up to 3.
- **Per-Repository Editor Sessions**: Each repository records its own open tabs, active tab, preview tab, expanded directories, and sidebar / Log layout, and restores them on return. Switching repositories checks for unsaved edits first and saves the outgoing repository's session; source-file tabs whose files were deleted or could not be read are skipped on restore; `merge` conflict tabs are live state and are never persisted.
- **Closing & Quitting**: On macOS the process stays in the Dock after the last window closes, and only `⌘Q` or Quit from the app and Dock menus ends it; on other platforms closing the last window quits the app. In both cases unsaved edits and in-progress Git operations raise a confirmation prompt first.

### Drag & Drop, System Integration, and the CLI Launcher

- **Drag to Open**: Dropping a folder into an empty window opens that directory; dropping it into a window that already has a repository opens a new window; dropping a file from the current repository opens its source tab directly.
- **macOS Integration**: Folders can be dropped on the Dock icon or opened through Finder's Open With, and clicking the Dock icon after every window is closed brings a window back.
- **The `jetgit` Launcher**: Once installed, the terminal accepts `jetgit`, `jetgit .`, `jetgit /path/to/repo`, and `jetgit /path/to/file` to launch the app, open the current directory, a specific repository, or a specific file. The Settings panel's Command Line section installs and uninstalls it in one click at `~/.local/bin/jetgit` by default, with no sudo required, and shows a hint when the install directory is missing from `PATH`.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Cmd+1` | Toggle left Project panel |
| `Cmd+0` | Toggle left Commit panel |
| `Cmd+2` | Toggle left Stashes panel |
| `Cmd+9` | Toggle bottom Git Log drawer |
| `Cmd+P` / `Cmd+Shift+O` | Quick Open file |
| `Cmd+Shift+F` | Find in Files |
| `Cmd+,` | Open Settings |
| `Cmd+S` | Save current tab |
| `Cmd+W` | Close current tab or dialog |
| `Cmd+K` | Commit |
| `Cmd+Option+K` | Commit and Push |
| `Cmd+Shift+K` | Open Push dialog |
| `F7` / `Shift+F7` | Jump to next / previous change in Diff view |
| `Alt+Enter` | Stage or unstage the current hunk |
| `Shift+Alt+Backspace` | Roll back the current hunk |
| `Cmd+F` | Open find panel in Editor or Diff view |
| `Cmd+Click` / `Ctrl+Click` | Go to symbol definition (hold modifier to preview) |
| `Cmd+O` | Open repository |
| `Cmd+N` / `Ctrl+N` | Open a new window |
| `↑` / `↓` / `PageUp` / `PageDown` / `Home` / `End` | Navigate commits in Git Log |

`Cmd` stands for macOS ⌘; on other platforms use `Ctrl` for `Cmd` and `Alt` for `Option`.

## Tech Stack

- **Desktop Shell & Backend**: Tauri v2, Rust (edition 2021), `tokio`, `similar`, `notify`, `tree-sitter`, `serde`, `base64`
- **Git Engine**: Invokes the system `git` CLI asynchronously, inheriting native macOS SSH Agent, credential helpers, `.gitconfig`, GPG signing, and Git hooks
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, CodeMirror 6, Lucide
- **Testing**: Rust `cargo test` (unit tests and temporary Git repository integration tests), Vitest

## Scope & Limitations

- Targets macOS desktop (via Tauri v2 and native `WKWebView`); Windows and Linux packaging configurations are not included in v1.
- Focused on lightweight code browsing and Git workflows—does not include a build system, debugger, built-in terminal, or full LSP semantic analysis (lightweight `tree-sitter` go-to-definition is included for Rust, TS, JS, and Python).
- Interactive rebase editor and remote SSH editing are out of scope for v1.

## Installation

Download the `.dmg` or `.app.zip` package for your architecture from [GitHub Releases](https://github.com/donglua/JetGit/releases) (Apple Silicon `arm64` and Intel `x64` builds are provided along with `SHA256SUMS.txt`), then drag `JetGit.app` into `/Applications`.

Release bundles use macOS ad-hoc signing and are not signed or notarized with an Apple Developer ID. On first launch, if Gatekeeper warns about an unidentified or unverified developer, allow the app using either method:

- Open **System Settings → Privacy & Security** and click **Open Anyway**
- Or clear the quarantine attribute in Terminal:

```bash
xattr -cr /Applications/JetGit.app
```

## Development & Build

### Prerequisites

- macOS (Apple Silicon or Intel)
- System `git` CLI
- Node.js and pnpm (Tauri build config also uses `npm` for frontend hooks)
- Rust toolchain and Xcode Command Line Tools

### Setup & Run

```bash
# Install frontend dependencies
pnpm install

# Start Tauri in development mode (frontend runs at http://localhost:1420)
pnpm tauri dev
```

### Build Application

```bash
# Build macOS .app bundle
pnpm tauri build
```

### Run Tests

```bash
# Frontend unit tests
pnpm test

# Rust unit and Git integration tests
cargo test --manifest-path src-tauri/Cargo.toml
```
