//! Tree-sitter backed symbol index used for "go to definition".
//!
//! Two in-memory tables are kept per repository:
//!
//! * `by_file` — every symbol of a file plus its mtime, so a single edited file
//!   can be re-parsed (or dropped) without touching the rest of the index.
//! * `defs_by_name` — an inverted index from symbol name to definition sites,
//!   which is what `Cmd`-click queries.
//!
//! Parsing is delegated to `tree-sitter-tags`, whose `Tag::utf16_column_range`
//! is already the 0-based UTF-16 column that CodeMirror 6 expects, so no column
//! translation is needed between the two sides.
//!
//! The index is keyed by canonical repository path and shared by every window,
//! so two windows on the same repository parse the files once.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tokio::sync::Mutex as AsyncMutex;
use tree_sitter_tags::{TagsConfiguration, TagsContext};

use crate::error::{AppError, AppResult};
use crate::fs::file::is_binary_bytes;

/// Generated files (bundles, vendored headers) would dominate the parse time
/// while almost never being a jump target.
const MAX_INDEX_FILE_BYTES: u64 = 1024 * 1024;
/// Keeps one pathological file from ballooning the IPC payload.
const MAX_SYMBOLS_PER_FILE: usize = 4_000;
const MAX_PREVIEW_CHARS: usize = 200;
/// Upper bound on files handed to one build; mirrors the search index cap.
const MAX_INDEXED_FILES: usize = 25_000;
const MAX_PARSE_THREADS: usize = 8;

/// Languages the index understands. Adding one is a single new arm here plus a
/// grammar crate and a `TAGS_QUERY` in [`build_config`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Lang {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Python,
}

impl Lang {
    pub fn from_path(path: &str) -> Option<Self> {
        let extension = Path::new(path)
            .extension()
            .and_then(|value| value.to_str())?
            .to_ascii_lowercase();
        match extension.as_str() {
            "rs" => Some(Self::Rust),
            "ts" | "mts" | "cts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "mjs" | "cjs" | "jsx" => Some(Self::JavaScript),
            // `pyi` holds the same definitions as the module it describes, so a
            // stub package is navigable without its `.py` sources.
            "py" | "pyi" => Some(Self::Python),
            _ => None,
        }
    }
}

/// One definition or reference site, shaped for direct use by CodeMirror 6.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolLocation {
    /// Repository-relative path with `/` separators, matching tab paths.
    pub file_path: String,
    pub name: String,
    /// `function` / `method` / `class` / `interface` / `module` / …
    pub kind: String,
    pub is_definition: bool,
    /// 0-based row of the symbol name, as CodeMirror counts lines.
    pub line: usize,
    /// 0-based UTF-16 column, as CodeMirror counts columns.
    pub col_utf16: usize,
    pub end_col_utf16: usize,
    /// First line of the enclosing definition, for candidate lists.
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolIndexStatus {
    pub ready: bool,
    pub files: usize,
    pub definitions: usize,
}

struct FileEntry {
    mtime_nanos: u128,
    symbols: Vec<SymbolLocation>,
}

#[derive(Default)]
struct IndexState {
    by_file: HashMap<String, FileEntry>,
    defs_by_name: HashMap<String, Vec<SymbolLocation>>,
}

impl IndexState {
    fn definition_count(&self) -> usize {
        self.defs_by_name.values().map(Vec::len).sum()
    }
}

pub struct SymbolIndex {
    root: PathBuf,
    state: RwLock<IndexState>,
    /// Serializes watcher-driven rebuilds and incremental updates per index.
    refresh_lock: AsyncMutex<()>,
    /// Protects `state` swaps/updates for synchronous callers and tests.
    write_lock: Mutex<()>,
}

