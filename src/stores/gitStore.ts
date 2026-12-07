import { create } from "zustand";
import { api } from "../api/tauri";
import {
  asAppError, type AppErrorPayload, type BranchInfo, type CommitDetail,
  type CommitLogItem, type CommitRequest, type FileCommitSelection, type FileDiff,
  type RepoStatus, type ResetMode, type StashDetail, type StashEntry, type TagInfo,
} from "../types/ipc";
import { isNotFullyMergedError } from "../utils/branchGroups";
import { toggleHunkSelection, toggleLineSelection, type FileSelectionState } from "../utils/diffSelection";
import { refreshCoordinator, type RefreshScope } from "../utils/refreshCoordinator";
import { reconcileSelectedStash } from "../utils/stashReconcile";
import { confirmAction } from "./dialogStore";
import { useAiStore } from "./aiStore";
import { notify } from "./notificationStore";
import { currentRepoGeneration, isCurrentRepoRequest } from "./repoSession";
import { useWorkspaceStore } from "./workspaceStore";

interface GitState {
  status: RepoStatus | null;
  branches: BranchInfo[];
  tags: TagInfo[];
  logItems: CommitLogItem[];
  selectedCommit: CommitDetail | null;
  selectedHash: string | null;
  selectionMap: Record<string, FileSelectionState>;
  commitMessage: string;
  amend: boolean;
  recentMessages: string[];
  busyAction: string | null;
  errorToast: AppErrorPayload | null;
  logLoading: boolean;
  logHasMore: boolean;
  logBranch: string | null;
  logSearch: string;
  logPath: string | null;
  logQueryKey: string | null;
  logStale: boolean;
  stashes: StashEntry[];
  selectedStash: StashDetail | null;
  refreshAll: (repoPath: string) => Promise<void>;
  refreshStatus: (repoPath: string) => Promise<void>;
  refreshBranches: (repoPath: string) => Promise<void>;
  refreshTags: (repoPath: string) => Promise<void>;
  setSelection: (path: string, selection: FileSelectionState) => void;
  toggleFile: (path: string) => void;
  toggleFolder: (paths: string[], selected: boolean) => void;
  toggleHunk: (path: string, diff: FileDiff, hunkId: number) => void;
  toggleLine: (path: string, diff: FileDiff, lineIndex: number) => void;
  setCommitMessage: (message: string) => void;
  setAmend: (repoPath: string, amend: boolean) => Promise<void>;
  /**
   * The single source of truth for "what will be committed": `commit()`, the AI
   * commit generator and AI review all derive their diff from it, so the AI
   * always sees exactly the checked files, hunks and lines.
   */
  buildCommitSelections: () => FileCommitSelection[];
  commit: (repoPath: string, andPush?: boolean) => Promise<boolean>;
  /** `commit()` guarded by the optional pre-commit AI review (spec §2.2). */
  commitWithReview: (repoPath: string, andPush?: boolean) => Promise<boolean>;
  rollbackFile: (repoPath: string, path: string, isUntracked?: boolean) => Promise<void>;
  rollbackFiles: (repoPath: string, items: Array<{ path: string; isUntracked: boolean }>) => Promise<void>;
  checkoutBranch: (repoPath: string, name: string) => Promise<void>;
  createBranch: (repoPath: string, name: string, startPoint?: string | null) => Promise<void>;
  deleteBranch: (repoPath: string, name: string, force?: boolean) => Promise<"deleted" | "not-merged" | "failed">;
  mergeBranch: (repoPath: string, name: string) => Promise<void>;
  createTag: (repoPath: string, name: string, target: string | null, message: string | null, push?: boolean) => Promise<boolean>;
  deleteTag: (repoPath: string, name: string) => Promise<void>;
  pushTag: (repoPath: string, name: string) => Promise<void>;
  sync: (
    repoPath: string,
    action: "fetch" | "pull" | "push",
    options?: { rebase?: boolean; remote?: string | null; setUpstream?: boolean; forceWithLease?: boolean },
  ) => Promise<boolean>;
  abortOperation: (repoPath: string) => Promise<void>;
  rebaseBranch: (repoPath: string, onto: string) => Promise<void>;
  continueRebase: (repoPath: string) => Promise<void>;
  cherryPick: (repoPath: string, hash: string) => Promise<void>;
  revertCommit: (repoPath: string, hash: string, mainline?: number | null) => Promise<void>;
  resetToCommit: (repoPath: string, hash: string, mode: ResetMode) => Promise<void>;
  initRepo: (repoPath: string) => Promise<void>;
  loadLog: (repoPath: string, reset?: boolean) => Promise<void>;
  markLogStale: () => void;
  selectCommit: (repoPath: string, hash: string) => Promise<void>;
  setLogFilter: (branch: string | null, search: string) => void;
  setLogPath: (logPath: string | null) => void;
  showPathHistory: (repoPath: string, path: string) => Promise<void>;
  clearPathHistory: (repoPath: string) => Promise<void>;
  refreshStashes: (repoPath: string) => Promise<void>;
  selectStash: (repoPath: string, reference: string | null) => Promise<void>;
  createStash: (repoPath: string, message: string | null, includeUntracked: boolean) => Promise<void>;
  applyStash: (repoPath: string, reference: string, pop?: boolean) => Promise<void>;
  dropStash: (repoPath: string, reference: string) => Promise<void>;
  clearError: () => void;
}

