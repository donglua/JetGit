import { Channel, invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type {
  AiCommitRequest, AiConfigView, AiReviewChatRequest, AiStreamEvent, AiTestResult, AiPreferences,
  BlameLine, BranchCompareResult, BranchInfo, CliStatus, CommitDetail, CommitLogItem, CommitRequest, CommitResult,
  DirEntry, DragHoverPayload, FileCommitSelection, FileDiff, MergeConflictData, OpenFilePayload, OpenRepoPayload, PushPreview,
  RegisterWindowRepoResult, RepoChangedEvent, RepoStatus, ResetMode, SearchFilesResponse, StashDetail,
  StashEntry, SyncResult, TagInfo, TextFileContent, UpsertAiProfileInput, WindowBootstrap, WindowCloseRequest,
  SymbolIndexStatus, SymbolLocation, SymbolsChangedEvent,
} from "../types/ipc";

export const api = {
  getWindowBootstrap: () => invoke<WindowBootstrap>("get_window_bootstrap"),
  markFrontendReady: () => invoke<void>("mark_frontend_ready"),
  registerWindowRepo: (repoPath: string) => invoke<RegisterWindowRepoResult>("register_window_repo", { repoPath }),
  openNewWindow: (repoPath: string | null = null) => invoke<void>("open_new_window", { repoPath }),
  respondWindowClose: (allow: boolean) => invoke<void>("respond_window_close", { allow }),
  getCliStatus: () => invoke<CliStatus>("get_cli_status"),
  installCli: () => invoke<CliStatus>("install_cli"),
  uninstallCli: () => invoke<CliStatus>("uninstall_cli"),
  getGitVersion: () => invoke<string>("get_git_version"),
  setGitExecutable: (path: string | null) => invoke<string>("set_git_executable", { path }),
  getStatus: (repoPath: string) => invoke<RepoStatus>("get_status", { repoPath }),
  initRepo: (repoPath: string) => invoke<void>("init_repo", { repoPath }),
  listDirectory: (repoPath: string, relDir = "", showIgnored = false) =>
    invoke<DirEntry[]>("list_directory", { repoPath, relDir, showIgnored }),
  createEntry: (repoPath: string, relPath: string, isDir: boolean) =>
    invoke<void>("create_entry", { repoPath, relPath, isDir }),
  renameEntry: (repoPath: string, oldRel: string, newRel: string) =>
    invoke<void>("rename_entry", { repoPath, oldRel, newRel }),
  deleteEntry: (repoPath: string, relPath: string) =>
    invoke<void>("delete_entry", { repoPath, relPath }),
  revealInFinder: (repoPath: string, relPath: string) =>
    invoke<void>("reveal_in_finder", { repoPath, relPath }),
  readTextFile: (repoPath: string, relPath: string) =>
    invoke<TextFileContent>("read_text_file", { repoPath, relPath }),
  statRepoPaths: (repoPath: string, relPaths: string[]) =>
    invoke<boolean[]>("stat_repo_paths", { repoPath, relPaths }),
  readRepoImage: (repoPath: string, relPath: string) =>
    invoke<string | null>("read_repo_image", { repoPath, relPath }),
  openExternalUrl: (url: string) =>
    invoke<void>("open_external_url", { url }),
  writeTextFile: (repoPath: string, relPath: string, content: string) =>
    invoke<number>("write_text_file", { repoPath, relPath, content }),
  watchRepo: (repoPath: string) => invoke<void>("watch_repo", { repoPath }),
  listRepoFiles: (repoPath: string) => invoke<string[]>("list_repo_files", { repoPath }),
  searchInFiles: (repoPath: string, query: string, caseSensitive = false, filePattern: string | null = null, maxResults = 500) =>
    invoke<SearchFilesResponse>("search_in_files", { repoPath, query, caseSensitive, filePattern, maxResults }),

  prepareSymbolIndex: (repoPath: string) => invoke<SymbolIndexStatus>("prepare_symbol_index", { repoPath }),
  getSymbolIndexStatus: (repoPath: string) =>
    invoke<SymbolIndexStatus | null>("get_symbol_index_status", { repoPath }),
  gotoDefinition: (repoPath: string, symbol: string, currentFile: string | null = null) =>
    invoke<SymbolLocation[]>("goto_definition", { repoPath, symbol, currentFile }),
  getFileSymbols: (repoPath: string, relPath: string) =>
    invoke<SymbolLocation[]>("get_file_symbols", { repoPath, relPath }),

  getWorkingDiff: (repoPath: string, path: string, oldPath?: string | null) =>
    invoke<FileDiff>("get_working_diff", { repoPath, path, oldPath: oldPath ?? null }),
  getCommitDiff: (repoPath: string, commitHash: string, path: string, oldPath?: string | null) =>
    invoke<FileDiff>("get_commit_diff", { repoPath, commitHash, path, oldPath: oldPath ?? null }),
  compareRefs: (repoPath: string, baseRef: string, targetRef: string) =>
    invoke<BranchCompareResult>("compare_refs", { repoPath, baseRef, targetRef }),
  getRangeDiff: (repoPath: string, baseRef: string, targetRef: string, path: string, oldPath?: string | null) =>
    invoke<FileDiff>("get_range_diff", { repoPath, baseRef, targetRef, path, oldPath: oldPath ?? null }),
  rollbackFile: (repoPath: string, path: string, isUntracked = false) =>
    invoke<void>("rollback_file", { repoPath, path, isUntracked }),
  rollbackHunk: (repoPath: string, path: string, hunkId: number) =>
    invoke<string>("rollback_hunk", { repoPath, path, hunkId }),
  executeCommit: (repoPath: string, request: CommitRequest, commitAndPush = false) =>
    invoke<CommitResult>("execute_commit", { repoPath, request, commitAndPush }),
  getLastCommitMessage: (repoPath: string) =>
    invoke<string>("get_last_commit_message", { repoPath }),

  listBranches: (repoPath: string) => invoke<BranchInfo[]>("list_branches", { repoPath }),
  checkoutBranch: (repoPath: string, name: string) =>
    invoke<void>("checkout_branch", { repoPath, name }),
  createBranch: (repoPath: string, name: string, startPoint?: string | null, checkout = true) =>
    invoke<void>("create_branch", { repoPath, name, startPoint: startPoint ?? null, checkout }),
  deleteBranch: (repoPath: string, name: string, force = false) =>
    invoke<void>("delete_branch", { repoPath, name, force }),
  mergeBranch: (repoPath: string, name: string) =>
    invoke<SyncResult>("merge_branch", { repoPath, name }),
  abortOperation: (repoPath: string) => invoke<void>("abort_operation", { repoPath }),
  rebaseBranch: (repoPath: string, onto: string) =>
    invoke<SyncResult>("rebase_branch", { repoPath, onto }),
  continueRebase: (repoPath: string) =>
    invoke<SyncResult>("continue_rebase", { repoPath }),
  listTags: (repoPath: string) => invoke<TagInfo[]>("list_tags", { repoPath }),
  createTag: (repoPath: string, name: string, target: string | null = null, message: string | null = null) =>
    invoke<void>("create_tag", { repoPath, name, target, message }),
  deleteTag: (repoPath: string, name: string) =>
    invoke<void>("delete_tag", { repoPath, name }),
  pushTag: (repoPath: string, name: string, remote: string | null = null) =>
    invoke<SyncResult>("push_tag", { repoPath, name, remote }),
  cherryPick: (repoPath: string, hash: string) =>
    invoke<SyncResult>("cherry_pick", { repoPath, hash }),
  revertCommit: (repoPath: string, hash: string, mainline?: number | null) =>
    invoke<SyncResult>("revert_commit", { repoPath, hash, mainline: mainline ?? null }),
  resetToCommit: (repoPath: string, hash: string, mode: ResetMode) =>
    invoke<void>("reset_to_commit", { repoPath, hash, mode }),
  fetch: (repoPath: string) => invoke<SyncResult>("git_fetch", { repoPath }),
  pull: (repoPath: string, rebase = false) => invoke<SyncResult>("git_pull", { repoPath, rebase }),
  listRemotes: (repoPath: string) => invoke<string[]>("list_remotes", { repoPath }),
  getPushPreview: (repoPath: string, remote: string | null = null) =>
    invoke<PushPreview>("get_push_preview", { repoPath, remote }),
  push: (repoPath: string, setUpstream = false, remote: string | null = null, forceWithLease = false) =>
    invoke<SyncResult>("git_push", { repoPath, setUpstream, remote, forceWithLease }),

  getLogPage: (repoPath: string, branchFilter: string | null, search: string | null, skip: number, limit = 100, pathFilter: string | null = null) =>
    invoke<CommitLogItem[]>("get_log_page", { repoPath, branchFilter, search, pathFilter, skip, limit }),
  getCommitDetail: (repoPath: string, hash: string) =>
    invoke<CommitDetail>("get_commit_detail", { repoPath, hash }),
  getRecentCommitMessages: (repoPath: string, limit = 20) =>
    invoke<string[]>("get_recent_commit_messages", { repoPath, limit }),
  getStashDiff: (repoPath: string, reference: string, path: string, oldPath?: string | null) =>
    invoke<FileDiff>("get_stash_diff", { repoPath, reference, path, oldPath: oldPath ?? null }),
  listStashes: (repoPath: string) => invoke<StashEntry[]>("list_stashes", { repoPath }),
  createStash: (repoPath: string, message: string | null, includeUntracked: boolean) =>
    invoke<void>("create_stash", { repoPath, message, includeUntracked }),
  applyStash: (repoPath: string, reference: string, pop = false) =>
    invoke<SyncResult>("apply_stash", { repoPath, reference, pop }),
  dropStash: (repoPath: string, reference: string) =>
    invoke<void>("drop_stash", { repoPath, reference }),
  getStashDetail: (repoPath: string, reference: string) =>
    invoke<StashDetail>("get_stash_detail", { repoPath, reference }),
  getFileBlame: (repoPath: string, path: string) => invoke<BlameLine[]>("get_file_blame", { repoPath, path }),
  getMergeConflict: (repoPath: string, path: string) =>
    invoke<MergeConflictData>("get_merge_conflict", { repoPath, path }),
  applyMergeResolution: (repoPath: string, path: string, resolvedContent: string) =>
    invoke<void>("apply_merge_resolution", { repoPath, path, resolvedContent }),
  addToGitignore: (repoPath: string, pattern: string) =>
    invoke<void>("add_to_gitignore", { repoPath, pattern }),

  aiGetConfig: () => invoke<AiConfigView>("ai_get_config"),
  aiUpsertProfile: (input: UpsertAiProfileInput) => invoke<AiConfigView>("ai_upsert_profile", { input }),
  aiDeleteProfile: (profileId: string) => invoke<AiConfigView>("ai_delete_profile", { profileId }),
  aiUpdatePreferences: (preferences: AiPreferences) =>
    invoke<AiConfigView>("ai_update_preferences", { preferences }),
  aiTestProfile: (input: UpsertAiProfileInput) => invoke<AiTestResult>("ai_test_profile", { input }),
  aiListModels: (input: UpsertAiProfileInput) => invoke<string[]>("ai_list_models", { input }),
  aiComputeDiffHash: (repoPath: string, selections: FileCommitSelection[], amend: boolean) =>
    invoke<string>("ai_compute_diff_hash", { repoPath, selections, amend }),
  aiGenerateCommit: (repoPath: string, request: AiCommitRequest, onEvent: (event: AiStreamEvent) => void) => {
    const channel = new Channel<AiStreamEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("ai_generate_commit", { repoPath, request, onEvent: channel });
  },
  aiReviewChanges: (repoPath: string, request: AiCommitRequest, onEvent: (event: AiStreamEvent) => void) => {
    const channel = new Channel<AiStreamEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("ai_review_changes", { repoPath, request, onEvent: channel });
  },
  aiReviewChat: (repoPath: string, request: AiReviewChatRequest, onEvent: (event: AiStreamEvent) => void) => {
    const channel = new Channel<AiStreamEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("ai_review_chat", { repoPath, request, onEvent: channel });
  },
  aiCancelRequest: (requestId: string) => invoke<boolean>("ai_cancel_request", { requestId }),
};

function listenCurrentWindow<T>(event: string, callback: (payload: T) => void): Promise<UnlistenFn> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return Promise.resolve(() => {});
  }
  return getCurrentWebviewWindow().listen<T>(event, (received) => callback(received.payload));
}

