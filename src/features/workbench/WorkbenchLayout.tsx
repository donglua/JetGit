import { open } from "@tauri-apps/plugin-dialog";
import { Archive, Folder, GitCommitHorizontal, History, Settings } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  api, onAiConfigChanged, onCloseActiveRequested, onRepoChanged, onSymbolsChanged,
  onWindowCloseRequested, onWindowDragHover, onWindowOpenFile, onWindowOpenRepo,
} from "../../api/tauri";
import DialogHost from "../../components/DialogHost";
import NotificationHost from "../../components/NotificationHost";
import SplitPane from "../../components/SplitPane";
import { TooltipHost } from "../../components/Tooltip";
import { IconButton } from "../../components/ui";
import { useAiStore } from "../../stores/aiStore";
import { confirmAction } from "../../stores/dialogStore";
import { isTabDirty, useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { refreshCoordinator, resolveAffectedDirs } from "../../utils/refreshCoordinator";
import { shouldRefreshHistory } from "../../utils/repoEvents";
import {
  canOpenPushDialog, resolveCloseAction, resolveExitConfirmation, resolveWorkbenchShortcut,
} from "../../utils/shortcuts";
import AiReviewPanel from "../ai-review/AiReviewPanel";
import { invalidateDefinitionCache } from "../editor/symbolIndexCache";
import CommitPanel from "../commit-panel/CommitPanel";
import ProjectTree from "../project-tree/ProjectTree";
import StashPanel from "../stash/StashPanel";
import StatusBar from "../status-bar/StatusBar";
import TopToolbar from "../toolbar/TopToolbar";
import EditorArea from "./EditorArea";

const GitLogDrawer = lazy(() => import("../git-log/GitLogDrawer"));
const SettingsDialog = lazy(() => import("../settings/SettingsDialog"));
const CreateTagDialog = lazy(() => import("../branches/CreateTagDialog"));
const PushDialog = lazy(() => import("../push/PushDialog"));
const QuickOpenDialog = lazy(() => import("../search/QuickOpenDialog"));
const RecentFilesDialog = lazy(() => import("../search/RecentFilesDialog"));
const FindInFilesDialog = lazy(() => import("../search/FindInFilesDialog"));

export default function WorkbenchLayout() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const sidebarMode = useWorkspaceStore((state) => state.sidebarMode);
  const sidebarVisible = useWorkspaceStore((state) => state.sidebarVisible);
  const logVisible = useWorkspaceStore((state) => state.logVisible);
  const aiReviewVisible = useWorkspaceStore((state) => state.aiReviewVisible);
  const quickOpenVisible = useWorkspaceStore((state) => state.quickOpenVisible);
  const recentFilesVisible = useWorkspaceStore((state) => state.recentFilesVisible);
  const findInFilesVisible = useWorkspaceStore((state) => state.findInFilesVisible);
  const tagDialogOpen = useWorkspaceStore((state) => state.tagDialogOpen);
  const pushDialogOpen = useWorkspaceStore((state) => state.pushDialogOpen);
  const settingsOpen = useSettingsStore((state) => state.settingsOpen);
  const changesCount = useGitStore(
    (state) => (state.status?.changes.length ?? 0) + (state.status?.untracked.length ?? 0),
  );
  const stashCount = useGitStore((state) => state.stashes.length);
  const lastCloseRef = useRef<{ source: "menu" | "keydown"; at: number } | null>(null);
  const exitPromptOpenRef = useRef(false);
  const [dragActive, setDragActive] = useState(false);

  const triggerClose = (source: "menu" | "keydown") => {
    const now = Date.now();
    const last = lastCloseRef.current;
    if (last && last.source !== source && now - last.at < 50) return;
    lastCloseRef.current = { source, at: now };

    const openDialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
    const topDialog = openDialogs[openDialogs.length - 1];
    const { activeTabId, closeTab } = useEditorStore.getState();
    const action = resolveCloseAction({ hasOpenDialog: Boolean(topDialog), activeTabId });
    if (action === "dialog" && topDialog) {
      topDialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    } else if (action === "tab" && activeTabId) {
      void closeTab(activeTabId);
    }
  };

  // Ask this window whether it is safe to close, then let the backend decide
  // whether the window closes or an application quit continues.
  const answerWindowClose = async (reason: "window" | "quit") => {
    if (exitPromptOpenRef.current) return;
    const editorState = useEditorStore.getState();
    const dirtyPaths = editorState.tabs.filter((tab) => isTabDirty(editorState, tab.id)).map((tab) => tab.path);
    const { busyAction } = useGitStore.getState();
    const confirmation = resolveExitConfirmation({ dirtyPaths, busyAction, scope: reason === "quit" ? "quit" : "window" });
    if (!confirmation) {
      useWorkspaceStore.getState().saveCurrentSession();
      // Abort any in-flight AI stream before the window goes away.
      useAiStore.getState().cancelAll();
      void api.respondWindowClose(true).catch(() => undefined);
      return;
    }
    exitPromptOpenRef.current = true;
    try {
      const ok = await confirmAction(confirmation);
      if (ok) useWorkspaceStore.getState().saveCurrentSession();
      if (ok) useAiStore.getState().cancelAll();
      void api.respondWindowClose(ok).catch(() => undefined);
    } finally {
      exitPromptOpenRef.current = false;
    }
  };

  // Register window-scoped listeners and restore this window's repository
  // before announcing readiness so no early close/open event can be missed.
  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];
    const register = (promise: Promise<() => void>) =>
      promise.then((cleanup) => { if (disposed) cleanup(); else cleanups.push(cleanup); }).catch(() => undefined);

    const listenersReady = Promise.all([
      register(onCloseActiveRequested(() => { if (!disposed) triggerClose("menu"); })),
      register(onWindowCloseRequested((request) => { if (!disposed) void answerWindowClose(request.reason); })),
      register(onWindowOpenRepo((payload) => {
        if (disposed) return;
        void useWorkspaceStore.getState().openRepo(payload.repoPath, { force: true }).then((opened) => {
          if (opened && payload.filePath) useEditorStore.getState().openSource(payload.filePath);
        });
      })),
      register(onWindowOpenFile((payload) => { if (!disposed) useEditorStore.getState().openSource(payload.relPath); })),
      register(onWindowDragHover((payload) => { if (!disposed) setDragActive(payload.active); })),
    ]);

    void Promise.all([
      listenersReady,
      useWorkspaceStore.getState().bootstrapWindow().catch(() => undefined),
    ]).finally(() => {
      if (!disposed) void api.markFrontendReady().catch(() => undefined);
    });

    return () => { disposed = true; for (const cleanup of cleanups) cleanup(); };
  }, []);

  useEffect(() => {
    if (!activeRepo) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onRepoChanged((event) => {
      if (disposed) return;
      const git = useGitStore.getState();
      const workspace = useWorkspaceStore.getState();
      if (!refreshCoordinator.shouldSuppressWatcher(activeRepo, "status", event.paths)) {
        void git.refreshStatus(activeRepo);
      }
      if (event.gitChanged && shouldRefreshHistory(event.paths)) {
        if (!refreshCoordinator.shouldSuppressWatcher(activeRepo, "branches", event.paths)) {
          void git.refreshBranches(activeRepo);
        }
        if (!refreshCoordinator.shouldSuppressWatcher(activeRepo, "tags", event.paths)) {
          void git.refreshTags(activeRepo);
        }
        if (!refreshCoordinator.shouldSuppressWatcher(activeRepo, "stashes", event.paths)) {
          void git.refreshStashes(activeRepo);
        }
        if (!refreshCoordinator.shouldSuppressWatcher(activeRepo, "log", event.paths)) {
          if (workspace.logVisible) {
            void git.loadLog(activeRepo, true);
          } else {
            git.markLogStale();
          }
        }
      }
      if (event.fsChanged) {
        const affected = resolveAffectedDirs(event.paths, workspace.expandedDirs);
        if (affected.length > 0) {
          void workspace.loadDirectories(affected);
        }
      }
      const editorState = useEditorStore.getState();
      const changedSet = new Set(event.paths);
      const bumpedTabIds: string[] = [];
      for (const tab of editorState.tabs) {
        if (tab.repoPath !== activeRepo) continue;
        if (tab.type !== "source" && tab.type !== "working-diff") continue;
        const matchesPath = changedSet.size === 0 || changedSet.has(tab.path) || (tab.oldPath != null && changedSet.has(tab.oldPath));
        const relevant = tab.type === "source" ? (event.fsChanged && matchesPath) : (event.gitChanged || (event.fsChanged && matchesPath));
        if (!relevant) continue;
        if (isTabDirty(editorState, tab.id)) {
          if (tab.type === "source") void api.readTextFile(tab.repoPath, tab.path).then((file) => useEditorStore.getState().setExternalConflict(tab.id, file.mtimeMs)).catch(() => undefined);
        } else {
          bumpedTabIds.push(tab.id);
        }
      }
      if (bumpedTabIds.length > 0) {
        editorState.batchBumpTabMtime(bumpedTabIds);
      }
    }).then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [activeRepo]);

  // Warm the tree-sitter index as soon as a repository opens, and drop cached
  // jumps whenever the backend re-indexes. Warming runs in the background: the
  // editor stays usable while parsing happens.
  useEffect(() => {
    if (!activeRepo) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    invalidateDefinitionCache();
    void api.prepareSymbolIndex(activeRepo).catch(() => undefined);
    void onSymbolsChanged((event) => {
      if (disposed || event.repoPath !== activeRepo) return;
      invalidateDefinitionCache();
    }).then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [activeRepo]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const workspace = useWorkspaceStore.getState();
      const action = resolveWorkbenchShortcut(event, {
        recentFilesVisible: workspace.recentFilesVisible,
        hasActiveRepo: Boolean(activeRepo),
      });
      if (!action) return;

      event.preventDefault();
      event.stopPropagation();

      switch (action.type) {
        case "new-window":
          if (!("__TAURI_INTERNALS__" in window)) {
            void workspace.openRepoInNewWindow(null);
          }
          return;
        case "close":
          triggerClose("keydown");
          return;
        case "recent-files":
          workspace.setRecentFilesVisible(true);
          return;
        case "toggle-sidebar":
          workspace.toggleSidebar(action.mode);
          return;
        case "toggle-log":
          workspace.toggleLog();
          return;
        case "toggle-ai-review":
          workspace.toggleAiReview();
          return;
        case "quick-open":
          workspace.setQuickOpenVisible(true);
          return;
        case "open-repo":
          void open({ directory: true, multiple: false }).then((path) => {
            if (typeof path === "string") void workspace.openRepo(path);
          });
          return;
        case "find-in-files":
          workspace.setFindInFilesVisible(true);
          return;
        case "save":
          void useEditorStore.getState().saveActiveTab();
          return;
        case "settings":
          useSettingsStore.getState().setSettingsOpen(true);
          return;
        case "k-action":
          if (!activeRepo) return;
          if (action.action === "push") {
            const { status: currentStatus, busyAction } = useGitStore.getState();
            if (canOpenPushDialog(currentStatus, busyAction)) {
              workspace.setPushDialogOpen(true);
            }
          } else {
            workspace.setSidebarMode("commit");
            void useGitStore.getState().commitWithReview(activeRepo, action.action === "commit-push");
          }
          return;
      }
    };
    // Capture phase claims global workbench shortcuts before CodeMirror runs
    // overlapping editor bindings (e.g. Shift+Mod+K -> deleteLine).
    window.addEventListener("keydown", handler, { capture: true });
    return () => window.removeEventListener("keydown", handler, { capture: true });
  }, [activeRepo]);

  useEffect(() => {
    // AI preferences are shared by every window and stored by the backend, so
    // they are loaded once here and refreshed on each cross-window broadcast.
    void useAiStore.getState().loadConfig();
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void onAiConfigChanged((config) => useAiStore.getState().applyExternalConfig(config))
      .then((stop) => { if (cancelled) stop(); else unlisten = stop; })
      .catch(() => undefined);
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  const railButton = (mode: "project" | "commit" | "stash", label: string, Icon: typeof Folder, badge?: number) => {
    const selected = sidebarVisible && sidebarMode === mode;
    return <IconButton label={label} selected={selected} onClick={() => useWorkspaceStore.getState().toggleSidebar(mode)} className={`relative h-10 w-10 rounded-lg ${selected ? "shadow-[inset_2px_0_0_var(--accent)]" : ""}`}>
      <Icon size={18} strokeWidth={1.7} />
      {!!badge && <span className="absolute right-0 top-0 min-w-4 rounded-full bg-accent px-1 text-[10px] font-medium leading-4 text-white ring-2 ring-rail">{badge}</span>}
    </IconButton>;
  };

  // The frame stays transparent so macOS vibrancy can show through; only the
  // editor canvas paints an opaque surface. In a browser the root falls back to
  // the solid editor surface instead (see .workbench-root in index.css).
  return <div className="workbench-root relative flex h-full w-full flex-col overflow-hidden text-primary">
    <h1 className="sr-only">JetGit Workbench</h1>
    <TopToolbar />
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Workbench views" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line-hairline bg-rail py-2">
        {railButton("project", "Project (⌘1)", Folder)}
        {railButton("commit", "Commit (⌘0)", GitCommitHorizontal, changesCount)}
        {railButton("stash", "Stashes (⌘2)", Archive, stashCount)}
        <div className="mt-auto flex flex-col items-center gap-1">
          <IconButton label="Git Log (⌘9)" selected={logVisible} onClick={() => useWorkspaceStore.getState().toggleLog()} className={`h-10 w-10 rounded-lg ${logVisible ? "shadow-[inset_2px_0_0_var(--accent)]" : ""}`}><History size={18} strokeWidth={1.7} /></IconButton>
          <IconButton label="Settings (⌘,)" onClick={() => useSettingsStore.getState().setSettingsOpen(true)} className="h-10 w-10 rounded-lg"><Settings size={18} strokeWidth={1.7} /></IconButton>
        </div>
      </nav>
      <main className="min-w-0 flex-1">
        <SplitPane
          anchor="second"
          storageKey="ai-review"
          initialSize={360}
          minSize={280}
          maxSize={640}
          label="Resize AI Review panel"
          collapseSecond={!activeRepo || !aiReviewVisible}
          className="h-full"
          first={<SplitPane
            storageKey="sidebar"
          initialSize={288}
          minSize={232}
          maxSize={480}
          collapseFirst={!activeRepo || !sidebarVisible}
          className="h-full"
            first={activeRepo ? (sidebarMode === "project" ? <ProjectTree /> : sidebarMode === "commit" ? <CommitPanel /> : <StashPanel />) : null}
            second={
              <SplitPane
                direction="vertical"
                storageKey="log-drawer"
                initialSize={Math.max(360, window.innerHeight - 390)}
                minSize={280}
                maxSize={1600}
                collapseSecond={!activeRepo || !logVisible}
                className="h-full"
                first={<EditorArea />}
                second={activeRepo && logVisible ? (
                  <Suspense fallback={null}>
                    <GitLogDrawer key={activeRepo} />
                  </Suspense>
                ) : null}
              />
            }
          />}
          second={activeRepo && aiReviewVisible ? <AiReviewPanel /> : null}
        />
      </main>
    </div>
    <StatusBar />
    {settingsOpen && <Suspense fallback={null}><SettingsDialog /></Suspense>}
    {tagDialogOpen && activeRepo && <Suspense fallback={null}><CreateTagDialog /></Suspense>}
    {pushDialogOpen && activeRepo && <Suspense fallback={null}><PushDialog /></Suspense>}
    {quickOpenVisible && activeRepo && <Suspense fallback={null}><QuickOpenDialog /></Suspense>}
    {recentFilesVisible && activeRepo && <Suspense fallback={null}><RecentFilesDialog /></Suspense>}
    {findInFilesVisible && activeRepo && <Suspense fallback={null}><FindInFilesDialog /></Suspense>}
    <DialogHost />
    <NotificationHost />
    <TooltipHost />
    {dragActive && <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-2 border-dashed border-accent bg-editor/70"
    >
      <div className="rounded-lg border border-line-strong bg-overlay px-4 py-3 text-ui font-medium text-primary shadow-overlay">
        {activeRepo ? "Drop folder to open in new window" : "Drop folder to open repository"}
      </div>
    </div>}
  </div>;
}
