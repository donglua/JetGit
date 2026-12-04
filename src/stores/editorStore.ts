import { create } from "zustand";
import { api } from "../api/tauri";
import { asAppError } from "../types/ipc";
import { confirmAction } from "./dialogStore";
import { useGitStore } from "./gitStore";
import { useWorkspaceStore } from "./workspaceStore";

export type WorkbenchTabType = "source" | "working-diff" | "commit-diff" | "merge";
export interface WorkbenchTab {
  id: string;
  repoPath: string;
  type: WorkbenchTabType;
  path: string;
  title: string;
  oldPath?: string | null;
  commitHash?: string;
  mtimeMs?: number;
}
interface EditorState {
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  previewTabId: string | null;
  dirtyContent: Record<string, string>;
  externalConflictMtime: Record<string, number>;
  openTab: (tab: Omit<WorkbenchTab, "id" | "title" | "repoPath"> & { id?: string; title?: string; repoPath?: string }, preview?: boolean) => void;
  openSource: (path: string, preview?: boolean) => void;
  openWorkingDiff: (path: string, oldPath?: string | null, preview?: boolean) => void;
  openCommitDiff: (hash: string, path: string, oldPath?: string | null) => void;
  openMerge: (path: string) => void;
  closeTab: (id: string) => Promise<void>;
  setActiveTab: (id: string) => void;
  promoteTab: (id: string) => void;
  setDirtyContent: (id: string, content?: string) => void;
  setExternalConflict: (id: string, mtime?: number) => void;
  saveActiveTab: () => Promise<boolean>;
}

const fileName = (path: string) => path.split("/").pop() ?? path;
const tabId = (tab: { type: WorkbenchTabType; repoPath: string; path: string; commitHash?: string }) =>
  `${tab.type}:${tab.repoPath}:${tab.commitHash ?? ""}:${tab.path}`;
const saveQueues = new Map<string, Promise<unknown>>();

export function resetSaveQueuesForTests() {
  saveQueues.clear();
}

export const useEditorStore = create<EditorState>((set, get) => ({
  tabs: [], activeTabId: null, previewTabId: null, dirtyContent: {}, externalConflictMtime: {},
  openTab: (input, preview = false) => {
    const repoPath = input.repoPath ?? useWorkspaceStore.getState().activeRepo ?? "";
    const id = input.id ?? tabId({ ...input, repoPath });
    const tab: WorkbenchTab = { ...input, repoPath, id, title: input.title ?? fileName(input.path) };
    set((state) => {
      const existing = state.tabs.find((item) => item.id === id);
      if (existing) return { activeTabId: id };
      if (preview && state.previewTabId) {
        const previewId = state.previewTabId;
        // A dirty preview becomes a regular tab instead of losing its buffer.
        if (state.dirtyContent[previewId] !== undefined) {
          return { tabs: [...state.tabs, tab], activeTabId: id, previewTabId: id };
        }
        return {
          tabs: state.tabs.map((item) => item.id === previewId ? tab : item), activeTabId: id, previewTabId: id,
          dirtyContent: Object.fromEntries(Object.entries(state.dirtyContent).filter(([key]) => key !== previewId)),
        };
      }
      return { tabs: [...state.tabs, tab], activeTabId: id, previewTabId: preview ? id : state.previewTabId };
    });
  },
  openSource: (path, preview = false) => get().openTab({ type: "source", path }, preview),
  openWorkingDiff: (path, oldPath = null, preview = true) => get().openTab({ type: "working-diff", path, oldPath }, preview),
  openCommitDiff: (commitHash, path, oldPath = null) => get().openTab({ type: "commit-diff", commitHash, path, oldPath }),
  openMerge: (path) => get().openTab({ type: "merge", path }),
  closeTab: async (id) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === id);
    if (tab && state.dirtyContent[id] !== undefined) {
      const ok = await confirmAction({ title: "Discard unsaved changes?", message: `${tab.path} has unsaved changes.`, confirmLabel: "Discard", danger: true });
      if (!ok) return;
    }
    set((current) => {
      const index = current.tabs.findIndex((item) => item.id === id);
      const tabs = current.tabs.filter((tab) => tab.id !== id);
      return {
        tabs,
        activeTabId: current.activeTabId === id ? tabs[Math.min(index, tabs.length - 1)]?.id ?? null : current.activeTabId,
        previewTabId: current.previewTabId === id ? null : current.previewTabId,
        dirtyContent: Object.fromEntries(Object.entries(current.dirtyContent).filter(([key]) => key !== id)),
        externalConflictMtime: Object.fromEntries(Object.entries(current.externalConflictMtime).filter(([key]) => key !== id)),
      };
    });
  },
  setActiveTab: (activeTabId) => set({ activeTabId }),
  promoteTab: (id) => set((state) => ({ previewTabId: state.previewTabId === id ? null : state.previewTabId })),
  setDirtyContent: (id, content) => set((state) => ({
    dirtyContent: content === undefined
      ? Object.fromEntries(Object.entries(state.dirtyContent).filter(([key]) => key !== id))
      : { ...state.dirtyContent, [id]: content },
  })),
  setExternalConflict: (id, mtime) => set((state) => ({
    externalConflictMtime: mtime === undefined
      ? Object.fromEntries(Object.entries(state.externalConflictMtime).filter(([key]) => key !== id))
      : { ...state.externalConflictMtime, [id]: mtime },
  })),
  saveActiveTab: async () => {
    const { activeTabId, dirtyContent } = get();
    const tab = get().tabs.find((item) => item.id === activeTabId);
    if (!tab || !(tab.id in dirtyContent) || tab.type === "commit-diff" || tab.type === "merge") return true;

    const previous = saveQueues.get(tab.id);
    const runSave = async (): Promise<boolean> => {
      const content = get().dirtyContent[tab.id];
      if (content === undefined) return true;
      try {
        const mtimeMs = await api.writeTextFile(tab.repoPath, tab.path, content);
        set((state) => ({
          tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, mtimeMs } : item),
          dirtyContent: state.dirtyContent[tab.id] === content
            ? Object.fromEntries(Object.entries(state.dirtyContent).filter(([key]) => key !== tab.id))
            : state.dirtyContent,
          externalConflictMtime: Object.fromEntries(Object.entries(state.externalConflictMtime).filter(([key]) => key !== tab.id)),
        }));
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
}));
