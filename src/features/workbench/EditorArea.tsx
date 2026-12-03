import { Code2, FolderOpen } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import DiffViewer from "../diff/DiffViewer";
import SourceEditor from "../editor/SourceEditor";
import ThreeWayMergeView from "../merge/ThreeWayMergeView";
import TabBar from "./TabBar";

export default function EditorArea() {
  const tabs = useEditorStore((state) => state.tabs);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const openRepo = useWorkspaceStore((state) => state.openRepo);
  const tab = tabs.find((item) => item.id === activeTabId);
  const choose = async () => { const path = await open({ directory: true }); if (typeof path === "string") await openRepo(path); };
  return <div className="flex h-full min-h-0 flex-col bg-[#1E1F22]">
    <TabBar />
    <div className="min-h-0 flex-1">
      {tab?.type === "source" && <SourceEditor key={tab.id} tab={tab} />}
      {(tab?.type === "working-diff" || tab?.type === "commit-diff") && <DiffViewer key={tab.id} tab={tab} />}
      {tab?.type === "merge" && <ThreeWayMergeView key={tab.id} tab={tab} />}
      {!tab && <div className="flex h-full flex-col items-center justify-center gap-4 text-[#62666D]"><Code2 size={52} strokeWidth={1} /><div className="text-base">Select a file or a change to start</div><button onClick={() => void choose()} className="flex items-center gap-2 rounded border border-[#393B40] px-3 py-1.5 text-[13px] text-[#868A91] hover:bg-[#2B2D30]"><FolderOpen size={14} />Open Repository</button><div className="text-xs">⇧⌘K Commit and Push · ⌘K Commit · ⌘S Save</div></div>}
    </div>
  </div>;
}