/// Compiled tag queries are immutable and safe to share, so each language pays
/// the query-compilation cost once per process instead of once per build.
fn tags_configs() -> &'static HashMap<Lang, TagsConfiguration> {
    static CONFIGS: OnceLock<HashMap<Lang, TagsConfiguration>> = OnceLock::new();
    CONFIGS.get_or_init(|| {
        let mut map = HashMap::new();

        if let Some(config) = build_config(
            tree_sitter_rust::LANGUAGE.into(),
            tree_sitter_rust::TAGS_QUERY,
            "",
        ) {
            map.insert(Lang::Rust, config);
        }

        let javascript_tags = format!(
            "{}\n{}",
            tree_sitter_javascript::TAGS_QUERY,
            CALL_BINDING_TAGS
        );
        if let Some(config) = build_config(
            tree_sitter_javascript::LANGUAGE.into(),
            &javascript_tags,
            tree_sitter_javascript::LOCALS_QUERY,
        ) {
            map.insert(Lang::JavaScript, config);
        }

        // The TypeScript query only covers the TS-only nodes (interfaces, type
        // aliases, signatures). Without the JavaScript query merged in, plain
        // `function f()` / `class C` / arrow consts would not be indexed at all.
        let combined_tags = format!(
            "{}\n{}\n{}",
            tree_sitter_javascript::TAGS_QUERY,
            tree_sitter_typescript::TAGS_QUERY,
            CALL_BINDING_TAGS
        );
        // The TypeScript locals query knows nothing about variable declarators,
        // so it is merged with the JavaScript one: without that union, the
        // `#is-not? local` guard above would never suppress function-locals in
        // a .ts file.
        let typescript_locals = format!(
            "{}\n{}",
            tree_sitter_javascript::LOCALS_QUERY,
            tree_sitter_typescript::LOCALS_QUERY
        );

        // Locals suppress local variables the same way they do for JavaScript;
        // if the query does not fit the TypeScript grammar the config falls back
        // to tags-only rather than dropping the language entirely.
        if let Some(config) = build_config(
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            &combined_tags,
            &typescript_locals,
        )
        .or_else(|| {
            build_config(
                tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
                &combined_tags,
                "",
            )
        }) {
            map.insert(Lang::TypeScript, config);
        }
        if let Some(config) = build_config(
            tree_sitter_typescript::LANGUAGE_TSX.into(),
            &combined_tags,
            &typescript_locals,
        )
        .or_else(|| build_config(tree_sitter_typescript::LANGUAGE_TSX.into(), &combined_tags, ""))
        {
            map.insert(Lang::Tsx, config);
        }

        // The class-method patterns must come *before* the upstream query: when
        // two patterns capture the same name, `tree-sitter-tags` keeps the one
        // with the lower pattern index, and upstream would tag every method as
        // a plain `function`.
        let python_tags = format!("{}\n{}", PYTHON_EXTRA_TAGS, tree_sitter_python::TAGS_QUERY);
        if let Some(config) = build_config(tree_sitter_python::LANGUAGE.into(), &python_tags, "") {
            map.insert(Lang::Python, config);
        }

        map
    })
}


/// The upstream JavaScript/TypeScript tag queries only treat an arrow or
/// function value as a definition, so `const store = create(...)` — the shape
/// every module-level store, hook and factory binding takes — would not be
/// jumpable. These patterns close that gap.
///
/// They match only *module-level* bindings: `(program ...)` requires the
/// declaration to be a direct child of the file, which is what keeps the
/// function-local `const x = call()` above out of the definition table. The
/// `#is-not? local` guard that looks like the obvious filter cannot be used
/// here — `tree-sitter-tags` treats the module scope as local too, so it
/// suppresses exactly the bindings this pattern is meant to add.
const CALL_BINDING_TAGS: &str = r#"
(program
  (lexical_declaration
    (variable_declarator
      name: (identifier) @name
      value: (call_expression))) @definition.constant)

(program
  (export_statement
    (lexical_declaration
      (variable_declarator
        name: (identifier) @name
        value: (call_expression)))) @definition.constant)

(program
  (variable_declaration
    (variable_declarator
      name: (identifier) @name
      value: (call_expression))) @definition.constant)

(program
  (export_statement
    (variable_declaration
      (variable_declarator
        name: (identifier) @name
        value: (call_expression)))) @definition.constant)
"#;

/// Upstream Python tags describe every `def` as a `function`, so a method would
/// show up in the candidate list with the wrong badge, and class attributes and
/// PEP 695 aliases would not be indexed at all. These patterns are prepended to
/// the upstream query so they win the per-node dedupe in `tree-sitter-tags`.
///
/// Each pattern is anchored to a `class_definition` body, so only a `def` that
/// is a direct member of the class is relabelled. A `def` nested inside another
/// function stays a `function`, matching what the upstream query reports for
/// JavaScript and Rust.
const PYTHON_EXTRA_TAGS: &str = r#"
(class_definition
  body: (block
    (function_definition
      name: (identifier) @name))) @definition.method

(class_definition
  body: (block
    (decorated_definition
      definition: (function_definition
        name: (identifier) @name)) @definition.method))

(class_definition
  body: (block
    (expression_statement
      (assignment
        left: (identifier) @name)))) @definition.constant

(type_alias_statement
  left: (type
    (identifier) @name)) @definition.type
"#;

fn build_config(
    language: tree_sitter::Language,
    tags_query: &str,
    locals_query: &str,
) -> Option<TagsConfiguration> {
    TagsConfiguration::new(language, tags_query, locals_query).ok()
}