export function onRepoChanged(callback: (event: RepoChangedEvent) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<RepoChangedEvent>("repo:changed", callback);
}

/**
 * Listens for symbol index updates so cached go-to-definition answers can be
 * invalidated instead of pointing at renamed or deleted symbols.
 */
export function onSymbolsChanged(callback: (event: SymbolsChangedEvent) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<SymbolsChangedEvent>("symbols:changed", callback);
}

export function onCloseActiveRequested(callback: () => void): Promise<UnlistenFn> {
  return listenCurrentWindow("menu:close-active", () => callback());
}

export function onWindowCloseRequested(callback: (request: WindowCloseRequest) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<WindowCloseRequest>("window:close-requested", callback);
}

export function onWindowOpenRepo(callback: (payload: OpenRepoPayload) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<OpenRepoPayload>("window:open-repo", callback);
}

export function onWindowOpenFile(callback: (payload: OpenFilePayload) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<OpenFilePayload>("window:open-file", callback);
}

export function onWindowDragHover(callback: (payload: DragHoverPayload) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<DragHoverPayload>("window:drag-hover", callback);
}

/**
 * Listens for AI configuration changes saved from any window. Preferences are
 * shared by every window, so a profile added in one window must show up in the
 * others without a reload.
 */
export function onAiConfigChanged(callback: (config: AiConfigView) => void): Promise<UnlistenFn> {
  return listenCurrentWindow<AiConfigView>("ai:config-changed", callback);
}
