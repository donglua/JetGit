/**
 * Mock `window.__TAURI_INTERNALS__` so the real React app renders against a
 * deterministic fictional repository. Nothing here ships in the app bundle:
 * `demo/` is only loaded by `demo/index.html`.
 */
import {
  REPO_PATH, allFiles, blameFor, branches, commitDetail, commitDiff, lastCommitMessage,
  listDirectory, logItems, readTextFile, recentMessages, searchInFiles,
  stashes, status, tags, workingDiff,
} from "./scenario";
import type { FileDiff, PushPreview, RepoStatus } from "../../src/types/ipc";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
type Args = Record<string, unknown>;
/** Handlers read named arguments, so field order in `invoke` never matters. */
type Handler = (args: Args) => unknown;

const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback = 0) => (typeof value === "number" ? value : fallback);
const bool = (value: unknown, fallback = false) => (typeof value === "boolean" ? value : fallback);

/** Short pause so async UI states (spinners, focus) settle like the real app. */
const LATENCY_MS = 8;
const wait = (ms = LATENCY_MS) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Fixture diffs are precomputed with the backend's hunk contract. */
function withHunks(diff: FileDiff | null): FileDiff {
  if (!diff) throw { code: "NOT_FOUND", message: "Diff unavailable in the demo fixture" };
  return diff;
}

function pushPreview(): PushPreview {
  return {
    branch: status.branch ?? "HEAD",
    remote: "origin",
    remoteBranch: status.branch ?? "HEAD",
    hasUpstream: Boolean(status.upstream),
    ahead: status.ahead,
    behind: status.behind,
    commits: logItems.slice(0, status.ahead),
  };
}

const forbidden = (what: string) => {
  throw { code: "DEMO_MODE", message: `${what} is disabled in the screenshot demo` };
};

