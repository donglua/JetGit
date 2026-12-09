import { create } from "zustand";
import { api } from "../api/tauri";
import { asAppError } from "../types/ipc";
import {
  MAX_RECENT_FILES,
  recordRecentFile,
  removeRecentFile as removeRecentEntry,
  toRecentFileEntry,
  type RecentFileEntry,
} from "../utils/recentFiles";
import type { PersistedTab } from "../utils/repoSessionStore";
import { normalizePathKey, serializeSessionTabs } from "../utils/repoSessionStore";
import { refreshCoordinator } from "../utils/refreshCoordinator";
import { moveItem } from "../utils/tabOps";
import { confirmAction } from "./dialogStore";
import { useGitStore } from "./gitStore";
import { useWorkspaceStore } from "./workspaceStore";

export type WorkbenchTabType = "source" | "working-diff" | "commit-diff" | "stash-diff" | "merge" | "compare" | "range-diff";
export interface WorkbenchTab {
  id: string;
  repoPath: string;
  type: WorkbenchTabType;
  path: string;
  title: string;
  oldPath?: string | null;
  commitHash?: string;
  stashRef?: string;
  baseRef?: string;
  targetRef?: string;
  mtimeMs?: number;
  revealLine?: { line: number; token: number; col?: number; endCol?: number };
}
export interface EditorState {
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  previewTabId: string | null;
  recentFiles: RecentFileEntry[];
  dirtyTabs: Record<string, true>;
  dirtyContent: Record<string, string>;
  externalConflictMtime: Record<string, number>;
  openTab: (tab: Omit<WorkbenchTab, "id" | "title" | "repoPath"> & { id?: string; title?: string; repoPath?: string }, preview?: boolean) => void;
  openSource: (path: string, preview?: boolean) => void;
  openSourceAtLine: (path: string, line: number, preview?: boolean) => void;
  /** Opens a source tab and selects the symbol at `col`..`endCol` on `line`, for go-to-definition. */
  openSourceAtLocation: (path: string, line: number, col: number, endCol: number, preview?: boolean) => void;
  openWorkingDiff: (path: string, oldPath?: string | null, preview?: boolean) => void;
  /** Opens the working diff and scrolls it to `line`, for AI review findings. */
  openWorkingDiffAtLine: (path: string, oldPath: string | null | undefined, line: number, preview?: boolean) => void;
  openCommitDiff: (hash: string, path: string, oldPath?: string | null) => void;
  openStashDiff: (stashRef: string, path: string, oldPath?: string | null) => void;
  openCompare: (baseRef: string, targetRef: string) => void;
  openRangeDiff: (baseRef: string, targetRef: string, path: string, oldPath?: string | null, preview?: boolean) => void;
  openMerge: (path: string) => void;
  openRecentFile: (entry: RecentFileEntry) => void;
  removeRecentFile: (id: string) => void;
  closeTab: (id: string) => Promise<void>;
  closeTabs: (ids: string[]) => Promise<void>;
  moveTab: (fromId: string, toId: string) => void;
  setActiveTab: (id: string) => void;
  promoteTab: (id: string) => void;
  markTabDirty: (id: string, dirty: boolean) => void;
  setDirtyContent: (id: string, content?: string) => void;
  setExternalConflict: (id: string, mtime?: number) => void;
  batchBumpTabMtime: (tabIds: string[], mtimeMs?: number) => void;
  saveActiveTab: () => Promise<boolean>;
  exportSessionTabs: () => PersistedTab[];
  exportSessionRecentTabs: () => PersistedTab[];
  restoreSession: (
    repoPath: string,
    tabs: PersistedTab[],
    activeTabId: string | null,
    previewTabId: string | null,
    persistedRecentTabs?: PersistedTab[],
  ) => void;
  clearAllTabs: () => void;
}

const fileName = (path: string) => path.split("/").pop() ?? path;
const tabId = (tab: { type: WorkbenchTabType; repoPath: string; path: string; commitHash?: string; stashRef?: string; baseRef?: string; targetRef?: string }) => {
  if (tab.type === "compare") return `compare:${tab.repoPath}:${tab.baseRef ?? ""}..${tab.targetRef ?? ""}`;
  if (tab.type === "range-diff") return `range-diff:${tab.repoPath}:${tab.baseRef ?? ""}..${tab.targetRef ?? ""}:${tab.path}`;
  return `${tab.type}:${tab.repoPath}:${tab.commitHash ?? tab.stashRef ?? ""}:${tab.path}`;
};
const saveQueues = new Map<string, Promise<unknown>>();
const liveBuffers = new Map<string, () => string>();

