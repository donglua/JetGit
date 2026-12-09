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
import type {
  AiConfigView, AiDiffStats, AiModelProfileView, AiPreferences, AiReviewResult, AiStreamEvent,
  CliStatus, FileDiff, PushPreview, RegisterWindowRepoResult, RepoStatus, UpsertAiProfileInput,
  WindowBootstrap,
} from "../../src/types/ipc";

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

/* ------------------------------------------------------------------ *
 * AI demo state. Mutable so the Settings page can add, edit and delete
 * profiles without a backend; every response is recomputed from here.
 * ------------------------------------------------------------------ */

const DEFAULT_AI_PREFERENCES: AiPreferences = {
  defaultCommitProfileId: "demo-1",
  defaultReviewProfileId: "demo-1",
  commitLanguage: "auto",
  conventionalCommits: true,
  includeRecentCommits: 8,
  reviewBeforeCommit: false,
  customCommitInstructions: "",
  customReviewInstructions: "",
};

const aiState = {
  profiles: [{
    id: "demo-1",
    name: "Demo GPT",
    provider: "openaiCompatible",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    apiKey: "demo-key-not-sent-anywhere",
    temperature: null,
    maxTokens: null,
    timeoutSecs: null,
  }] as Array<StoredAiProfile>,
  preferences: { ...DEFAULT_AI_PREFERENCES },
  nextId: 2,
};

type StoredAiProfile = Omit<AiModelProfileView, "hasApiKey" | "apiKeyPreview"> & { apiKey: string };

const aiKeyPresent = (apiKey: string) => apiKey.trim().length > 0;

function aiConfigView(): AiConfigView {
  return {
    profiles: aiState.profiles.map(({ apiKey, ...view }) => ({
      ...view,
      hasApiKey: aiKeyPresent(apiKey),
      apiKeyPreview: aiKeyPresent(apiKey) ? "sk-···demo" : null,
    })),
    preferences: { ...aiState.preferences },
  };
}

function demoDiffStats(): AiDiffStats {
  const total = status.changes.length + status.untracked.length;
  return {
    includedFiles: total,
    totalFiles: total + 1,
    truncatedFiles: [],
    skippedFiles: [{ path: "pnpm-lock.yaml", reason: "lockfile" }],
    diffHash: "demo-hash",
    charCount: 1284,
  };
}

/** The demo Channel arrives as a bare object; never assume it has a callback. */
function emitToChannel(args: Args, events: AiStreamEvent[]) {
  const channel = args.onEvent as { onmessage?: (event: AiStreamEvent) => void } | undefined;
  for (const event of events) channel?.onmessage?.(event);
}

const emitText = (requestId: string, text: string): AiStreamEvent[] =>
  // Split on word boundaries so the UI exercises incremental rendering.
  text.split(/(?<=\s)/).map((chunk) => ({ event: "delta" as const, data: { requestId, text: chunk } }));

const DEMO_COMMIT_MESSAGE = "feat(demo): stream an AI generated commit message";

const DEMO_REVIEW_SUMMARY = "Two notes on the streaming helpers: one real edge case and one style nit.";

const demoReview = (): AiReviewResult => {
  const stats = demoDiffStats();
  return {
    sessionId: "demo-session",
    verdict: "warning",
    summary: DEMO_REVIEW_SUMMARY,
    findings: [
      {
        id: "f1",
        severity: "warning",
        category: "logic",
        title: "Streaming reader can drop the final partial line",
        file: "src/types/ipc.ts",
        line: 214,
        endLine: 218,
        explanation: "The buffer is only flushed on a newline, so a reply without a trailing newline loses its last chunk.",
        suggestion: "Flush the remaining buffer when the stream ends.",
        codeSnippet: "if (buffer.length > 0) flush(buffer);",
      },
      {
        id: "f2",
        severity: "info",
        category: "style",
        title: "Duplicate helper name shadows the test helper",
        file: "src/test/memoryStorage.ts",
        line: 12,
        endLine: null,
        explanation: "The new local helper repeats the name already used by the test fixture.",
        suggestion: "Rename one of them to keep the intent obvious.",
        codeSnippet: null,
      },
    ],
    rawMarkdown: null,
    diffStats: stats,
    profileName: aiState.profiles[0]?.name ?? "Demo GPT",
    model: aiState.profiles[0]?.model ?? "gpt-4o-mini",
    latencyMs: 1480,
  };
};

const demoChatAnswer =
  "The warning is about the last chunk of a stream: a reply that ends without a trailing newline " +
  "stays in the buffer and never reaches the UI. Flushing on stream end fixes it.";

const demoCliStatus = (installed = false): CliStatus => ({
  supported: true,
  installed,
  installPath: installed ? "~/.local/bin/jetgit" : null,
  inPath: installed,
  pathHint: null,
});

