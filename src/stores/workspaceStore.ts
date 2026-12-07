import { create } from "zustand";
import { api } from "../api/tauri";
import { asAppError, type DirEntry } from "../types/ipc";
import { ancestorDirs } from "../utils/paths";
import { isBoolean, isRecord, readJson, writeJson } from "../utils/persist";
import { refreshCoordinator } from "../utils/refreshCoordinator";
import {
  loadRepoSession, normalizePathKey, saveRepoSession, serializeSessionTabs,
  type PersistedTab, type RepoSessionSnapshot,
} from "../utils/repoSessionStore";
import { useAiStore } from "./aiStore";
import { confirmAction } from "./dialogStore";
import { isTabDirty, useEditorStore, type WorkbenchTab } from "./editorStore";
import { useGitStore } from "./gitStore";
import { activateRepo, currentRepoGeneration, isCurrentRepoRequest } from "./repoSession";

export type SidebarMode = "project" | "commit" | "stash";
export interface RevealTarget {
  path: string;
  token: number;
}
let nextRevealToken = 0;

interface WorkspaceState {
  activeRepo: string | null;
  recentRepos: string[];
  directoryChildren: Record<string, DirEntry[]>;
  expandedDirs: string[];
  showIgnored: boolean;
  sidebarMode: SidebarMode;
  sidebarVisible: boolean;
  logVisible: boolean;
  /** Whether the right-hand AI Review panel is docked open. */
  aiReviewVisible: boolean;
  quickOpenVisible: boolean;
  recentFilesVisible: boolean;
  findInFilesVisible: boolean;
  tagDialogOpen: boolean;
  tagDialogTarget: string | null;
  pushDialogOpen: boolean;
  revealTarget: RevealTarget | null;
  openRepo: (path: string, options?: { force?: boolean }) => Promise<boolean>;
  bootstrapWindow: () => Promise<void>;
  openRepoInNewWindow: (path?: string | null) => Promise<void>;
  saveCurrentSession: () => void;
  scheduleSaveSession: () => void;
  loadDirectory: (relDir?: string) => Promise<void>;
  loadDirectories: (relPaths: string[]) => Promise<void>;
  toggleDirectory: (relDir: string) => Promise<void>;
  setShowIgnored: (show: boolean) => void;
  setSidebarMode: (mode: SidebarMode) => void;
  toggleSidebar: (mode: SidebarMode) => void;
  toggleLog: () => void;
  toggleAiReview: () => void;
  setAiReviewVisible: (visible: boolean) => void;
  setQuickOpenVisible: (visible: boolean) => void;
  setRecentFilesVisible: (visible: boolean) => void;
  setFindInFilesVisible: (visible: boolean) => void;
  openTagDialog: (target?: string | null) => void;
  closeTagDialog: () => void;
  setPushDialogOpen: (open: boolean) => void;
  revealInProject: (relPath: string) => Promise<void>;
  clearRecentRepos: () => void;
}

const LAYOUT_KEY = "jetgit.layout";
// `merge` tabs hold live conflict state and are never restored from a session.
const SESSION_TAB_TYPES = new Set<WorkbenchTab["type"]>([
  "source", "working-diff", "commit-diff", "stash-diff", "compare", "range-diff",
]);
export function loadLayout(): {
  sidebarMode: SidebarMode; sidebarVisible: boolean; logVisible: boolean; aiReviewVisible: boolean;
} {
  const raw = readJson<Record<string, unknown>>(LAYOUT_KEY, {}, isRecord);
  return {
    sidebarMode: raw.sidebarMode === "commit" || raw.sidebarMode === "stash" ? raw.sidebarMode : "project",
    sidebarVisible: isBoolean(raw.sidebarVisible) ? raw.sidebarVisible : true,
    logVisible: isBoolean(raw.logVisible) ? raw.logVisible : false,
    aiReviewVisible: isBoolean(raw.aiReviewVisible) ? raw.aiReviewVisible : false,
  };
}
const saveLayout = (state: {
  sidebarMode: SidebarMode; sidebarVisible: boolean; logVisible: boolean; aiReviewVisible: boolean;
}) => writeJson(LAYOUT_KEY, {
  sidebarMode: state.sidebarMode,
  sidebarVisible: state.sidebarVisible,
  logVisible: state.logVisible,
  aiReviewVisible: state.aiReviewVisible,
});

const readRecent = () => {
  try { return JSON.parse(localStorage.getItem("jetgit.recentRepos") ?? "[]") as string[]; }
  catch { return []; }
};
const initialRecent = typeof localStorage === "undefined" ? [] : readRecent();
const directoryRequests = new Map<string, number>();
let sessionSaveTimer: ReturnType<typeof setTimeout> | null = null;