impl SymbolIndex {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            state: RwLock::new(IndexState::default()),
            refresh_lock: AsyncMutex::new(()),
            write_lock: Mutex::new(()),
        }
    }

    pub fn status(&self) -> SymbolIndexStatus {
        let state = self.state.read().unwrap_or_else(|e| e.into_inner());
        SymbolIndexStatus {
            ready: !state.by_file.is_empty(),
            files: state.by_file.len(),
            definitions: state.definition_count(),
        }
    }

    /// Builds the whole index. Files come from the repository listing, so
    /// `.gitignore` rules are honored and deleted files never enter the index.
    pub async fn rebuild(&self) -> AppResult<usize> {
        let mut files = crate::fs::search::list_repo_files(&self.root).await?;
        files.retain(|path| Lang::from_path(path).is_some());
        files.truncate(MAX_INDEXED_FILES);
        let root = self.root.clone();
        let parsed = tokio::task::spawn_blocking(move || parse_many(&root, files))
            .await
            .map_err(|error| AppError::InvalidRequest(format!("Symbol index task failed: {error}")))?;
        Ok(self.replace_with_parsed(parsed))
    }

    /// Parses `files` in parallel and replaces the index atomically. Blocking:
    /// callers on the async runtime must route this through `spawn_blocking`.
    pub fn rebuild_from_files(&self, files: Vec<String>) -> usize {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let parsed = parse_many(&self.root, files);
        self.replace_locked(parsed)
    }

    fn replace_with_parsed(&self, parsed: Vec<(String, FileEntry)>) -> usize {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.replace_locked(parsed)
    }

    fn replace_locked(&self, parsed: Vec<(String, FileEntry)>) -> usize {
        let mut next = IndexState::default();
        for (rel_path, entry) in parsed {
            index_entry(&mut next, rel_path, entry);
        }
        let definitions = next.definition_count();
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        *state = next;
        definitions
    }

    /// Applies a debounced batch of changed repository-relative paths, re-parsing
    /// only the files that actually changed. Returns the number of files touched.
    pub fn update_files(&self, changed: &[String]) -> usize {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut candidates: Vec<String> = Vec::new();
        let mut removals: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();

        for raw in changed {
            // Git internals are reported as `.git/...`; they never hold symbols.
            if raw.starts_with(".git/") || raw == ".git" || raw.contains('\0') {
                continue;
            }
            let rel = raw.trim_start_matches("./").replace('\\', "/");
            if rel.is_empty() || !seen.insert(rel.clone()) {
                continue;
            }
            // A file of a supported language is re-parsed. Anything else (a
            // directory, a deletion, an unsupported extension) only matters if
            // it used to be indexed.
            if Lang::from_path(&rel).is_some() && self.root.join(&rel).is_file() {
                candidates.push(rel);
            } else {
                removals.push(rel);
            }
        }

        {
            let state = self.state.read().unwrap_or_else(|e| e.into_inner());
            // A recursive watcher reports the directory itself, not the files
            // inside it, so a directory event is expanded to every indexed file
            // beneath it. Without this, deleting a folder would leave its
            // symbols resolvable forever.
            let mut expanded = Vec::new();
            for removal in &removals {
                if state.by_file.contains_key(removal) {
                    expanded.push(removal.clone());
                    continue;
                }
                let prefix = format!("{removal}/");
                expanded.extend(
                    state
                        .by_file
                        .keys()
                        .filter(|path| path.starts_with(&prefix))
                        .cloned(),
                );
            }
            removals = expanded;

            // Drop entries that cannot change anything: files that were never
            // indexed, and files whose mtime is untouched (a `touch`, or the
            // duplicate events one save emits).
            removals.retain(|rel| state.by_file.contains_key(rel));
            candidates.retain(|rel| match state.by_file.get(rel) {
                Some(entry) => file_mtime_nanos(&self.root.join(rel))
                    .is_some_and(|current| current != entry.mtime_nanos),
                None => true,
            });
        }

        if candidates.is_empty() && removals.is_empty() {
            return 0;
        }

        let parsed = parse_many(&self.root, candidates);
        let touched = parsed.len() + removals.len();

        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        for rel in removals {
            remove_entry(&mut state, &rel);
        }
        for (rel_path, entry) in parsed {
            remove_entry(&mut state, &rel_path);
            index_entry(&mut state, rel_path, entry);
        }
        touched
    }

    /// Definition sites for `symbol`, best candidate first: same file, then same
    /// directory, then the rest of the repository.
    pub fn goto_definition(
        &self,
        symbol: &str,
        current_file: Option<&str>,
    ) -> Vec<SymbolLocation> {
        let state = self.state.read().unwrap_or_else(|e| e.into_inner());
        let Some(results) = state.defs_by_name.get(symbol) else {
            return Vec::new();
        };
        let current = current_file.map(|file| file.replace('\\', "/"));
        let current_dir = current.as_deref().and_then(|file| Path::new(file).parent());

        let mut results = results.clone();
        results.sort_by(|left, right| {
            rank(left, current.as_deref(), current_dir)
                .cmp(&rank(right, current.as_deref(), current_dir))
                .then_with(|| left.file_path.cmp(&right.file_path))
                .then_with(|| left.line.cmp(&right.line))
                .then_with(|| left.col_utf16.cmp(&right.col_utf16))
        });
        results
    }

    /// Definitions of one file ordered by position, for an outline view.
    pub fn file_outline(&self, rel_file: &str) -> Vec<SymbolLocation> {
        let key = rel_file.replace('\\', "/");
        let state = self.state.read().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = state.by_file.get(&key) else {
            return Vec::new();
        };
        let mut symbols: Vec<SymbolLocation> = entry
            .symbols
            .iter()
            .filter(|symbol| symbol.is_definition)
            .cloned()
            .collect();
        symbols.sort_by(|left, right| {
            left.line
                .cmp(&right.line)
                .then_with(|| left.col_utf16.cmp(&right.col_utf16))
        });
        symbols
    }
}