/**
 * Registers a getter that returns the live editor text for `tabId` on demand,
 * avoiding `doc.toString()` serialization on every keystroke.
 */
export function registerLiveBuffer(tabId: string, getter: () => string): () => void {
  liveBuffers.set(tabId, getter);
  return () => {
    if (liveBuffers.get(tabId) === getter) liveBuffers.delete(tabId);
  };
}

/**
 * Returns whether `tabId` has unsaved changes in either the live flag map or
 * the flushed `dirtyContent` fallback.
 */
export function isTabDirty(
  state: Pick<EditorState, "dirtyTabs" | "dirtyContent">,
  tabId: string,
): boolean {
  return Boolean(state.dirtyTabs[tabId]) || state.dirtyContent[tabId] !== undefined;
}

/**
 * Reads the latest dirty content for `tabId`, preferring the live buffer
 * getter when registered and falling back to `dirtyContent`.
 */
export function readDirtyBuffer(tabId: string): string | undefined {
  const state = useEditorStore.getState();
  if (!isTabDirty(state, tabId)) return undefined;
  const live = liveBuffers.get(tabId);
  return live ? live() : state.dirtyContent[tabId];
}

/**
 * Materializes a live dirty buffer into `dirtyContent` before an editor view
 * unmounts or switches tabs.
 */
export function flushLiveBuffer(tabId: string): void {
  const state = useEditorStore.getState();
  if (!state.dirtyTabs[tabId]) return;
  const live = liveBuffers.get(tabId);
  if (!live) return;
  const content = live();
  useEditorStore.setState((prev) => ({
    dirtyContent: { ...prev.dirtyContent, [tabId]: content },
  }));
}

function omitKeys<V>(record: Record<string, V>, removed: Set<string>): Record<string, V> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !removed.has(key)));
}

export function resetSaveQueuesForTests() {
  saveQueues.clear();
}

/**
 * Rebuilds the persisted tab list for the current repository. `merge` tabs are
 * live conflict state and are dropped by `serializeSessionTabs`.
 */
export function persistedTabsOf(tabs: WorkbenchTab[], repoPath: string): PersistedTab[] {
  // Compare through the session store's normalized key so a trailing separator
  // on either side cannot silently drop the whole session.
  const key = normalizePathKey(repoPath);
  return serializeSessionTabs(tabs.filter((tab) => normalizePathKey(tab.repoPath) === key));
}

