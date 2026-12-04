import { open } from "@tauri-apps/plugin-dialog";
import { Archive, Folder, GitCommitHorizontal, History, Settings } from "lucide-react";
import { useEffect, useRef } from "react";
import { api, onAppCloseRequested, onCloseActiveRequested, onRepoChanged } from "../../api/tauri";
import DialogHost from "../../components/DialogHost";
import NotificationHost from "../../components/NotificationHost";
import SplitPane from "../../components/SplitPane";
import { IconButton } from "../../components/ui";
import { confirmAction } from "../../stores/dialogStore";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { shouldRefreshHistory } from "../../utils/repoEvents";
import { canOpenPushDialog, isCloseShortcut, resolveCloseAction, resolveExitConfirmation, resolveKShortcut } from "../../utils/shortcuts";
import CommitPanel from "../commit-panel/CommitPanel";
import GitLogDrawer from "../git-log/GitLogDrawer";
import ProjectTree from "../project-tree/ProjectTree";
import PushDialog from "../push/PushDialog";
import FindInFilesDialog from "../search/FindInFilesDialog";
import QuickOpenDialog from "../search/QuickOpenDialog";
import CreateTagDialog from "../branches/CreateTagDialog";
import SettingsDialog from "../settings/SettingsDialog";
import StashPanel from "../stash/StashPanel";
import StatusBar from "../status-bar/StatusBar";
import TopToolbar from "../toolbar/TopToolbar";
import EditorArea from "./EditorArea";