const fail = (error: unknown) => useGitStore.setState({ errorToast: asAppError(error), busyAction: null, logLoading: false });

/**
 * The AI review describes one exact selection, so any change to the working tree
 * or to the checkboxes makes that description outdated. Both stores import each
 * other, but only reference one another inside function bodies, so module
 * evaluation order never matters.
 */
const markReviewStale = () => useAiStore.getState().markReviewStale();
const ALL_REFRESH_SCOPES: RefreshScope[] = ["status", "branches", "tags", "stashes", "log"];

export function buildLogQueryKey(repoPath: string, branch: string | null, search: string, logPath: string | null): string {
  return `${repoPath}\0${branch ?? ""}\0${search}\0${logPath ?? ""}`;
}

function sameLogItemsPrefix(existing: CommitLogItem[], incoming: CommitLogItem[]): boolean {
  if (incoming.length > existing.length) return false;
  for (let i = 0; i < incoming.length; i++) {
    const a = existing[i]!;
    const b = incoming[i]!;
    if (a.hash !== b.hash || a.refs.length !== b.refs.length) return false;
    for (let j = 0; j < a.refs.length; j++) {
      if (a.refs[j] !== b.refs[j]) return false;
    }
  }
  return true;
}

let statusRequest = 0;
let branchesRequest = 0;
let recentMessagesRequest = 0;
let amendRequest = 0;
let logRequest = 0;
let commitDetailRequest = 0;
let stashesRequest = 0;
let stashDetailRequest = 0;
let tagsRequest = 0;