fn rank(location: &SymbolLocation, current: Option<&str>, current_dir: Option<&Path>) -> u8 {
    if current == Some(location.file_path.as_str()) {
        return 0;
    }
    if current_dir.is_some() && Path::new(&location.file_path).parent() == current_dir {
        return 1;
    }
    2
}

fn index_entry(state: &mut IndexState, rel_path: String, entry: FileEntry) {
    for symbol in &entry.symbols {
        if symbol.is_definition {
            state
                .defs_by_name
                .entry(symbol.name.clone())
                .or_default()
                .push(symbol.clone());
        }
    }
    state.by_file.insert(rel_path, entry);
}

fn remove_entry(state: &mut IndexState, rel_path: &str) {
    let Some(previous) = state.by_file.remove(rel_path) else {
        return;
    };
    // Each name is cleaned once even when the file declared it many times.
    let names: HashSet<&str> = previous
        .symbols
        .iter()
        .filter(|symbol| symbol.is_definition)
        .map(|symbol| symbol.name.as_str())
        .collect();
    for name in names {
        if let Some(list) = state.defs_by_name.get_mut(name) {
            list.retain(|location| location.file_path != rel_path);
            if list.is_empty() {
                state.defs_by_name.remove(name);
            }
        }
    }
}

/// Parses files across a bounded thread pool. Each worker owns one
/// `TagsContext`, which is what makes the parallel pass cheap: no parser or
/// query cursor is re-created per file.
fn parse_many(root: &Path, files: Vec<String>) -> Vec<(String, FileEntry)> {
    if files.is_empty() {
        return Vec::new();
    }
    let workers = std::thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(4)
        .clamp(1, MAX_PARSE_THREADS)
        .min(files.len());
    if workers == 1 {
        let mut context = TagsContext::new();
        return files
            .into_iter()
            .filter_map(|rel| parse_file(&mut context, root, &rel))
            .collect();
    }

    let next = AtomicUsize::new(0);
    let collected: Mutex<Vec<(String, FileEntry)>> = Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                let mut context = TagsContext::new();
                let mut local = Vec::new();
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(rel) = files.get(index) else {
                        break;
                    };
                    if let Some(parsed) = parse_file(&mut context, root, rel) {
                        local.push(parsed);
                    }
                }
                if !local.is_empty() {
                    collected
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .extend(local);
                }
            });
        }
    });
    collected.into_inner().unwrap_or_else(|e| e.into_inner())
}

fn parse_file(
    context: &mut TagsContext,
    root: &Path,
    rel_path: &str,
) -> Option<(String, FileEntry)> {
    let lang = Lang::from_path(rel_path)?;
    let config = tags_configs().get(&lang)?;
    let absolute = root.join(rel_path);
    let metadata = std::fs::metadata(&absolute).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_INDEX_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(&absolute).ok()?;
    if is_binary_bytes(&bytes) {
        return None;
    }
    let source = String::from_utf8(bytes).ok()?;

    let (tags, _has_locals) = context
        .generate_tags(config, source.as_bytes(), None)
        .ok()?;

    let mut symbols = Vec::new();
    for tag in tags.flatten() {
        // Reference captures are not definitions and would only bloat the table.
        if !tag.is_definition {
            continue;
        }
        let Some(name) = source.get(tag.name_range.clone()) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let preview = source
            .get(tag.line_range.clone())
            .and_then(|line| line.lines().next())
            .map(|line| line.trim())
            .unwrap_or("")
            .chars()
            .take(MAX_PREVIEW_CHARS)
            .collect::<String>();

        symbols.push(SymbolLocation {
            file_path: rel_path.replace('\\', "/"),
            name: name.to_string(),
            kind: config.syntax_type_name(tag.syntax_type_id).to_string(),
            is_definition: true,
            line: tag.span.start.row,
            col_utf16: tag.utf16_column_range.start,
            end_col_utf16: tag.utf16_column_range.end,
            preview,
        });
        if symbols.len() >= MAX_SYMBOLS_PER_FILE {
            break;
        }
    }

    Some((
        rel_path.replace('\\', "/"),
        FileEntry {
            mtime_nanos: file_mtime_nanos(&absolute).unwrap_or(0),
            symbols,
        },
    ))
}