export default function WorkbenchLayout() {
  const { activeRepo, sidebarMode, sidebarVisible, logVisible, toggleSidebar, toggleLog, openRepo, expandedDirs, loadDirectory, setQuickOpenVisible, setFindInFilesVisible } = useWorkspaceStore();
  const { status, refreshStatus, refreshBranches, refreshTags, loadLog, refreshStashes, stashes, commit } = useGitStore();
  const saveActiveTab = useEditorStore((state) => state.saveActiveTab);
  const lastCloseRef = useRef<{ source: "menu" | "keydown"; at: number } | null>(null);
  const exitPromptOpenRef = useRef(false);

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

  useEffect(() => { if (activeRepo && !status) void openRepo(activeRepo); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!activeRepo) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onRepoChanged((event) => {
      if (disposed) return;
      void refreshStatus(activeRepo);
      if (event.gitChanged && shouldRefreshHistory(event.paths)) {
        void refreshBranches(activeRepo);
        void refreshTags(activeRepo);
        void refreshStashes(activeRepo);
        if (useWorkspaceStore.getState().logVisible) {
          void loadLog(activeRepo, true);
        } else {
          useGitStore.getState().markLogStale();
        }
      }
      if (event.fsChanged) void Promise.all(["", ...useWorkspaceStore.getState().expandedDirs].map((dir) => loadDirectory(dir)));
      const { tabs, dirtyContent } = useEditorStore.getState();
      const changedSet = new Set(event.paths);
      for (const tab of tabs) {
        if (tab.repoPath !== activeRepo) continue;
        if (tab.type !== "source" && tab.type !== "working-diff") continue;
        const matchesPath = changedSet.size === 0 || changedSet.has(tab.path) || (tab.oldPath != null && changedSet.has(tab.oldPath));
        const relevant = tab.type === "source" ? (event.fsChanged && matchesPath) : (event.gitChanged || (event.fsChanged && matchesPath));
        if (!relevant) continue;
        if (dirtyContent[tab.id] !== undefined) {
          if (tab.type === "source") void api.readTextFile(tab.repoPath, tab.path).then((file) => useEditorStore.getState().setExternalConflict(tab.id, file.mtimeMs)).catch(() => undefined);
        } else {
          useEditorStore.setState((state) => ({ tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, mtimeMs: Date.now() } : item) }));
        }
      }
    }).then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [activeRepo, refreshStatus, refreshBranches, refreshTags, loadLog, refreshStashes, loadDirectory]);

  useEffect(() => {
    let disposed = false;
    let unlistenCloseActive: (() => void) | undefined;
    let unlistenAppClose: (() => void) | undefined;

    void onCloseActiveRequested(() => {
      if (!disposed) triggerClose("menu");
    }).then((cleanup) => { if (disposed) cleanup(); else unlistenCloseActive = cleanup; }).catch(() => undefined);

    void onAppCloseRequested(async () => {
      if (disposed || exitPromptOpenRef.current) return;
      const { tabs, dirtyContent } = useEditorStore.getState();
      const dirtyPaths = tabs.filter((tab) => dirtyContent[tab.id] !== undefined).map((tab) => tab.path);
      const { busyAction } = useGitStore.getState();
      const confirmation = resolveExitConfirmation({ dirtyPaths, busyAction });
      if (!confirmation) {
        void api.confirmAppClose().catch(() => undefined);
        return;
      }
      exitPromptOpenRef.current = true;
      try {
        const ok = await confirmAction(confirmation);
        if (ok) void api.confirmAppClose().catch(() => undefined);
      } finally {
        exitPromptOpenRef.current = false;
      }
    }).then((cleanup) => {
      if (disposed) {
        cleanup();
        return;
      }
      unlistenAppClose = cleanup;
      void api.markFrontendReady().catch(() => undefined);
    }).catch(() => undefined);

    return () => {
      disposed = true;
      unlistenCloseActive?.();
      unlistenAppClose?.();
    };
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (isCloseShortcut(event)) { event.preventDefault(); triggerClose("keydown"); return; }
      if (key === "1") { event.preventDefault(); toggleSidebar("project"); }
      if (key === "2") { event.preventDefault(); toggleSidebar("stash"); }
      if (key === "0") { event.preventDefault(); toggleSidebar("commit"); }
      if (key === "9") { event.preventDefault(); toggleLog(); }
      if (key === "p" || (key === "o" && event.shiftKey)) {
        if (activeRepo) { event.preventDefault(); setQuickOpenVisible(true); }
      } else if (key === "o") {
        event.preventDefault();
        void open({ directory: true, multiple: false }).then((path) => { if (typeof path === "string") void openRepo(path); });
      }
      if (key === "f" && event.shiftKey && activeRepo) { event.preventDefault(); setFindInFilesVisible(true); }
      if (key === "s") { if (event.defaultPrevented) return; event.preventDefault(); void saveActiveTab(); }
      if (key === ",") { event.preventDefault(); useSettingsStore.getState().setSettingsOpen(true); }
      const kAction = resolveKShortcut(event);
      if (kAction && activeRepo) {
        event.preventDefault();
        if (kAction === "push") {
          const { status: currentStatus, busyAction } = useGitStore.getState();
          if (canOpenPushDialog(currentStatus, busyAction)) {
            useWorkspaceStore.getState().setPushDialogOpen(true);
          }
        } else {
          useWorkspaceStore.getState().setSidebarMode("commit");
          void commit(activeRepo, kAction === "commit-push");
        }
      }
    };
    window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler);
  }, [activeRepo, commit, openRepo, saveActiveTab, setFindInFilesVisible, setQuickOpenVisible, toggleLog, toggleSidebar]);

  const changes = (status?.changes.length ?? 0) + (status?.untracked.length ?? 0);
  const workbench = logVisible
    ? <SplitPane direction="vertical" storageKey="log-drawer" initialSize={Math.max(360, window.innerHeight - 390)} minSize={280} maxSize={1600} className="h-full" first={<EditorArea />} second={<GitLogDrawer key={activeRepo ?? "none"} />} />
    : <EditorArea />;
  const railButton = (mode: "project" | "commit" | "stash", label: string, Icon: typeof Folder, badge?: number) => {
    const selected = sidebarVisible && sidebarMode === mode;
    return <IconButton label={label} selected={selected} onClick={() => toggleSidebar(mode)} className={`relative h-10 w-10 rounded-lg ${selected ? "shadow-[inset_2px_0_0_var(--accent)]" : ""}`}>
      <Icon size={18} strokeWidth={1.7} />
      {!!badge && <span className="absolute right-0 top-0 min-w-4 rounded-full bg-accent px-1 text-[10px] font-medium leading-4 text-white ring-2 ring-chrome">{badge}</span>}
    </IconButton>;
  };
  return <div className="relative flex h-full w-full flex-col overflow-hidden bg-editor text-primary">
    <h1 className="sr-only">JetGit Workbench</h1>
    <TopToolbar />
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Workbench views" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-chrome py-2">
        {railButton("project", "Project (⌘1)", Folder)}
        {railButton("commit", "Commit (⌘0)", GitCommitHorizontal, changes)}
        {railButton("stash", "Stashes (⌘2)", Archive, stashes.length)}
        <div className="mt-auto flex flex-col items-center gap-1">
          <IconButton label="Git Log (⌘9)" selected={logVisible} onClick={toggleLog} className={`h-10 w-10 rounded-lg ${logVisible ? "shadow-[inset_2px_0_0_var(--accent)]" : ""}`}><History size={18} strokeWidth={1.7} /></IconButton>
          <IconButton label="Settings (⌘,)" onClick={() => useSettingsStore.getState().setSettingsOpen(true)} className="h-10 w-10 rounded-lg"><Settings size={18} strokeWidth={1.7} /></IconButton>
        </div>
      </nav>
      <main className="min-w-0 flex-1">
        {activeRepo ? (sidebarVisible
          ? <SplitPane storageKey="sidebar" initialSize={288} minSize={232} maxSize={480} className="h-full" first={sidebarMode === "project" ? <ProjectTree /> : sidebarMode === "commit" ? <CommitPanel /> : <StashPanel />} second={workbench} />
          : workbench) : <EditorArea />}
      </main>
    </div>
    <StatusBar />
    <SettingsDialog />
    <CreateTagDialog />
    <PushDialog />
    <QuickOpenDialog />
    <FindInFilesDialog />
    <DialogHost />
    <NotificationHost />
  </div>;
}
