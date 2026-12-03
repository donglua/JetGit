import { Folder, GitCommitHorizontal, History } from "lucide-react";
import { useEffect } from "react";
import { api, onRepoChanged } from "../../api/tauri";
import ErrorToast from "../../components/ErrorToast";
import SplitPane from "../../components/SplitPane";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import CommitPanel from "../commit-panel/CommitPanel";
import GitLogDrawer from "../git-log/GitLogDrawer";
import ProjectTree from "../project-tree/ProjectTree";
import TopToolbar from "../toolbar/TopToolbar";
import EditorArea from "./EditorArea";

export default function WorkbenchLayout() {
  const { activeRepo, sidebarMode, sidebarVisible, logVisible, toggleSidebar, toggleLog, openRepo, expandedDirs, loadDirectory } = useWorkspaceStore();
  const { status, refreshStatus, refreshBranches, loadLog, commit } = useGitStore();
  const saveActiveTab = useEditorStore((state) => state.saveActiveTab);

  useEffect(() => { if (activeRepo && !status) void openRepo(activeRepo); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!activeRepo) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onRepoChanged((event) => {
      if (disposed) return;
      void refreshStatus(activeRepo);
      if (event.gitChanged) { void refreshBranches(activeRepo); void loadLog(activeRepo, true); }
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
  }, [activeRepo, refreshStatus, refreshBranches, loadLog, loadDirectory]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "1") { event.preventDefault(); toggleSidebar("project"); }
      if (key === "0") { event.preventDefault(); toggleSidebar("commit"); }
      if (key === "9") { event.preventDefault(); toggleLog(); }
      if (key === "s") { if (event.defaultPrevented) return; event.preventDefault(); void saveActiveTab(); }
      if (key === "k" && activeRepo) { event.preventDefault(); useWorkspaceStore.getState().setSidebarMode("commit"); void commit(activeRepo, event.shiftKey); }
    };
    window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler);
  }, [activeRepo, commit, saveActiveTab, toggleLog, toggleSidebar]);

  const changes = (status?.changes.length ?? 0) + (status?.untracked.length ?? 0);
  const workbench = logVisible
    ? <SplitPane direction="vertical" initialSize={Math.max(360, window.innerHeight - 390)} minSize={280} maxSize={1600} className="h-full" first={<EditorArea />} second={<GitLogDrawer />} />
    : <EditorArea />;
  const railButton = (mode: "project" | "commit", label: string, Icon: typeof Folder, badge?: number) => <button title={label} onClick={() => toggleSidebar(mode)} className={`relative flex h-10 w-10 items-center justify-center ${sidebarVisible && sidebarMode === mode ? "bg-[#35373B] text-white" : "text-[#868A91] hover:text-[#BCBEC4]"}`}><Icon size={18} />{!!badge && <span className="absolute right-0.5 top-0.5 min-w-3.5 rounded-full bg-[#3574F0] px-0.5 text-[9px] leading-3.5 text-white">{badge}</span>}</button>;
  return <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#1E1F22] text-[#BCBEC4]">
    <TopToolbar />
    <div className="flex min-h-0 flex-1">
      <div className="flex w-10 shrink-0 flex-col border-r border-[#393B40] bg-[#2B2D30]">
        {railButton("project", "Project (⌘1)", Folder)}
        {railButton("commit", "Commit (⌘0)", GitCommitHorizontal, changes)}
        <div className="mt-auto"><button title="Git Log (⌘9)" onClick={toggleLog} className={`flex h-10 w-10 items-center justify-center ${logVisible ? "bg-[#35373B] text-white" : "text-[#868A91] hover:text-[#BCBEC4]"}`}><History size={18} /></button></div>
      </div>
      <div className="min-w-0 flex-1">
        {activeRepo ? (sidebarVisible
          ? <SplitPane initialSize={300} minSize={220} maxSize={480} className="h-full" first={sidebarMode === "project" ? <ProjectTree /> : <CommitPanel />} second={workbench} />
          : workbench) : <EditorArea />}
      </div>
    </div>
    <ErrorToast />
  </div>;
}