export const useGitStore = create<GitState>((set, get) => ({
  status: null, branches: [], tags: [], logItems: [], selectedCommit: null, selectedHash: null, selectionMap: {},
  commitMessage: "", amend: false, recentMessages: [], busyAction: null, errorToast: null,
  logLoading: false, logHasMore: true, logBranch: null, logSearch: "", logPath: null, logQueryKey: null, logStale: false,
  stashes: [], selectedStash: null,
  refreshAll: async (repoPath) => {
    const generation = currentRepoGeneration();
    const request = ++recentMessagesRequest;
    const loadRecentMessages = async () => {
      try {
        const recentMessages = await api.getRecentCommitMessages(repoPath, 20);
        if (isCurrentRepoRequest(repoPath, generation) && request === recentMessagesRequest) set({ recentMessages });
      } catch { /* non-git/unborn */ }
    };
    const logTask = useWorkspaceStore.getState().logVisible
      ? get().loadLog(repoPath, true)
      : (get().markLogStale(), Promise.resolve());
    await Promise.all([
      get().refreshStatus(repoPath),
      get().refreshBranches(repoPath),
      get().refreshTags(repoPath),
      get().refreshStashes(repoPath),
      loadRecentMessages(),
      logTask,
    ]);
  },
  refreshStatus: (repoPath) => refreshCoordinator.runCoalesced(repoPath, "status", async () => {
    const generation = currentRepoGeneration();
    const request = ++statusRequest;
    try {
      const status = await api.getStatus(repoPath);
      if (!isCurrentRepoRequest(repoPath, generation) || request !== statusRequest) return;
      const paths = [...status.changes, ...status.untracked, ...status.conflicts];
      set((state) => {
        const selectionMap = Object.fromEntries(paths.map((file) => [file.path, state.selectionMap[file.path] ?? { kind: "full" }]));
        return { status, selectionMap, amend: status.isUnbornHead ? false : state.amend };
      });
      markReviewStale();
    } catch (error) {
      if (isCurrentRepoRequest(repoPath, generation) && request === statusRequest) fail(error);
    }
  }),
  refreshBranches: (repoPath) => refreshCoordinator.runCoalesced(repoPath, "branches", async () => {
    const generation = currentRepoGeneration();
    const request = ++branchesRequest;
    try {
      const branches = await api.listBranches(repoPath);
      if (isCurrentRepoRequest(repoPath, generation) && request === branchesRequest) set({ branches });
    } catch {
      if (isCurrentRepoRequest(repoPath, generation) && request === branchesRequest) set({ branches: [] });
    }
  }),
  refreshTags: (repoPath) => refreshCoordinator.runCoalesced(repoPath, "tags", async () => {
    const generation = currentRepoGeneration();
    const request = ++tagsRequest;
    try {
      const tags = await api.listTags(repoPath);
      if (isCurrentRepoRequest(repoPath, generation) && request === tagsRequest) set({ tags });
    } catch {
      if (isCurrentRepoRequest(repoPath, generation) && request === tagsRequest) set({ tags: [] });
    }
  }),
  setSelection: (path, selection) => {
    set((state) => ({ selectionMap: { ...state.selectionMap, [path]: selection } }));
    markReviewStale();
  },
  toggleFile: (path) => {
    set((state) => ({
      selectionMap: { ...state.selectionMap, [path]: state.selectionMap[path]?.kind === "full" ? { kind: "none" } : { kind: "full" } },
    }));
    markReviewStale();
  },
  toggleFolder: (paths, selected) => {
    set((state) => ({
      selectionMap: { ...state.selectionMap, ...Object.fromEntries(paths.map((path) => [path, { kind: selected ? "full" : "none" }])) },
    }));
    markReviewStale();
  },
  toggleHunk: (path, diff, hunkId) => {
    set((state) => ({
      selectionMap: { ...state.selectionMap, [path]: toggleHunkSelection(diff, state.selectionMap[path] ?? { kind: "full" }, hunkId) },
    }));
    markReviewStale();
  },
  toggleLine: (path, diff, lineIndex) => {
    set((state) => ({
      selectionMap: { ...state.selectionMap, [path]: toggleLineSelection(diff, state.selectionMap[path] ?? { kind: "full" }, lineIndex) },
    }));
    markReviewStale();
  },
  setCommitMessage: (commitMessage) => set({ commitMessage }),
  setAmend: async (repoPath, amend) => {
    const request = ++amendRequest;
    const generation = currentRepoGeneration();
    set({ amend });
    markReviewStale();
    if (amend) {
      try {
        const message = await api.getLastCommitMessage(repoPath);
        if (request === amendRequest && isCurrentRepoRequest(repoPath, generation) && get().amend) {
          set({ commitMessage: message });
        }
      } catch (error) {
        if (request === amendRequest && isCurrentRepoRequest(repoPath, generation)) fail(error);
      }
    }
  },
  buildCommitSelections: () => {
    const state = get();
    const files = [...(state.status?.changes ?? []), ...(state.status?.untracked ?? []), ...(state.status?.conflicts ?? [])];
    return files.flatMap<FileCommitSelection>((file) => {
      const selection = state.selectionMap[file.path] ?? { kind: "full" as const };
      if (selection.kind === "none") return [];
      return [{
        path: file.path,
        oldPath: file.oldPath,
        mode: selection.kind === "full" ? "full" : { partial: { selectedLineIndices: selection.selectedLineIndices } },
      }];
    });
  },
  commit: async (repoPath, andPush = false) => {
    const state = get();
    if (!state.commitMessage.trim() || state.busyAction) return false;
    const submittedMessage = state.commitMessage;
    const request: CommitRequest = {
      message: submittedMessage, amend: state.amend,
      selections: get().buildCommitSelections(),
    };
    set({ busyAction: andPush ? "commit-push" : "commit" });
    try {
      const result = await api.executeCommit(repoPath, request, andPush);
      set((current) => ({
        commitMessage: current.commitMessage === submittedMessage ? "" : current.commitMessage,
        amend: false, selectionMap: {}, busyAction: null,
        ...(result.pushError ? { errorToast: { code: "PUSH_FAILED", message: `Commit succeeded, but push failed: ${result.pushError}` } } : {}),
      }));
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const subject = submittedMessage.split("\n")[0];
      if (!result.pushError) notify({ tone: "success", title: andPush ? "Committed and pushed" : "Committed", message: `${result.commitHash.slice(0, 8)} ${subject}` });
      return true;
    } catch (error) { fail(error); return false; }
  },
  commitWithReview: async (repoPath, andPush = false) => {
    const state = get();
    if (!state.commitMessage.trim() || state.busyAction) return false;
    const ai = useAiStore.getState();
    const preferences = ai.config?.preferences;
    const hasProfiles = (ai.config?.profiles.length ?? 0) > 0;

    if (!preferences?.reviewBeforeCommit || !hasProfiles) return get().commit(repoPath, andPush);

    const selections = get().buildCommitSelections();
    if (selections.length === 0) return get().commit(repoPath, andPush);

    useAiStore.setState({ preCommitChecking: true });
    let proceedAfterReview = false;
    try {
      let review = ai.reviewResult;
      let diffHash: string | null = null;
      try {
        diffHash = await api.aiComputeDiffHash(repoPath, selections, state.amend);
      } catch {
        diffHash = null;
      }
      // A cached review is reusable only for the exact same selected diff.
      const cacheHit = Boolean(review && diffHash !== null && review.diffStats.diffHash === diffHash && !ai.reviewError);
      if (!cacheHit) {
        useWorkspaceStore.getState().setAiReviewVisible(true);
        // Pressing Commit while a review is already streaming must wait for that
        // run rather than cancel it and pay for a second one — or silently abort
        // and leave the Commit button looking dead.
        const inFlight = useAiStore.getState().awaitRunningReview();
        const ok = inFlight ? await inFlight : await useAiStore.getState().runReview(repoPath);
        const after = useAiStore.getState();
        if (!ok) {
          if (after.reviewError && after.reviewError.code !== "AI_CANCELLED") {
            // An AI outage must never trap an urgent commit.
            const skip = await confirmAction({
              title: "AI review failed",
              message: `${after.reviewError.message}

You can skip the review and commit anyway.`,
              confirmLabel: "Skip Review & Commit",
              cancelLabel: "Cancel",
            });
            if (!skip) return false;
            proceedAfterReview = true;
          } else {
            // Cancelled or no review came back: say so rather than doing nothing.
            notify({
              tone: "warning",
              title: "Commit cancelled",
              message: "The AI review did not finish. Run Commit again to skip the review.",
            });
            return false;
          }
        } else {
          review = useAiStore.getState().reviewResult;
        }
      }

      if (!proceedAfterReview) {
        const dismissed = useAiStore.getState().dismissedFindingIds;
        const errors = (review?.findings ?? []).filter((finding) => finding.severity === "error" && !dismissed[finding.id]);
        if (errors.length > 0) {
          useWorkspaceStore.getState().setAiReviewVisible(true);
          const first = errors[0]!;
          const proceed = await confirmAction({
            title: `AI found ${errors.length} high-risk issue${errors.length === 1 ? "" : "s"}`,
            message: `${first.title}${first.file ? ` (${first.file}${first.line ? `:${first.line}` : ""})` : ""}

Commit anyway and leave these unresolved?`,
            confirmLabel: "Commit Anyway",
            cancelLabel: "Review Issues",
            danger: true,
          });
          if (!proceed) return false;
        }
      }
    } finally {
      useAiStore.setState({ preCommitChecking: false });
    }
    return get().commit(repoPath, andPush);
  },
  rollbackFile: async (repoPath, path, isUntracked = false) => {
    if (get().busyAction) return;
    set({ busyAction: `rollback:${path}` });
    try {
      await api.rollbackFile(repoPath, path, isUntracked);
      refreshCoordinator.markSelfMutation(repoPath, ["status"]);
      await get().refreshStatus(repoPath);
    }
    catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  rollbackFiles: async (repoPath, items) => {
    if (get().busyAction || items.length === 0) return;
    set({ busyAction: "rollback" });
    try {
      for (const item of items) {
        await api.rollbackFile(repoPath, item.path, item.isUntracked);
      }
      refreshCoordinator.markSelfMutation(repoPath, ["status"]);
      await get().refreshStatus(repoPath);
    }
    catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  checkoutBranch: async (repoPath, name) => {
    if (get().busyAction) return;
    set({ busyAction: `checkout:${name}` });
    try { await api.checkoutBranch(repoPath, name); refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES); await get().refreshAll(repoPath); notify({ tone: "success", title: `Checked out ${name}` }); } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  createBranch: async (repoPath, name, startPoint = null) => {
    if (get().busyAction) return;
    set({ busyAction: "create-branch" });
    try { await api.createBranch(repoPath, name, startPoint, true); refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES); await get().refreshAll(repoPath); notify({ tone: "success", title: `Created branch ${name}` }); } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  deleteBranch: async (repoPath, name, force = false) => {
    if (get().busyAction) return "failed";
    set({ busyAction: `delete:${name}` });
    try {
      await api.deleteBranch(repoPath, name, force);
      refreshCoordinator.markSelfMutation(repoPath, ["branches"]);
      await get().refreshBranches(repoPath);
      notify({ tone: "success", title: `Deleted branch ${name}` });
      return "deleted";
    } catch (error) {
      if (!force && isNotFullyMergedError(asAppError(error))) return "not-merged";
      fail(error);
      return "failed";
    } finally {
      set({ busyAction: null });
    }
  },
  mergeBranch: async (repoPath, name) => {
    if (get().busyAction) return;
    set({ busyAction: `merge:${name}` });
    try {
      await api.mergeBranch(repoPath, name);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const conflicts = get().status?.conflicts.length ?? 0;
      notify(conflicts ? { tone: "warning", title: `Merge of ${name} has conflicts`, message: `${conflicts} file(s) need resolution in the Commit panel.` } : { tone: "success", title: `Merged ${name}` });
    } catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  createTag: async (repoPath, name, target, message, push = false) => {
    if (get().busyAction) return false;
    set({ busyAction: "create-tag" });
    try {
      await api.createTag(repoPath, name, target, message);
      if (push) await api.pushTag(repoPath, name);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      notify({ tone: "success", title: push ? `Created and pushed tag ${name}` : `Created tag ${name}` });
      return true;
    } catch (error) {
      fail(error);
      refreshCoordinator.markSelfMutation(repoPath, ["tags"]);
      await get().refreshTags(repoPath);
      return false;
    } finally {
      set({ busyAction: null });
    }
  },
  deleteTag: async (repoPath, name) => {
    if (get().busyAction) return;
    set({ busyAction: `delete-tag:${name}` });
    try {
      await api.deleteTag(repoPath, name);
      refreshCoordinator.markSelfMutation(repoPath, ["tags", "log"]);
      await Promise.all([get().refreshTags(repoPath), get().loadLog(repoPath, true)]);
      notify({ tone: "success", title: `Deleted tag ${name}` });
    } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  pushTag: async (repoPath, name) => {
    if (get().busyAction) return;
    set({ busyAction: `push-tag:${name}` });
    try {
      await api.pushTag(repoPath, name);
      notify({ tone: "success", title: `Pushed tag ${name}` });
    } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  sync: async (repoPath, action, options) => {
    if (get().busyAction) return false;
    set({ busyAction: action });
    try {
      if (action === "push") {
        const status = get().status;
        const setUpstream = options?.setUpstream ?? Boolean(status && !status.upstream && !status.isDetached && !status.isUnbornHead);
        await api.push(repoPath, setUpstream, options?.remote ?? null, options?.forceWithLease ?? false);
      } else if (action === "pull") {
        await api.pull(repoPath, options?.rebase ?? false);
      } else {
        await api.fetch(repoPath);
      }
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      notify({ tone: "success", title: action === "fetch" ? "Fetched" : action === "pull" ? (options?.rebase ? "Pulled with rebase" : "Pulled") : "Pushed" });
      return true;
    } catch (error) { fail(error); return false; }
    finally { set({ busyAction: null }); }
  },
  abortOperation: async (repoPath) => {
    if (get().busyAction) return;
    set({ busyAction: "abort" });
    try { await api.abortOperation(repoPath); refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES); await get().refreshAll(repoPath); } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  rebaseBranch: async (repoPath, onto) => {
    if (get().busyAction) return;
    set({ busyAction: `rebase:${onto}` });
    try {
      await api.rebaseBranch(repoPath, onto);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const nextStatus = get().status;
      const conflicts = nextStatus?.conflicts.length ?? 0;
      notify(conflicts > 0 || nextStatus?.state === "rebasing"
        ? { tone: "warning", title: `Rebase onto ${onto} paused with conflicts`, message: `${conflicts} file(s) need resolution before Continue Rebase.` }
        : { tone: "success", title: `Rebased onto ${onto}` });
    } catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  continueRebase: async (repoPath) => {
    if (get().busyAction) return;
    set({ busyAction: "rebase-continue" });
    try {
      await api.continueRebase(repoPath);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const nextStatus = get().status;
      const conflicts = nextStatus?.conflicts.length ?? 0;
      notify(conflicts > 0 || nextStatus?.state === "rebasing"
        ? { tone: "warning", title: "Rebase still has conflicts", message: `${conflicts} file(s) need resolution before continuing.` }
        : { tone: "success", title: "Rebase completed" });
    } catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  cherryPick: async (repoPath, hash) => {
    if (get().busyAction) return;
    const short = hash.slice(0, 8);
    set({ busyAction: `cherry-pick:${short}` });
    try {
      await api.cherryPick(repoPath, hash);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const conflicts = get().status?.conflicts.length ?? 0;
      notify(conflicts
        ? { tone: "warning", title: `Cherry-pick of ${short} has conflicts`, message: `${conflicts} file(s) need resolution in the Commit panel.` }
        : { tone: "success", title: `Cherry-picked ${short}` });
    } catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  revertCommit: async (repoPath, hash, mainline = null) => {
    if (get().busyAction) return;
    const short = hash.slice(0, 8);
    set({ busyAction: `revert:${short}` });
    try {
      await api.revertCommit(repoPath, hash, mainline);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const conflicts = get().status?.conflicts.length ?? 0;
      notify(conflicts
        ? { tone: "warning", title: `Revert of ${short} has conflicts`, message: `${conflicts} file(s) need resolution in the Commit panel.` }
        : { tone: "success", title: `Reverted ${short}` });
    } catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  resetToCommit: async (repoPath, hash, mode) => {
    if (get().busyAction) return;
    const short = hash.slice(0, 8);
    set({ busyAction: `reset:${short}` });
    try {
      await api.resetToCommit(repoPath, hash, mode);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      notify({ tone: "success", title: `Reset (${mode}) to ${short}` });
    } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  initRepo: async (repoPath) => {
    if (get().busyAction) return;
    set({ busyAction: "init" });
    try { await api.initRepo(repoPath); refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES); await get().refreshAll(repoPath); } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  loadLog: async (repoPath, reset = false) => {
    const state = get();
    const branch = state.logBranch;
    const search = state.logSearch;
    const logPath = state.logPath;
    const queryKey = buildLogQueryKey(repoPath, branch, search, logPath);
    const queryChanged = queryKey !== state.logQueryKey;
    if (state.logLoading && !reset && !queryChanged) return;

    const request = ++logRequest;
    const generation = currentRepoGeneration();
    const shouldClear = reset && queryChanged;
    const skip = reset || queryChanged ? 0 : state.logItems.length;
    set({
      logLoading: true,
      logQueryKey: queryKey,
      logStale: false,
      ...(shouldClear ? { logItems: [], logHasMore: true, selectedCommit: null, selectedHash: null } : {}),
    });
    try {
      const items = await api.getLogPage(repoPath, branch, search || null, skip, 100, logPath);
      if (request !== logRequest || !isCurrentRepoRequest(repoPath, generation)) return;
      set((current) => {
        if (current.logQueryKey !== queryKey) return current;
        if (reset || queryChanged) {
          if (sameLogItemsPrefix(current.logItems, items) && (items.length === 100 || current.logItems.length === items.length)) {
            return {
              logLoading: false,
              logHasMore: items.length === 100 ? (current.logItems.length > 100 ? current.logHasMore : true) : false,
            };
          }
          const keepSelection = Boolean(current.selectedHash && items.some((item) => item.hash === current.selectedHash));
          return {
            logItems: items,
            logHasMore: items.length === 100,
            logLoading: false,
            ...(keepSelection ? {} : { selectedCommit: null, selectedHash: null }),
          };
        }
        return {
          logItems: [...current.logItems, ...items],
          logHasMore: items.length === 100,
          logLoading: false,
        };
      });
    } catch (error) {
      if (request !== logRequest || !isCurrentRepoRequest(repoPath, generation)) return;
      const status = get().status;
      set((current) => ({
        logItems: shouldClear ? [] : current.logItems,
        logHasMore: false,
        logLoading: false,
        ...(status?.isGitRepo && !status.isUnbornHead ? { errorToast: asAppError(error) } : {}),
      }));
    }
  },
  markLogStale: () => set({ logStale: true }),
  selectCommit: async (repoPath, hash) => {
    set({ selectedHash: hash });
    const request = ++commitDetailRequest;
    const generation = currentRepoGeneration();
    try {
      const selectedCommit = await api.getCommitDetail(repoPath, hash);
      if (request === commitDetailRequest && isCurrentRepoRequest(repoPath, generation)) set({ selectedCommit });
    } catch (error) {
      if (request === commitDetailRequest && isCurrentRepoRequest(repoPath, generation)) fail(error);
    }
  },
  setLogFilter: (logBranch, logSearch) => set({ logBranch, logSearch }),
  setLogPath: (logPath) => set({ logPath }),
  showPathHistory: async (repoPath, path) => {
    set({ logPath: path });
    await get().loadLog(repoPath, true);
  },
  clearPathHistory: async (repoPath) => {
    set({ logPath: null });
    await get().loadLog(repoPath, true);
  },
  refreshStashes: (repoPath) => refreshCoordinator.runCoalesced(repoPath, "stashes", async () => {
    const generation = currentRepoGeneration();
    const request = ++stashesRequest;
    try {
      const stashes = await api.listStashes(repoPath);
      if (!isCurrentRepoRequest(repoPath, generation) || request !== stashesRequest) return;
      set((state) => ({
        stashes,
        selectedStash: reconcileSelectedStash(state.selectedStash, stashes),
      }));
    } catch {
      if (isCurrentRepoRequest(repoPath, generation) && request === stashesRequest) set({ stashes: [], selectedStash: null });
    }
  }),
  selectStash: async (repoPath, reference) => {
    if (!reference) { set({ selectedStash: null }); return; }
    const generation = currentRepoGeneration();
    const request = ++stashDetailRequest;
    try {
      const selectedStash = await api.getStashDetail(repoPath, reference);
      if (request === stashDetailRequest && isCurrentRepoRequest(repoPath, generation)) set({ selectedStash });
    } catch (error) {
      if (request === stashDetailRequest && isCurrentRepoRequest(repoPath, generation)) {
        set({ selectedStash: null });
        useGitStore.setState({ errorToast: asAppError(error) });
      }
    }
  },
  createStash: async (repoPath, message, includeUntracked) => {
    if (get().busyAction) return;
    set({ busyAction: "stash" });
    try {
      await api.createStash(repoPath, message?.trim() ? message.trim() : null, includeUntracked);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      notify({ tone: "success", title: "Stashed changes", message: includeUntracked ? "Untracked files were included." : undefined });
    } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  applyStash: async (repoPath, reference, pop = false) => {
    if (get().busyAction) return;
    set({ busyAction: `${pop ? "stash-pop" : "stash-apply"}:${reference}` });
    try {
      await api.applyStash(repoPath, reference, pop);
      refreshCoordinator.markSelfMutation(repoPath, ALL_REFRESH_SCOPES);
      await get().refreshAll(repoPath);
      const conflicts = get().status?.conflicts.length ?? 0;
      notify(conflicts
        ? { tone: "warning", title: `${pop ? "Pop" : "Apply"} of ${reference} has conflicts`, message: `${conflicts} file(s) need resolution in the Commit panel.` }
        : { tone: "success", title: `${pop ? "Popped" : "Applied"} ${reference}` });
    } catch (error) { fail(error); refreshCoordinator.markSelfMutation(repoPath, ["status"]); await get().refreshStatus(repoPath); }
    finally { set({ busyAction: null }); }
  },
  dropStash: async (repoPath, reference) => {
    if (get().busyAction) return;
    set({ busyAction: `stash-drop:${reference}` });
    try {
      await api.dropStash(repoPath, reference);
      if (get().selectedStash?.reference === reference) set({ selectedStash: null });
      refreshCoordinator.markSelfMutation(repoPath, ["stashes"]);
      await get().refreshStashes(repoPath);
      notify({ tone: "success", title: `Dropped ${reference}` });
    } catch (error) { fail(error); }
    finally { set({ busyAction: null }); }
  },
  clearError: () => set({ errorToast: null }),
}));