fn file_mtime_nanos(path: &Path) -> Option<u128> {
    std::fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_nanos())
}

static INDEXES: OnceLock<RwLock<HashMap<PathBuf, Arc<SymbolIndex>>>> = OnceLock::new();
static BUILD_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

fn indexes() -> &'static RwLock<HashMap<PathBuf, Arc<SymbolIndex>>> {
    INDEXES.get_or_init(|| RwLock::new(HashMap::new()))
}

fn build_lock() -> &'static AsyncMutex<()> {
    BUILD_LOCK.get_or_init(|| AsyncMutex::new(()))
}

/// Returns the shared index for `repo`, building it when this is the first use.
/// Two windows on the same repository (or a concurrent `prepare_symbol_index`
/// and `goto_definition`) parse the repository only once.
pub async fn ensure_index(repo: &Path) -> AppResult<Arc<SymbolIndex>> {
    let key = tokio::fs::canonicalize(repo).await?;
    {
        let map = indexes().read().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(&key) {
            return Ok(Arc::clone(existing));
        }
    }

    // Serialize first-time builds so a `goto_definition` issued while
    // `prepare_symbol_index` is warming does not kick off a second full scan.
    let _build_guard = build_lock().lock().await;
    {
        let map = indexes().read().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(&key) {
            return Ok(Arc::clone(existing));
        }
    }

    let index = Arc::new(SymbolIndex::new(key.clone()));
    index.rebuild().await?;

    let mut map = indexes().write().unwrap_or_else(|e| e.into_inner());
    Ok(Arc::clone(map.entry(key).or_insert(index)))
}

/// Looks up an already built index without triggering a build.
pub fn cached_index(repo: &Path) -> Option<Arc<SymbolIndex>> {
    let key = std::fs::canonicalize(repo).ok()?;
    let map = indexes().read().unwrap_or_else(|e| e.into_inner());
    map.get(&key).cloned()
}

/// Applies a debounced batch of changed paths in order. Returns `true` when an
/// existing index was actually updated so callers skip emitting stale events.
pub async fn apply_changes(repo: &Path, changed: Vec<String>) -> bool {
    let Some(index) = cached_index(repo) else {
        return false;
    };
    let _guard = index.refresh_lock.lock().await;
    let worker = Arc::clone(&index);
    tokio::task::spawn_blocking(move || worker.update_files(&changed) > 0)
        .await
        .unwrap_or(false)
}

/// Rebuilds a cached index after a watcher overflow using `.gitignore`-aware
/// file discovery. Returns `true` when an existing index was rebuilt.
pub async fn rebuild_cached(repo: &Path) -> bool {
    let Some(index) = cached_index(repo) else {
        return false;
    };
    let _guard = index.refresh_lock.lock().await;
    index.rebuild().await.is_ok()
}

