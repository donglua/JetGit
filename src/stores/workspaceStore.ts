import { create } from "zustand";
import { api } from "../api/tauri";
import { asAppError, type DirEntry } from "../types/ipc";
import { ancestorDirs } from "../utils/paths";
import { isBoolean, isRecord, readJson, writeJson } from "../utils/persist";
import { useGitStore } from "./gitStore";
import { activateRepo, currentRepoGeneration, isCurrentRepoRequest } from "./repoSession";

export type SidebarMode = "project" | "commit" | "stash";
interface WorkspaceState {
  activeRepo: string | null;
  recentRepos: string[];
  directoryChildren: Record<string, DirEntry[]>;
  expandedDirs: string[];
  showIgnored: boolean;
  sidebarMode: SidebarMode;
  sidebarVisible: boolean;
  logVisible: boolean;
  quickOpenVisible: boolean;
  findInFilesVisible: boolean;
  tagDialogOpen: boolean;
  tagDialogTarget: string | null;
  pushDialogOpen: boolean;
  openRepo: (path: string) => Promise<void>;
  loadDirectory: (relDir?: string) => Promise<void>;
  toggleDirectory: (relDir: string) => Promise<void>;
  setShowIgnored: (show: boolean) => void;
  setSidebarMode: (mode: SidebarMode) => void;
  toggleSidebar: (mode: SidebarMode) => void;
  toggleLog: () => void;
  setQuickOpenVisible: (visible: boolean) => void;
  setFindInFilesVisible: (visible: boolean) => void;
  openTagDialog: (target?: string | null) => void;
  closeTagDialog: () => void;
  setPushDialogOpen: (open: boolean) => void;
  revealInProject: (relPath: string) => Promise<void>;
  clearRecentRepos: () => void;
}

const LAYOUT_KEY = "jetgit.layout";
export function loadLayout(): { sidebarMode: SidebarMode; sidebarVisible: boolean; logVisible: boolean } {
  const raw = readJson<Record<string, unknown>>(LAYOUT_KEY, {}, isRecord);
  return {
    sidebarMode: raw.sidebarMode === "commit" || raw.sidebarMode === "stash" ? raw.sidebarMode : "project",
    sidebarVisible: isBoolean(raw.sidebarVisible) ? raw.sidebarVisible : true,
    logVisible: isBoolean(raw.logVisible) ? raw.logVisible : false,
  };
}
const saveLayout = (state: { sidebarMode: SidebarMode; sidebarVisible: boolean; logVisible: boolean }) =>
  writeJson(LAYOUT_KEY, { sidebarMode: state.sidebarMode, sidebarVisible: state.sidebarVisible, logVisible: state.logVisible });

const readRecent = () => {
  try { return JSON.parse(localStorage.getItem("jetgit.recentRepos") ?? "[]") as string[]; }
  catch { return []; }
};
const initialRecent = typeof localStorage === "undefined" ? [] : readRecent();
const initialActive = typeof localStorage === "undefined" ? null : localStorage.getItem("jetgit.activeRepo");
const directoryRequests = new Map<string, number>();

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  activeRepo: initialActive,
  recentRepos: initialRecent,
  directoryChildren: {},
  expandedDirs: [],
  showIgnored: false,
  quickOpenVisible: false,
  findInFilesVisible: false,
  tagDialogOpen: false,
  tagDialogTarget: null,
  pushDialogOpen: false,
  ...loadLayout(),
  openRepo: async (path) => {
    const switched = get().activeRepo !== path;
    const generation = activateRepo(path);
    const recentRepos = [path, ...get().recentRepos.filter((repo) => repo !== path)].slice(0, 10);
    localStorage.setItem("jetgit.activeRepo", path);
    localStorage.setItem("jetgit.recentRepos", JSON.stringify(recentRepos));
    set({ activeRepo: path, recentRepos, directoryChildren: {}, expandedDirs: [] });
    if (switched) {
      useGitStore.setState({
        status: null, branches: [], tags: [], logItems: [], selectedCommit: null, selectedHash: null, selectionMap: {},
        commitMessage: "", amend: false, recentMessages: [], busyAction: null, errorToast: null,
        logLoading: false, logHasMore: true, logBranch: null, logSearch: "", logQueryKey: null, logStale: false,
        stashes: [], selectedStash: null, logPath: null,
      });
    }
    try {
      await api.watchRepo(path);
      if (!isCurrentRepoRequest(path, generation)) return;
      await Promise.all([get().loadDirectory(""), useGitStore.getState().refreshAll(path)]);
    } catch (error) {
      if (isCurrentRepoRequest(path, generation)) useGitStore.setState({ errorToast: asAppError(error) });
    }
  },
  loadDirectory: async (relDir = "") => {
    const repo = get().activeRepo;
    if (!repo) return;
    const generation = currentRepoGeneration();
    const showIgnored = get().showIgnored;
    const key = `${relDir}\0${showIgnored}`;
    const request = (directoryRequests.get(key) ?? 0) + 1;
    directoryRequests.set(key, request);
    try {
      const children = await api.listDirectory(repo, relDir, showIgnored);
      if (!isCurrentRepoRequest(repo, generation) || directoryRequests.get(key) !== request) return;
      set((state) => ({ directoryChildren: { ...state.directoryChildren, [relDir]: children } }));
    } catch (error) {
      if (isCurrentRepoRequest(repo, generation) && directoryRequests.get(key) === request) {
        useGitStore.setState({ errorToast: asAppError(error) });
      }
    }
  },
  toggleDirectory: async (relDir) => {
    const expanded = get().expandedDirs.includes(relDir);
    set((state) => ({ expandedDirs: expanded
      ? state.expandedDirs.filter((path) => path !== relDir && !path.startsWith(`${relDir}/`))
      : [...state.expandedDirs, relDir] }));
    if (!expanded && !get().directoryChildren[relDir]) await get().loadDirectory(relDir);
  },
  setShowIgnored: (showIgnored) => {
    set({ showIgnored, directoryChildren: {}, expandedDirs: [] });
    void get().loadDirectory("");
  },
  setSidebarMode: (sidebarMode) => { set({ sidebarMode, sidebarVisible: true }); saveLayout(get()); },
  toggleSidebar: (mode) => {
    set((state) => ({ sidebarMode: mode, sidebarVisible: state.sidebarMode === mode ? !state.sidebarVisible : true }));
    saveLayout(get());
  },
  toggleLog: () => { set((state) => ({ logVisible: !state.logVisible })); saveLayout(get()); },
  setQuickOpenVisible: (quickOpenVisible) => set({ quickOpenVisible }),
  setFindInFilesVisible: (findInFilesVisible) => set({ findInFilesVisible }),
  openTagDialog: (target = null) => set({ tagDialogOpen: true, tagDialogTarget: target }),
  closeTagDialog: () => set({ tagDialogOpen: false, tagDialogTarget: null }),
  setPushDialogOpen: (pushDialogOpen) => set({ pushDialogOpen }),
  revealInProject: async (relPath) => {
    get().setSidebarMode("project");
    for (const dir of ancestorDirs(relPath)) {
      if (!get().expandedDirs.includes(dir)) await get().toggleDirectory(dir);
    }
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-path="${CSS.escape(relPath)}"]`)?.scrollIntoView({ block: "nearest" });
    });
  },
  clearRecentRepos: () => {
    const active = get().activeRepo;
    const recentRepos = active ? [active] : [];
    writeJson("jetgit.recentRepos", recentRepos);
    set({ recentRepos });
  },
}));
