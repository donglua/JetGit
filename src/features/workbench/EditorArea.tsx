import { Code2, FolderOpen } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button, EmptyState } from "../../components/ui";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import BranchCompareView from "../compare/BranchCompareView";
import DiffViewer from "../diff/DiffViewer";
import SourceEditor from "../editor/SourceEditor";
import ThreeWayMergeView from "../merge/ThreeWayMergeView";
import TabBar from "./TabBar";

export default function EditorArea() {
  const tabs = useEditorStore((state) => state.tabs);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const openRepo = useWorkspaceStore((state) => state.openRepo);
  const tab = tabs.find((item) => item.id === activeTabId);
  const choose = async () => { const path = await open({ directory: true }); if (typeof path === "string") await openRepo(path); };
  return <div className="flex h-full min-h-0 flex-col bg-editor">
    <TabBar />
    <div id="workbench-tabpanel" role="tabpanel" className="min-h-0 flex-1 outline-none">
      {tab?.type === "source" && <SourceEditor key={tab.id} tab={tab} />}
      {(tab?.type === "working-diff" || tab?.type === "commit-diff" || tab?.type === "stash-diff" || tab?.type === "range-diff") && <DiffViewer key={tab.id} tab={tab} />}
      {tab?.type === "compare" && <BranchCompareView key={tab.id} tab={tab} />}
      {tab?.type === "merge" && <ThreeWayMergeView key={tab.id} tab={tab} />}
      {!tab && <div className="relative h-full overflow-hidden">
        <div className="pointer-events-none absolute inset-x-0 top-0 mx-auto h-px max-w-2xl bg-gradient-to-r from-transparent via-line to-transparent" />
        <EmptyState
          icon={Code2}
          title={activeRepo ? "Select a file or change to begin" : "Open a repository to get started"}
          description={activeRepo ? "Choose a source file from Project, or select a local change to review its diff." : "Browse source files, review precise diffs, and create commits in a focused desktop workspace."}
          action={<div className="flex flex-col items-center gap-7">
            <Button variant="primary" onClick={() => void choose()}><FolderOpen size={15} strokeWidth={1.7} />{activeRepo ? "Open Another Repository" : "Open Repository"}</Button>
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-muted" aria-label="Keyboard shortcuts">
              <span className="flex items-center gap-1.5"><kbd className="kbd">⌘ K</kbd>Commit</span>
              <span className="flex items-center gap-1.5"><kbd className="kbd">⌥ ⌘ K</kbd>Commit &amp; Push</span>
              <span className="flex items-center gap-1.5"><kbd className="kbd">⇧ ⌘ K</kbd>Push</span>
              <span className="flex items-center gap-1.5"><kbd className="kbd">⌘ S</kbd>Save</span>
            </div>
          </div>}
        />
      </div>}
    </div>
  </div>;
}