const sessionTabTypeIs = (type: string): type is WorkbenchTab["type"] =>
  SESSION_TAB_TYPES.has(type as WorkbenchTab["type"]);

/**
 * Projects a live tab onto its persisted shape. `serializeSessionTabs` owns the
 * filtering rules (no `merge` tabs, no `mtimeMs` / `revealLine`).
 */
function serializeTabForSession(tab: WorkbenchTab): PersistedTab[] {
  return serializeSessionTabs([tab]);
}

/**
 * Restores a repository's saved tabs, dropping source files that disappeared
 * from disk while the app was closed so the workbench never opens a dead tab.
 * The same existence map is reused for the recent-files history, whose entries
 * may repeat paths and may not be open, so the pruning costs no extra IPC reads.
 */
async function restoreSessionTabs(
  repoPath: string,
  session: RepoSessionSnapshot,
  generation: number,
): Promise<void> {
  const restored = session.tabs.filter((tab) => sessionTabTypeIs(tab.type));
  const restoredRecent = session.recentTabs?.filter((tab) => sessionTabTypeIs(tab.type));
  const uniquePaths = Array.from(new Set([
    ...restored.filter((tab) => tab.type === "source").map((tab) => tab.path),
    ...(restoredRecent ?? []).filter((tab) => tab.type === "source").map((tab) => tab.path),
  ]));
  let aliveSet = new Set<string>();
  if (uniquePaths.length > 0) {
    try {
      const exists = await api.statRepoPaths(repoPath, uniquePaths);
      aliveSet = new Set(uniquePaths.filter((_, index) => Boolean(exists[index])));
    } catch {
      aliveSet = new Set<string>();
    }
  }
  if (!isCurrentRepoRequest(repoPath, generation)) return;
  // Do not overwrite tabs the user already opened while restoration was running.
  if (useEditorStore.getState().tabs.length > 0) return;
  const isAlive = (tab: PersistedTab) => tab.type !== "source" || aliveSet.has(tab.path);
  const alive = restored.filter(isAlive);
  const aliveRecent = restoredRecent?.filter(isAlive);
  useEditorStore.getState().restoreSession(repoPath, alive, session.activeTabId, session.previewTabId, aliveRecent);
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  activeRepo: null,
  recentRepos: initialRecent,
  directoryChildren: {},
  expandedDirs: [],
  showIgnored: false,
  quickOpenVisible: false,
  recentFilesVisible: false,
  findInFilesVisible: false,
  tagDialogOpen: false,
  tagDialogTarget: null,
  pushDialogOpen: false,
  revealTarget: null,
  ...loadLayout(),
  openRepo: async (path, options = {}) => {
    const previous = get().activeRepo;
    // Re-opening the repository this window already shows is a no-op refresh.
    if (previous === path) return true;

    if (previous && !options.force) {
      const editorState = useEditorStore.getState();
      const dirty = editorState.tabs.filter((tab) => tab.repoPath === previous && isTabDirty(editorState, tab.id));
      if (dirty.length) {
        const ok = await confirmAction({
          title: "Discard unsaved changes?",
          message: dirty.length === 1
            ? `${dirty[0].path} has unsaved changes and will be discarded if you switch repositories.`
            : `${dirty.length} files have unsaved changes and will be discarded if you switch repositories.`,
          confirmLabel: "Discard & Switch",
          danger: true,
        });
        if (!ok) return false;
      }
      // Keep the outgoing repository's session before its tabs are cleared.
      get().saveCurrentSession();
    }

    // The backend focuses the other window and reports a redirect instead of
    // letting two windows show the same repository.
    try {
      const result = await api.registerWindowRepo(path);
      if (result.redirected) return false;
    } catch (error) {
      useGitStore.setState({ errorToast: asAppError(error) });
      return false;
    }

    const generation = activateRepo(path);
    const recentRepos = [path, ...get().recentRepos.filter((repo) => repo !== path)].slice(0, 10);
    localStorage.setItem("jetgit.activeRepo", path);
    localStorage.setItem("jetgit.recentRepos", JSON.stringify(recentRepos));

    const session = loadRepoSession(path);
    set({
      activeRepo: path,
      recentRepos,
      directoryChildren: {},
      expandedDirs: session?.expandedDirs ?? [],
      showIgnored: session?.showIgnored ?? false,
      revealTarget: null,
      ...(session
        ? { sidebarMode: session.sidebarMode, sidebarVisible: session.sidebarVisible, logVisible: session.logVisible }
        : {}),
    });

    useEditorStore.getState().clearAllTabs();
    useGitStore.setState({
      status: null, branches: [], tags: [], logItems: [], selectedCommit: null, selectedHash: null, selectionMap: {},
      commitMessage: "", amend: false, recentMessages: [], busyAction: null, errorToast: null,
      logLoading: false, logHasMore: true, logBranch: null, logSearch: "", logQueryKey: null, logStale: false,
      stashes: [], selectedStash: null, logPath: null,
    });

    refreshCoordinator.reset(path);
    // The previous repository's streams and review describe a different diff.
    useAiStore.getState().resetRepoSession();
    try {
      await Promise.all([
        api.watchRepo(path),
        get().loadDirectories(["", ...get().expandedDirs]),
        useGitStore.getState().refreshAll(path),
        session ? restoreSessionTabs(path, session, generation) : Promise.resolve(),
      ]);
      if (!isCurrentRepoRequest(path, generation)) return false;
    } catch (error) {
      if (isCurrentRepoRequest(path, generation)) useGitStore.setState({ errorToast: asAppError(error) });
      return false;
    }
    return isCurrentRepoRequest(path, generation);
  },
  saveCurrentSession: () => {
    if (sessionSaveTimer !== null) {
      clearTimeout(sessionSaveTimer);
      sessionSaveTimer = null;
    }
    const repoPath = get().activeRepo;
    if (!repoPath) return;
    const { sidebarMode, sidebarVisible, logVisible, expandedDirs, showIgnored } = get();
    const { tabs, activeTabId, previewTabId, recentFiles } = useEditorStore.getState();
    // Compare through the session store's normalized key so a trailing separator
    // on either side cannot silently drop this repository's tabs or MRU history.
    const repoKey = normalizePathKey(repoPath);
    saveRepoSession({
      repoPath,
      updatedAt: Date.now(),
      tabs: tabs.filter((tab) => normalizePathKey(tab.repoPath) === repoKey).flatMap((tab) => serializeTabForSession(tab)),
      recentTabs: serializeSessionTabs(recentFiles.filter((entry) => normalizePathKey(entry.repoPath) === repoKey)),
      activeTabId,
      previewTabId,
      expandedDirs,
      showIgnored,
      sidebarMode,
      sidebarVisible,
      logVisible,
    });
  },
  scheduleSaveSession: () => {
    if (!get().activeRepo) return;
    if (sessionSaveTimer !== null) clearTimeout(sessionSaveTimer);
    sessionSaveTimer = setTimeout(() => {
      sessionSaveTimer = null;
      get().saveCurrentSession();
    }, 150);
  },
  bootstrapWindow: async () => {
    let bootstrap = null;
    try {
      bootstrap = await api.getWindowBootstrap();
    } catch {
      // Not running inside Tauri (e.g. `vite dev` in a browser): fall back to
      // the repository remembered in localStorage.
      const remembered = typeof localStorage === "undefined" ? null : localStorage.getItem("jetgit.activeRepo");
      if (remembered) await get().openRepo(remembered);
      return;
    }
    // Only fall back to localStorage on the initial `main` window (e.g. upgrade
    // before `windows.json` exists). Explicit blank windows (`repo-*`) stay empty.
    const repoPath = bootstrap.initialRepo
      ?? (bootstrap.label === "main" && typeof localStorage !== "undefined"
        ? localStorage.getItem("jetgit.activeRepo")
        : null);
    if (!repoPath) return;
    const opened = await get().openRepo(repoPath);
    if (opened && bootstrap.initialFile) useEditorStore.getState().openSource(bootstrap.initialFile);
  },
  openRepoInNewWindow: async (path = null) => {
    try {
      await api.openNewWindow(path);
    } catch (error) {
      useGitStore.setState({ errorToast: asAppError(error) });
    }
  },
  loadDirectory: (relDir = "") => get().loadDirectories([relDir]),
  loadDirectories: async (relPaths) => {
    const repo = get().activeRepo;
    if (!repo) return;
    const uniqueDirs = Array.from(new Set(relPaths));
    if (uniqueDirs.length === 0) return;
    const generation = currentRepoGeneration();
    const showIgnored = get().showIgnored;
    const requests = uniqueDirs.map((relDir) => {
      const key = `${relDir}\0${showIgnored}`;
      const request = (directoryRequests.get(key) ?? 0) + 1;
      directoryRequests.set(key, request);
      return { relDir, key, request };
    });
    const updates: Record<string, DirEntry[]> = {};
    let firstError: unknown = null;
    await Promise.all(requests.map(async ({ relDir, key, request }) => {
      try {
        const children = await api.listDirectory(repo, relDir, showIgnored);
        if (!isCurrentRepoRequest(repo, generation) || get().showIgnored !== showIgnored || directoryRequests.get(key) !== request) return;
        updates[relDir] = children;
      } catch (error) {
        if (isCurrentRepoRequest(repo, generation) && get().showIgnored === showIgnored && directoryRequests.get(key) === request && firstError === null) {
          firstError = error;
        }
      }
    }));
    if (!isCurrentRepoRequest(repo, generation) || get().showIgnored !== showIgnored) return;
    if (Object.keys(updates).length > 0) {
      set((state) => ({ directoryChildren: { ...state.directoryChildren, ...updates } }));
    }
    if (firstError !== null) {
      useGitStore.setState({ errorToast: asAppError(firstError) });
    }
  },
  toggleDirectory: async (relDir) => {
    const expanded = get().expandedDirs.includes(relDir);
    set((state) => ({ expandedDirs: expanded
      ? state.expandedDirs.filter((path) => path !== relDir && !path.startsWith(`${relDir}/`))
      : [...state.expandedDirs, relDir] }));
    get().scheduleSaveSession();
    if (!expanded && !get().directoryChildren[relDir]) await get().loadDirectory(relDir);
  },
  setShowIgnored: (showIgnored) => {
    set({ showIgnored, directoryChildren: {}, expandedDirs: [] });
    get().scheduleSaveSession();
    void get().loadDirectory("");
  },
  setSidebarMode: (sidebarMode) => {
    set((state) => ({
      sidebarMode,
      sidebarVisible: true,
      revealTarget: sidebarMode === "project" ? state.revealTarget : null,
    }));
    saveLayout(get());
    get().scheduleSaveSession();
  },
  toggleSidebar: (mode) => {
    set((state) => ({
      sidebarMode: mode,
      sidebarVisible: state.sidebarMode === mode ? !state.sidebarVisible : true,
      revealTarget: mode === "project" ? state.revealTarget : null,
    }));
    saveLayout(get());
    get().scheduleSaveSession();
  },
  toggleLog: () => { set((state) => ({ logVisible: !state.logVisible })); saveLayout(get()); get().scheduleSaveSession(); },
  toggleAiReview: () => { set((state) => ({ aiReviewVisible: !state.aiReviewVisible })); saveLayout(get()); },
  setAiReviewVisible: (aiReviewVisible) => { set({ aiReviewVisible }); saveLayout(get()); },
  // The three search dialogs never stack: opening one closes the others.
  setQuickOpenVisible: (quickOpenVisible) => set((state) => ({
    quickOpenVisible,
    recentFilesVisible: quickOpenVisible ? false : state.recentFilesVisible,
  })),
  setRecentFilesVisible: (recentFilesVisible) => set((state) => ({
    recentFilesVisible,
    quickOpenVisible: recentFilesVisible ? false : state.quickOpenVisible,
    findInFilesVisible: recentFilesVisible ? false : state.findInFilesVisible,
  })),
  setFindInFilesVisible: (findInFilesVisible) => set((state) => ({
    findInFilesVisible,
    recentFilesVisible: findInFilesVisible ? false : state.recentFilesVisible,
  })),
  openTagDialog: (target = null) => set({ tagDialogOpen: true, tagDialogTarget: target }),
  closeTagDialog: () => set({ tagDialogOpen: false, tagDialogTarget: null }),
  setPushDialogOpen: (pushDialogOpen) => set({ pushDialogOpen }),
  revealInProject: async (relPath) => {
    const repoPath = get().activeRepo;
    const generation = currentRepoGeneration();
    get().setSidebarMode("project");
    const missingAncestors = ancestorDirs(relPath).filter((dir) => !get().expandedDirs.includes(dir));
    if (missingAncestors.length > 0) {
      set((state) => ({
        expandedDirs: [...state.expandedDirs, ...missingAncestors.filter((dir) => !state.expandedDirs.includes(dir))],
      }));
      get().scheduleSaveSession();
      const dirsToLoad = missingAncestors.filter((dir) => !get().directoryChildren[dir]);
      if (dirsToLoad.length > 0) {
        await get().loadDirectories(dirsToLoad);
      }
    }
    if (repoPath && !isCurrentRepoRequest(repoPath, generation)) return;
    set({ revealTarget: { path: relPath, token: ++nextRevealToken } });
    if (typeof document !== "undefined") {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-path="${CSS.escape(relPath)}"]`)?.scrollIntoView({ block: "nearest" });
      });
    }
  },
  clearRecentRepos: () => {
    const active = get().activeRepo;
    const recentRepos = active ? [active] : [];
    writeJson("jetgit.recentRepos", recentRepos);
    set({ recentRepos });
  },
}));