const handlers: Record<string, Handler> = {
  get_window_bootstrap: (): WindowBootstrap => ({ label: "main", initialRepo: null, initialFile: null }),
  mark_frontend_ready: () => undefined,
  register_window_repo: (): RegisterWindowRepoResult => ({ redirected: false }),
  open_new_window: () => forbidden("Opening new windows"),
  respond_window_close: () => undefined,
  get_cli_status: () => demoCliStatus(false),
  install_cli: () => forbidden("Installing the CLI"),
  uninstall_cli: () => forbidden("Uninstalling the CLI"),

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
  read_repo_image: () => null,
  open_external_url: () => undefined,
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

  ai_get_config: () => aiConfigView(),
  ai_upsert_profile: ({ input }) => {
    const next = (input ?? {}) as UpsertAiProfileInput;
    const existing = next.id ? aiState.profiles.find((profile) => profile.id === next.id) : undefined;
    const apiKey = next.apiKey?.mode === "set"
      ? next.apiKey.value
      : next.apiKey?.mode === "clear"
        ? ""
        : existing?.apiKey ?? "";
    const stored: StoredAiProfile = {
      id: existing?.id ?? `demo-${aiState.nextId++}`,
      name: str(next.name, existing?.name ?? "Untitled model"),
      provider: next.provider ?? existing?.provider ?? "openaiCompatible",
      baseUrl: str(next.baseUrl, existing?.baseUrl ?? ""),
      model: str(next.model, existing?.model ?? ""),
      temperature: next.temperature ?? null,
      maxTokens: next.maxTokens ?? null,
      timeoutSecs: next.timeoutSecs ?? null,
      apiKey,
    };
    if (existing) aiState.profiles = aiState.profiles.map((profile) => profile.id === stored.id ? stored : profile);
    else aiState.profiles = [...aiState.profiles, stored];
    return aiConfigView();
  },
  ai_delete_profile: ({ profileId }) => {
    const id = str(profileId);
    aiState.profiles = aiState.profiles.filter((profile) => profile.id !== id);
    const { preferences } = aiState;
    if (preferences.defaultCommitProfileId === id) preferences.defaultCommitProfileId = null;
    if (preferences.defaultReviewProfileId === id) preferences.defaultReviewProfileId = null;
    return aiConfigView();
  },
  ai_update_preferences: ({ preferences }) => {
    aiState.preferences = { ...aiState.preferences, ...(preferences as Partial<AiPreferences> ?? {}) };
    return aiConfigView();
  },
  ai_test_profile: ({ input }) => {
    const next = (input ?? {}) as UpsertAiProfileInput;
    const model = str(next.model) || aiState.profiles[0]?.model || "gpt-4o-mini";
    return { ok: true, latencyMs: 312, model, message: "Connected" };
  },
  ai_list_models: () => ["gpt-4o-mini", "gpt-4o", "deepseek-chat", "claude-sonnet-4-5"],
  ai_compute_diff_hash: ({ selections }) => {
    const paths = Array.isArray(selections)
      ? selections.map((item) => str((item as { path?: unknown })?.path)).join("\u0000")
      : "";
    // A stable fake digest keeps Before Commit cache hits deterministic in the demo.
    let hash = 0x811c9dc5;
    for (let index = 0; index < paths.length; index++) {
      hash = Math.imul(hash ^ paths.charCodeAt(index), 0x01000193) >>> 0;
    }
    return `demo-${hash.toString(16).padStart(8, "0")}`;
  },
  ai_generate_commit: (args) => {
    const requestId = str((args.request as Args)?.requestId, "demo-commit");
    const profile = aiState.profiles[0];
    emitToChannel(args, [
      { event: "meta", data: { requestId, profileName: profile?.name ?? "Demo GPT", model: profile?.model ?? "gpt-4o-mini", diffStats: demoDiffStats() } },
      ...emitText(requestId, DEMO_COMMIT_MESSAGE),
      { event: "done", data: { requestId, text: DEMO_COMMIT_MESSAGE, usage: { promptTokens: 812, completionTokens: 24 }, latencyMs: 1140 } },
    ]);
    return undefined;
  },
  ai_review_changes: (args) => {
    const requestId = str((args.request as Args)?.requestId, "demo-review");
    const review = demoReview();
    const profile = aiState.profiles[0];
    emitToChannel(args, [
      { event: "meta", data: { requestId, profileName: review.profileName, model: review.model, diffStats: review.diffStats } },
      ...emitText(requestId, DEMO_REVIEW_SUMMARY),
      { event: "done", data: { requestId, text: DEMO_REVIEW_SUMMARY, review, usage: { promptTokens: 2140, completionTokens: 186 }, latencyMs: review.latencyMs } },
    ]);
    return undefined;
  },
  ai_review_chat: (args) => {
    const requestId = str((args.request as Args)?.requestId, "demo-chat");
    emitToChannel(args, [
      { event: "meta", data: { requestId, profileName: aiState.profiles[0]?.name ?? "Demo GPT", model: aiState.profiles[0]?.model ?? "gpt-4o-mini" } },
      ...emitText(requestId, demoChatAnswer),
      { event: "done", data: { requestId, text: demoChatAnswer, latencyMs: 880 } },
    ]);
    return undefined;
  },
  ai_cancel_request: () => true,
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
  // The demo is always a focused foreground tab; the workbench reads this to
  // decide whether to draw the unfocused frame.
  "plugin:window|is_focused": () => true,
  "plugin:window|start_dragging": () => undefined,
  "plugin:window|toggle_maximize": () => undefined,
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
  // The mock is not a native window: there is no NSVisualEffectView behind the
  // webview, so translucent frame surfaces would composite over blank white.
  // `useWindowFocusSync` checks this marker to keep the opaque palette here.
  target.__JETGIT_DEMO__ = true;
}