#[cfg(test)]
fn blocking_repo_files(root: &Path) -> Vec<String> {
    let mut files = Vec::new();
    let mut stack = vec![PathBuf::new()];
    let git_dir = root.join(".git");
    while let Some(rel_dir) = stack.pop() {
        let absolute = if rel_dir.as_os_str().is_empty() {
            root.to_path_buf()
        } else {
            root.join(&rel_dir)
        };
        let Ok(entries) = std::fs::read_dir(&absolute) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if file_type.is_dir() {
                if name != ".git" && !crate::fs::watcher::noisy(&absolute.join(&name), &git_dir) {
                    stack.push(rel_dir.join(&name));
                }
            } else if file_type.is_file() && Lang::from_path(&name).is_some() {
                let rel = if rel_dir.as_os_str().is_empty() {
                    name
                } else {
                    format!("{}/{name}", rel_dir.to_string_lossy().replace('\\', "/"))
                };
                files.push(rel);
                if files.len() >= MAX_INDEXED_FILES {
                    files.sort();
                    return files;
                }
            }
        }
    }
    files.sort();
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, content).unwrap();
    }

    fn build(root: &Path) -> SymbolIndex {
        let index = SymbolIndex::new(root);
        index.rebuild_from_files(blocking_repo_files(root));
        index
    }

    #[test]
    fn indexes_rust_definitions_with_utf16_columns() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "src/lib.rs",
            "pub fn hello() {}\n\npub struct Widget { field: u8 }\n",
        );
        let index = build(temp.path());

        let hello = index.goto_definition("hello", Some("src/lib.rs"));
        assert_eq!(hello.len(), 1);
        assert_eq!(hello[0].file_path, "src/lib.rs");
        assert_eq!(hello[0].kind, "function");
        assert_eq!(hello[0].line, 0);
        // `pub fn ` is 7 ASCII chars, so the name starts at UTF-16 column 7.
        assert_eq!(hello[0].col_utf16, 7);
        assert_eq!(hello[0].end_col_utf16, 12);

        let widget = index.goto_definition("Widget", None);
        assert_eq!(widget.len(), 1);
        assert_eq!(widget[0].line, 2);
    }

    #[test]
    fn reports_utf16_columns_for_non_ascii_lines() {
        let temp = TempDir::new().unwrap();
        // Each emoji is 4 UTF-8 bytes but 2 UTF-16 code units; `/* 🚀🚀 */ fn `
        // is 3 + 4 + 7 = 14 UTF-16 units before `deep`.
        write(temp.path(), "a.rs", "/* 🚀🚀 */ fn deep() {}\n");
        let index = build(temp.path());
        let hits = index.goto_definition("deep", None);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line, 0);
        assert_eq!(hits[0].col_utf16, 14);
        assert_eq!(hits[0].end_col_utf16, 18);
    }

    #[test]
    fn indexes_typescript_plain_and_ts_only_declarations() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "src/a.ts",
            "export function plainFn() {}\nexport class PlainClass {}\nexport interface Shape {}\nexport const arrowFn = () => 1;\n",
        );
        let index = build(temp.path());

        // Merging the JavaScript query is what makes these three visible.
        assert_eq!(index.goto_definition("plainFn", None).len(), 1);
        assert_eq!(index.goto_definition("PlainClass", None).len(), 1);
        assert_eq!(index.goto_definition("arrowFn", None).len(), 1);
        // And the TypeScript-only node still resolves.
        assert_eq!(index.goto_definition("Shape", None).len(), 1);
    }

    #[test]
    fn indexes_tsx_component() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "src/App.tsx",
            "export function App() {\n  return <div>hi</div>;\n}\n",
        );
        let index = build(temp.path());
        let hits = index.goto_definition("App", None);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].file_path, "src/App.tsx");
    }

    #[test]
    fn indexes_python_constructs() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "pkg/service.py",
            "MAX_RETRIES = 3\n\
             \n\
             def free_function(value):\n\
             \x20   def nested_helper():\n\
             \x20       pass\n\
             \x20   return value\n\
             \n\
             class Service:\n\
             \x20   timeout = 30\n\
             \n\
             \x20   def __init__(self):\n\
             \x20       pass\n\
             \n\
             \x20   @property\n\
             \x20   def label(self):\n\
             \x20       return 'svc'\n\
             \n\
             async def fetch_all():\n\
             \x20   pass\n\
             \n\
             type Alias = list[int]\n",
        );
        let index = build(temp.path());

        let function = index.goto_definition("free_function", None);
        assert_eq!(function.len(), 1);
        assert_eq!(function[0].kind, "function");
        assert_eq!(function[0].file_path, "pkg/service.py");

        // A `def` inside a class is a method, otherwise the candidate list
        // labels it like a free function. The decorator must not hide it.
        assert_eq!(index.goto_definition("__init__", None)[0].kind, "method");
        let label = index.goto_definition("label", None);
        assert_eq!(label.len(), 1);
        assert_eq!(label[0].kind, "method");
        assert_eq!(label[0].line, 14);

        assert_eq!(index.goto_definition("Service", None)[0].kind, "class");
        assert_eq!(index.goto_definition("Alias", None)[0].kind, "type");
        // `MAX_RETRIES` and the class attribute are module/class constants.
        assert_eq!(index.goto_definition("MAX_RETRIES", None).len(), 1);
        assert_eq!(index.goto_definition("timeout", None)[0].kind, "constant");
        // `async def` shares the `function_definition` node in this grammar.
        assert_eq!(index.goto_definition("fetch_all", None).len(), 1);

        // A `def` nested inside a function stays a plain function, the same as
        // nested JavaScript and Rust functions: only locals in variable form
        // are suppressed, and only for the JS/TS grammar.
        let nested = index.goto_definition("nested_helper", None);
        assert_eq!(nested.len(), 1);
        assert_eq!(nested[0].kind, "function");
    }

    #[test]
    fn indexes_python_stub_files() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "stubs/api.pyi",
            "class Client:\n    def send(self, payload: str) -> None: ...\n",
        );
        let index = build(temp.path());
        assert_eq!(index.goto_definition("Client", None).len(), 1);
        assert_eq!(index.goto_definition("send", None)[0].kind, "method");
    }

    #[test]
    fn ranks_same_file_then_same_directory_first() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "src/deep/other.ts", "export function target() {}\n");
        write(temp.path(), "src/near.ts", "export function target() {}\n");
        write(temp.path(), "src/self.ts", "export function target() {}\n");
        let index = build(temp.path());

        let hits = index.goto_definition("target", Some("src/self.ts"));
        let order: Vec<&str> = hits.iter().map(|hit| hit.file_path.as_str()).collect();
        assert_eq!(order, vec!["src/self.ts", "src/near.ts", "src/deep/other.ts"]);
    }

    #[test]
    fn incremental_update_replaces_and_removes_symbols() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "a.ts", "export function before() {}\n");
        let index = build(temp.path());
        assert_eq!(index.goto_definition("before", None).len(), 1);

        // Rename the definition: the old name must not linger in the index.
        write(temp.path(), "a.ts", "export function after() {}\n");
        assert!(index.update_files(&["a.ts".to_string()]) > 0);
        assert_eq!(index.goto_definition("after", None).len(), 1);
        assert_eq!(index.goto_definition("before", None).len(), 0);

        // Deleting the file drops it entirely.
        std::fs::remove_file(temp.path().join("a.ts")).unwrap();
        index.update_files(&["a.ts".to_string()]);
        assert_eq!(index.goto_definition("after", None).len(), 0);
        assert_eq!(index.status().files, 0);
    }

    #[test]
    fn ignores_git_internals_unsupported_files_and_symlinks() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), ".git/config", "[core]\n");
        write(temp.path(), "notes.txt", "hello\n");
        write(temp.path(), "src/main.rs", "fn main() {}\n");
        let index = build(temp.path());

        let outline = index.file_outline("src/main.rs");
        let names: Vec<&str> = outline.iter().map(|symbol| symbol.name.as_str()).collect();
        assert_eq!(names, vec!["main"]);
        // Unsupported extensions never enter the index at all.
        assert_eq!(index.status().files, 1);

        assert_eq!(index.update_files(&[".git/index".to_string()]), 0);
    }

    #[test]
    fn skips_oversized_and_binary_files() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "big.rs", &"fn a() {}\n".repeat(200_000));
        std::fs::write(temp.path().join("bin.rs"), b"fn a() {}\0\n").unwrap();
        let index = build(temp.path());
        assert_eq!(index.status().files, 0);
    }

    #[test]
    fn outline_returns_definitions_in_source_order() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "src/lib.rs",
            "pub struct Second;\npub fn first() {}\npub struct Third;\n",
        );
        let index = build(temp.path());
        let outline = index.file_outline("src/lib.rs");
        let names: Vec<&str> = outline.iter().map(|symbol| symbol.name.as_str()).collect();
        assert_eq!(names, vec!["Second", "first", "Third"]);
    }

    #[test]
    fn unknown_symbol_and_unindexed_file_return_empty() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "src/lib.rs", "fn known() {}\n");
        let index = build(temp.path());
        assert!(index.goto_definition("missing", None).is_empty());
        assert!(index.file_outline("nope.rs").is_empty());
    }

    #[test]
    fn language_detection_covers_supported_extensions() {
        assert_eq!(Lang::from_path("a/b.rs"), Some(Lang::Rust));
        assert_eq!(Lang::from_path("a/b.ts"), Some(Lang::TypeScript));
        assert_eq!(Lang::from_path("a/b.mts"), Some(Lang::TypeScript));
        assert_eq!(Lang::from_path("a/b.tsx"), Some(Lang::Tsx));
        assert_eq!(Lang::from_path("a/b.jsx"), Some(Lang::JavaScript));
        assert_eq!(Lang::from_path("a/b.cjs"), Some(Lang::JavaScript));
        assert_eq!(Lang::from_path("a/b.py"), Some(Lang::Python));
        assert_eq!(Lang::from_path("a/b.pyi"), Some(Lang::Python));
        assert_eq!(Lang::from_path("a/b.PY"), Some(Lang::Python));
        assert_eq!(Lang::from_path("a/b.RS"), Some(Lang::Rust));
        assert_eq!(Lang::from_path("a/b.txt"), None);
        assert_eq!(Lang::from_path("Makefile"), None);
    }

    #[test]
    fn indexes_this_repository_end_to_end() {
        use std::time::Instant;
        // Guards the real-world path: a genuine repository, real gitignore
        // semantics, and the three languages JetGit itself is written in.
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let index = SymbolIndex::new(root);
        let files = blocking_repo_files(root);
        assert!(files.len() > 10, "expected to discover source files");

        let started = Instant::now();
        let definitions = index.rebuild_from_files(files);
        let elapsed = started.elapsed();
        assert!(definitions > 100, "expected many definitions, got {definitions}");
        assert!(elapsed.as_secs() < 30, "index build took {elapsed:?}");

        // A symbol JetGit really uses, resolved from the file that uses it.
        let hits = index.goto_definition("useEditorStore", Some("src/features/editor/SourceEditor.tsx"));
        assert!(!hits.is_empty(), "expected to find useEditorStore");

        // Symbols in the new navigation feature resolve from their own definition site.
        let hit = index.goto_definition("createGotoDefinitionExtension", Some("src/features/editor/SourceEditor.tsx"));
        assert!(!hit.is_empty(), "expected to find createGotoDefinitionExtension");
        assert_eq!(hit[0].file_path, "src/features/editor/gotoDefinition.ts");
        assert_eq!(hit[0].col_utf16, 16);
    }


    #[test]
    fn indexes_module_level_factory_call_bindings() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "src/store.ts",
            "export const store = create(() => ({}));\nconst helper = makeHelper();\nexport const themed = create<State>()(persist(fn));\n",
        );
        write(
            temp.path(),
            "src/App.tsx",
            "export const App = memo(() => null);\n",
        );
        let index = build(temp.path());

        // `const x = call(...)` at module level is how every store, hook and
        // memo component in this codebase is declared.
        assert_eq!(index.goto_definition("store", None).len(), 1);
        assert_eq!(index.goto_definition("helper", None).len(), 1);
        assert_eq!(index.goto_definition("themed", None).len(), 1);
        assert_eq!(index.goto_definition("App", None).len(), 1);
    }

    #[test]
    fn excludes_function_local_call_bindings() {
        let temp = TempDir::new().unwrap();
        write(
            temp.path(),
            "src/a.ts",
            "function outer() {\n  const nested = make();\n  return nested;\n}\n",
        );
        let index = build(temp.path());
        // A local binding is not a jump target: indexing it would let a
        // Cmd-click resolve to an unrelated same-named local in another file.
        assert!(index.goto_definition("nested", None).is_empty());
        assert_eq!(index.goto_definition("outer", None).len(), 1);
    }


    #[test]
    fn removes_symbols_when_a_whole_directory_disappears() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "src/deep/a.ts", "export function fromDir() {}\n");
        let index = build(temp.path());
        assert_eq!(index.goto_definition("fromDir", None).len(), 1);

        // A recursive watcher reports the directory itself, not each file, so a
        // directory-only event must still drop the files beneath it.
        std::fs::remove_dir_all(temp.path().join("src")).unwrap();
        index.update_files(&["src".to_string()]);

        assert!(
            index.goto_definition("fromDir", None).is_empty(),
            "deleted directory left stale symbols behind"
        );
    }

    #[test]
    fn directory_removal_does_not_touch_similarly_named_siblings() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "src/a.ts", "export function inSrc() {}\n");
        write(temp.path(), "src2/b.ts", "export function inSrc2() {}\n");
        let index = build(temp.path());

        std::fs::remove_dir_all(temp.path().join("src")).unwrap();
        index.update_files(&["src".to_string()]);

        // `src/` must not match `src2/`: a prefix test without the trailing
        // separator would drop a neighbouring directory's symbols.
        assert!(index.goto_definition("inSrc", None).is_empty());
        assert_eq!(index.goto_definition("inSrc2", None).len(), 1);
    }

    #[test]
    fn update_files_returns_zero_when_only_non_symbol_files_change() {
        let temp = TempDir::new().unwrap();
        write(temp.path(), "src/a.ts", "export function target() {}\n");
        write(temp.path(), "README.md", "# hello\n");
        let index = build(temp.path());

        assert_eq!(index.update_files(&["README.md".to_string()]), 0);
        assert_eq!(index.update_files(&["src/a.ts".to_string()]), 0);
    }

    #[tokio::test]
    async fn ensure_index_respects_gitignore_and_deduplicates_concurrent_builds() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        write(root, ".gitignore", "ignored_dir/\n");
        write(root, "ignored_dir/secret.ts", "export function hiddenSym() {}\n");
        write(root, "src/visible.ts", "export function visibleSym() {}\n");
        // Initialize a git repository so `list_repo_files` honors `.gitignore`.
        let status = std::process::Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(root)
            .status()
            .unwrap();
        assert!(status.success());

        let (first, second) = tokio::join!(ensure_index(root), ensure_index(root));
        let first = first.unwrap();
        let second = second.unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(first.goto_definition("visibleSym", None).len(), 1);
        assert!(first.goto_definition("hiddenSym", None).is_empty());
    }
}