const handlers: Record<string, Handler> = {
  get_git_version: () => "git version 2.47.1 (Apple Git-142)",
  set_git_executable: () => "git version 2.47.1 (Apple Git-142)",

  get_status: ({ repoPath }) => ({ ...status, repoRoot: str(repoPath, REPO_PATH) }) as RepoStatus,
  init_repo: () => undefined,
  list_directory: ({ relDir }) => listDirectory(str(relDir)),
  create_entry: () => forbidden("Creating files"),
  rename_entry: () => forbidden("Renaming files"),
  delete_entry: () => forbidden("Deleting files"),
  reveal_in_finder: () => undefined,
  read_text_file: ({ relPath }) => {
    const file = readTextFile(str(relPath));
    if (!file) throw { code: "NOT_FOUND", message: `${relPath} is not part of the demo project` };
    return file;
  },
  stat_repo_paths: ({ relPaths }) => {
    if (!Array.isArray(relPaths)) return [];
    const files = new Set(allFiles());
    return relPaths.map((relPath) =>
      typeof relPath === "string" && (files.has(relPath) || readTextFile(relPath) !== null),
    );
  },
  write_text_file: () => forbidden("Saving files"),
  watch_repo: () => undefined,
  list_repo_files: () => allFiles(),
  search_in_files: ({ query, caseSensitive, filePattern, maxResults }) =>
    searchInFiles(str(query), bool(caseSensitive), filePattern == null ? null : str(filePattern), num(maxResults, 200)),

  get_working_diff: ({ path }) => withHunks(workingDiff(str(path))),
  get_commit_diff: ({ hash, path }) => withHunks(commitDiff(str(hash), str(path))),
  get_stash_diff: () => forbidden("Stash diffs"),
  get_range_diff: () => forbidden("Range diffs"),
  compare_refs: () => forbidden("Ref comparison"),
  rollback_file: () => forbidden("Rollback"),
  rollback_hunk: () => forbidden("Hunk rollback"),
  execute_commit: () => forbidden("Committing"),
  get_last_commit_message: () => lastCommitMessage,

  list_branches: () => branches,
  checkout_branch: () => forbidden("Checking out branches"),
  create_branch: () => forbidden("Creating branches"),
  delete_branch: () => forbidden("Deleting branches"),
  merge_branch: () => forbidden("Merging"),
  abort_operation: () => forbidden("Aborting operations"),
  rebase_branch: () => forbidden("Rebasing"),
  continue_rebase: () => forbidden("Rebasing"),
  list_tags: () => tags,
  create_tag: () => forbidden("Creating tags"),
  delete_tag: () => forbidden("Deleting tags"),
  push_tag: () => forbidden("Pushing tags"),
  cherry_pick: () => forbidden("Cherry-picking"),
  revert_commit: () => forbidden("Reverting"),
  reset_to_commit: () => forbidden("Resetting"),
  git_fetch: () => ({ stdout: "", stderr: "" }),
  git_pull: () => forbidden("Pulling"),
  list_remotes: () => ["origin"],
  get_push_preview: () => pushPreview(),
  git_push: () => forbidden("Pushing"),

  get_log_page: ({ search, skip, limit, pathFilter }) => {
    const needle = str(search).trim().toLowerCase();
    const path = pathFilter == null ? null : str(pathFilter);
    const filtered = needle
      ? logItems.filter((item) => item.subject.toLowerCase().includes(needle))
      : path
        ? logItems.filter((item) => commitDetail(item.hash)?.files.some((file) => file.path === path))
        : logItems;
    const start = num(skip, 0);
    return filtered.slice(start, start + num(limit, 100));
  },
  get_commit_detail: ({ hash }) => {
    const detail = commitDetail(str(hash));
    if (!detail) throw { code: "NOT_FOUND", message: `Unknown commit ${hash}` };
    return detail;
  },
  get_recent_commit_messages: () => recentMessages,
  list_stashes: () => stashes,
  create_stash: () => forbidden("Stashing"),
  apply_stash: () => forbidden("Applying stashes"),
  drop_stash: () => forbidden("Dropping stashes"),
  get_stash_detail: ({ reference }) => {
    const entry = stashes.find((item) => item.reference === reference);
    if (!entry) throw { code: "NOT_FOUND", message: `Unknown stash ${reference}` };
    return {
      index: entry.index,
      reference: entry.reference,
      hash: entry.hash,
      message: entry.message,
      timestamp: entry.timestamp,
      files: [{ path: "src/presence/presence.css", oldPath: null, status: "M" }],
    };
  },
  get_file_blame: ({ path }) => blameFor(str(path)),
  get_merge_conflict: () => forbidden("Conflict resolution"),
  apply_merge_resolution: () => forbidden("Conflict resolution"),
  add_to_gitignore: () => forbidden("Editing .gitignore"),
};

// Tauri plugin commands, keyed by their `plugin:<name>|<command>` name.
const pluginHandlers: Record<string, Handler> = {
  "plugin:event|listen": () => 1,
  "plugin:event|unlisten": () => undefined,
  "plugin:event|emit": () => undefined,
  "plugin:event|emit_to": () => undefined,
  "plugin:dialog|open": () => REPO_PATH,
  "plugin:dialog|save": () => null,
  "plugin:dialog|message": () => undefined,
  "plugin:dialog|ask": () => true,
  "plugin:dialog|confirm": () => true,
  "plugin:path|resolve_directory": () => REPO_PATH,
  "plugin:opener|open_path": () => undefined,
};

let callbackId = 1;

export function installMockTauri() {
  const internals = {
    invoke: (async (command: string, args: Args = {}) => {
      const handler = pluginHandlers[command] ?? handlers[command];
      if (!handler) {
        console.warn(`[demo] unhandled Tauri command: ${command}`, args);
        return null;
      }
      await wait();
      return handler(args);
    }) as Invoke,
    transformCallback: (callback: (payload: unknown) => void) => {
      const id = callbackId++;
      (window as unknown as Record<string, unknown>)[`_demoCallback${id}`] = callback;
      return id;
    },
    unregisterCallback: (id: number) => {
      delete (window as unknown as Record<string, unknown>)[`_demoCallback${id}`];
    },
    convertFileSrc: (filePath: string) => filePath,
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    plugins: {},
  };
  const target = window as unknown as Record<string, unknown>;
  target.__TAURI_INTERNALS__ = internals;
  target.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };

}