export const useEditorStore = create<EditorState>((set, get) => ({
  tabs: [], activeTabId: null, previewTabId: null, recentFiles: [], dirtyTabs: {}, dirtyContent: {}, externalConflictMtime: {},
  openTab: (input, preview = false) => {
    const repoPath = input.repoPath ?? useWorkspaceStore.getState().activeRepo ?? "";
    const id = input.id ?? tabId({ ...input, repoPath });
    const tab: WorkbenchTab = { ...input, repoPath, id, title: input.title ?? fileName(input.path) };
    set((state) => {
      const existing = state.tabs.find((item) => item.id === id);
      // Re-opening an already open tab only re-activates it, but still counts as
      // a visit for the recent-files MRU order.
      if (existing) {
        return {
          activeTabId: id,
          recentFiles: recordRecentFile(state.recentFiles, existing),
        };
      }
      const recentFiles = recordRecentFile(state.recentFiles, tab);
      if (preview && state.previewTabId) {
        const previewId = state.previewTabId;
        // A dirty preview becomes a regular tab instead of losing its buffer.
        if (isTabDirty(state, previewId)) {
          return { tabs: [...state.tabs, tab], activeTabId: id, previewTabId: id, recentFiles };
        }
        liveBuffers.delete(previewId);
        const removedPreview = new Set([previewId]);
        return {
          tabs: state.tabs.map((item) => item.id === previewId ? tab : item), activeTabId: id, previewTabId: id,
          recentFiles,
          dirtyTabs: omitKeys(state.dirtyTabs, removedPreview),
          dirtyContent: omitKeys(state.dirtyContent, removedPreview),
        };
      }
      return { tabs: [...state.tabs, tab], activeTabId: id, previewTabId: preview ? id : state.previewTabId, recentFiles };
    });
    useWorkspaceStore.getState().scheduleSaveSession();
  },
  openSource: (path, preview = false) => get().openTab({ type: "source", path }, preview),
  openSourceAtLine: (path, line, preview = false) => {
    get().openTab({ type: "source", path }, preview);
    const repoPath = useWorkspaceStore.getState().activeRepo ?? "";
    const id = tabId({ type: "source", repoPath, path });
    set((state) => ({
      previewTabId: !preview && state.previewTabId === id ? null : state.previewTabId,
      tabs: state.tabs.map((item) => item.id === id ? { ...item, revealLine: { line, token: Date.now() + Math.random() } } : item),
    }));
  },
  openSourceAtLocation: (path, line, col, endCol, preview = false) => {
    get().openTab({ type: "source", path }, preview);
    const repoPath = useWorkspaceStore.getState().activeRepo ?? "";
    const id = tabId({ type: "source", repoPath, path });
    set((state) => ({
      previewTabId: !preview && state.previewTabId === id ? null : state.previewTabId,
      // The column lets a go-to-definition jump select the symbol itself rather
      // than only scrolling its line into view.
      tabs: state.tabs.map((item) => item.id === id
        ? { ...item, revealLine: { line, col, endCol, token: Date.now() + Math.random() } }
        : item),
    }));
  },
  openWorkingDiff: (path, oldPath = null, preview = true) => get().openTab({ type: "working-diff", path, oldPath }, preview),
  openWorkingDiffAtLine: (path, oldPath, line, preview = false) => {
    get().openWorkingDiff(path, oldPath ?? null, preview);
    const repoPath = useWorkspaceStore.getState().activeRepo ?? "";
    const id = tabId({ type: "working-diff", repoPath, path });
    set((state) => ({
      previewTabId: !preview && state.previewTabId === id ? null : state.previewTabId,
      tabs: state.tabs.map((item) => item.id === id ? { ...item, revealLine: { line, token: Date.now() + Math.random() } } : item),
    }));
  },
  openCommitDiff: (commitHash, path, oldPath = null) => get().openTab({ type: "commit-diff", commitHash, path, oldPath }),
  openStashDiff: (stashRef, path, oldPath = null) => get().openTab({ type: "stash-diff", stashRef, path, oldPath }),
  openCompare: (baseRef, targetRef) =>
    get().openTab({ type: "compare", path: `${baseRef}..${targetRef}`, title: `${baseRef} ↔ ${targetRef}`, baseRef, targetRef }),
  openRangeDiff: (baseRef, targetRef, path, oldPath = null, preview = true) =>
    get().openTab({ type: "range-diff", baseRef, targetRef, path, oldPath }, preview),
  openMerge: (path) => get().openTab({ type: "merge", path }),
  closeTab: (id) => get().closeTabs([id]),
  closeTabs: async (ids) => {
    const state = get();
    const targets = state.tabs.filter((tab) => ids.includes(tab.id));
    if (!targets.length) return;
    const dirty = targets.filter((tab) => isTabDirty(state, tab.id));
    if (dirty.length) {
      const ok = await confirmAction({
        title: "Discard unsaved changes?",
        message: dirty.length === 1 ? `${dirty[0].path} has unsaved changes.` : `${dirty.length} files have unsaved changes.`,
        confirmLabel: "Discard", danger: true,
      });
      if (!ok) return;
    }
    const removed = new Set(targets.map((tab) => tab.id));
    for (const id of removed) liveBuffers.delete(id);
    set((current) => {
      const activeIndex = current.tabs.findIndex((tab) => tab.id === current.activeTabId);
      const tabs = current.tabs.filter((tab) => !removed.has(tab.id));
      let activeTabId = current.activeTabId;
      let nextActiveTab: WorkbenchTab | undefined;
      if (activeTabId && removed.has(activeTabId)) {
        const after = current.tabs.slice(activeIndex + 1).find((tab) => !removed.has(tab.id));
        const before = current.tabs.slice(0, activeIndex).reverse().find((tab) => !removed.has(tab.id));
        nextActiveTab = after ?? before;
        activeTabId = nextActiveTab?.id ?? null;
      }
      return {
        tabs, activeTabId,
        // Closed tabs stay in the MRU list so Recent Files can reopen them; the
        // neighbor that becomes active is promoted to the front.
        recentFiles: nextActiveTab ? recordRecentFile(current.recentFiles, nextActiveTab) : current.recentFiles,
        previewTabId: current.previewTabId && removed.has(current.previewTabId) ? null : current.previewTabId,
        dirtyTabs: omitKeys(current.dirtyTabs, removed),
        dirtyContent: omitKeys(current.dirtyContent, removed),
        externalConflictMtime: omitKeys(current.externalConflictMtime, removed),
      };
    });
    useWorkspaceStore.getState().scheduleSaveSession();
  },
  moveTab: (fromId, toId) => {
    set((state) => {
      const tabs = moveItem(state.tabs, state.tabs.findIndex((tab) => tab.id === fromId), state.tabs.findIndex((tab) => tab.id === toId));
      return tabs === state.tabs ? {} : { tabs };
    });
    useWorkspaceStore.getState().scheduleSaveSession();
  },
  setActiveTab: (activeTabId) => {
    set((state) => {
      const target = state.tabs.find((tab) => tab.id === activeTabId);
      return {
        activeTabId,
        recentFiles: target ? recordRecentFile(state.recentFiles, target) : state.recentFiles,
      };
    });
    useWorkspaceStore.getState().scheduleSaveSession();
  },
  openRecentFile: (entry) => {
    // A still-open tab is focused instead of reopened, so its buffer and scroll
    // position survive; a closed one is reopened as a regular (non-preview) tab.
    const existing = get().tabs.find((tab) => tab.id === entry.id);
    if (existing) {
      get().setActiveTab(existing.id);
      return;
    }
    get().openTab(entry, false);
  },
  removeRecentFile: (id) => {
    set((state) => ({ recentFiles: removeRecentEntry(state.recentFiles, id) }));
    useWorkspaceStore.getState().scheduleSaveSession();
  },
  promoteTab: (id) => {
    set((state) => ({ previewTabId: state.previewTabId === id ? null : state.previewTabId }));
    useWorkspaceStore.getState().scheduleSaveSession();
  },
  markTabDirty: (id, dirty) => set((state) => {
    const currentlyDirty = Boolean(state.dirtyTabs[id]);
    if (dirty) {
      return currentlyDirty ? state : { dirtyTabs: { ...state.dirtyTabs, [id]: true } };
    }
    if (!currentlyDirty && state.dirtyContent[id] === undefined) return state;
    const nextFlags = { ...state.dirtyTabs };
    delete nextFlags[id];
    const nextContent = { ...state.dirtyContent };
    delete nextContent[id];
    return { dirtyTabs: nextFlags, dirtyContent: nextContent };
  }),
  setDirtyContent: (id, content) => set((state) => {
    if (content === undefined) {
      if (state.dirtyContent[id] === undefined && !state.dirtyTabs[id]) return state;
      const nextContent = { ...state.dirtyContent };
      delete nextContent[id];
      const nextFlags = { ...state.dirtyTabs };
      delete nextFlags[id];
      return { dirtyContent: nextContent, dirtyTabs: nextFlags };
    }
    return { dirtyContent: { ...state.dirtyContent, [id]: content } };
  }),
  setExternalConflict: (id, mtime) => set((state) => ({
    externalConflictMtime: mtime === undefined
      ? Object.fromEntries(Object.entries(state.externalConflictMtime).filter(([key]) => key !== id))
      : { ...state.externalConflictMtime, [id]: mtime },
  })),
  batchBumpTabMtime: (tabIds, mtimeMs) => {
    if (tabIds.length === 0) return;
    const targetIds = new Set(tabIds);
    const now = Date.now();
    set((state) => {
      let changed = false;
      const tabs = state.tabs.map((item) => {
        if (!targetIds.has(item.id) || isTabDirty(state, item.id)) return item;
        changed = true;
        return { ...item, mtimeMs: mtimeMs ?? Math.max(now, (item.mtimeMs ?? 0) + 1) };
      });
      return changed ? { tabs } : state;
    });
  },
  saveActiveTab: async () => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    if (!tab || !isTabDirty(state, tab.id) || tab.type === "commit-diff" || tab.type === "stash-diff" || tab.type === "merge" || tab.type === "compare" || tab.type === "range-diff") return true;

    const previous = saveQueues.get(tab.id);
    const runSave = async (): Promise<boolean> => {
      const content = readDirtyBuffer(tab.id);
      if (content === undefined) return true;
      try {
        const mtimeMs = await api.writeTextFile(tab.repoPath, tab.path, content);
        const unchanged = readDirtyBuffer(tab.id) === content;
        set((current) => {
          const nextTabs = current.tabs.map((item) => item.id === tab.id ? { ...item, mtimeMs } : item);
          const nextConflict = Object.fromEntries(Object.entries(current.externalConflictMtime).filter(([key]) => key !== tab.id));
          if (!unchanged) {
            return { tabs: nextTabs, externalConflictMtime: nextConflict };
          }
          const nextFlags = { ...current.dirtyTabs };
          delete nextFlags[tab.id];
          const nextContent = { ...current.dirtyContent };
          delete nextContent[tab.id];
          return {
            tabs: nextTabs,
            dirtyTabs: nextFlags,
            dirtyContent: nextContent,
            externalConflictMtime: nextConflict,
          };
        });
        refreshCoordinator.markSelfMutation(tab.repoPath, ["status"], [tab.path]);
        void useGitStore.getState().refreshStatus(tab.repoPath);
        return true;
      } catch (error) {
        useGitStore.setState({ errorToast: asAppError(error) });
        return false;
      }
    };
    const operation = previous ? previous.then(runSave, runSave) : runSave();
    saveQueues.set(tab.id, operation);
    try { return await operation; } finally {
      if (saveQueues.get(tab.id) === operation) saveQueues.delete(tab.id);
    }
  },
  exportSessionTabs: () => {
    const repoPath = useWorkspaceStore.getState().activeRepo;
    if (!repoPath) return [];
    return persistedTabsOf(get().tabs, repoPath);
  },
  exportSessionRecentTabs: () => {
    const repoPath = useWorkspaceStore.getState().activeRepo;
    if (!repoPath) return [];
    const key = normalizePathKey(repoPath);
    return serializeSessionTabs(get().recentFiles.filter((entry) => normalizePathKey(entry.repoPath) === key));
  },
  restoreSession: (repoPath, persistedTabs, activeTabId, previewTabId, persistedRecentTabs) => {
    const tabs: WorkbenchTab[] = [];
    const seen = new Set<string>();
    for (const entry of persistedTabs) {
      // `merge` tabs hold live conflict state and are never restorable, even if a
      // caller hands one over; duplicate entries would otherwise collide on id.
      if (entry.type === "merge") continue;
      const id = tabId({ ...entry, repoPath });
      if (seen.has(id)) continue;
      seen.add(id);
      tabs.push({ ...entry, id, repoPath });
    }
    // A restored active tab that no longer exists (e.g. its file was deleted)
    // falls back to the first surviving tab instead of showing an empty pane.
    const restoredActive = activeTabId && seen.has(activeTabId)
      ? activeTabId
      : tabs[0]?.id ?? null;

    let recentFiles: RecentFileEntry[] = [];
    if (persistedRecentTabs !== undefined) {
      // Persisted MRU order already carries closed tabs, so keep it verbatim
      // instead of rebuilding it from the tabs that happen to be open.
      const seenRecent = new Set<string>();
      for (const entry of persistedRecentTabs) {
        if (entry.type === "merge") continue;
        const id = tabId({ ...entry, repoPath });
        if (seenRecent.has(id)) continue;
        seenRecent.add(id);
        const recent = toRecentFileEntry({ ...entry, id, repoPath });
        if (recent) recentFiles.push(recent);
        if (recentFiles.length >= MAX_RECENT_FILES) break;
      }
    } else {
      // Legacy snapshots carry no MRU list; seed it from the restored tabs so
      // Recent Files is not empty right after an upgrade.
      recentFiles = tabs
        .map((tab) => toRecentFileEntry(tab))
        .filter((entry): entry is RecentFileEntry => entry !== null)
        .slice(0, MAX_RECENT_FILES);
    }
    const activeTab = restoredActive ? tabs.find((tab) => tab.id === restoredActive) : undefined;
    if (activeTab) {
      recentFiles = recordRecentFile(recentFiles, activeTab, MAX_RECENT_FILES);
    }

    liveBuffers.clear();
    set({
      tabs,
      activeTabId: restoredActive,
      previewTabId: previewTabId && seen.has(previewTabId) ? previewTabId : null,
      recentFiles,
      dirtyTabs: {},
      dirtyContent: {},
      externalConflictMtime: {},
    });
  },
  clearAllTabs: () => {
    liveBuffers.clear();
    set({ tabs: [], activeTabId: null, previewTabId: null, recentFiles: [], dirtyTabs: {}, dirtyContent: {}, externalConflictMtime: {} });
  },
}));
