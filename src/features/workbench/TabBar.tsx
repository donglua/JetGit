import { FileDiff, FileCode, GitMerge, X } from "lucide-react";
import { useEditorStore } from "../../stores/editorStore";

export default function TabBar() {
  const { tabs, activeTabId, previewTabId, dirtyContent, setActiveTab, closeTab, promoteTab } = useEditorStore();
  if (!tabs.length) return null;
  return (
    <div className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-[#393B40] bg-[#2B2D30]">
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        const Icon = tab.type === "source" ? FileCode : tab.type === "merge" ? GitMerge : FileDiff;
        return (
          <div
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            onDoubleClick={() => promoteTab(tab.id)}
            onAuxClick={(event) => { if (event.button === 1) closeTab(tab.id); }}
            className={`group flex min-w-0 max-w-56 cursor-pointer items-center gap-2 border-r border-[#393B40] px-3 text-[13px] ${active ? "bg-[#1E1F22] text-[#DFE1E5]" : "text-[#868A91] hover:bg-[#35373B]"}`}
          >
            <Icon size={14} className={tab.type === "merge" ? "text-[#F75464]" : "text-[#548AF7]"} />
            <span className={`truncate ${previewTabId === tab.id ? "italic" : ""}`} title={tab.path}>{tab.title}</span>
            {dirtyContent[tab.id] !== undefined && <span className="h-2 w-2 shrink-0 rounded-full bg-[#BCBEC4]" />}
            <button aria-label={`Close ${tab.title}`} onClick={(event) => { event.stopPropagation(); closeTab(tab.id); }} className="ml-auto rounded p-0.5 opacity-0 hover:bg-[#43454A] group-hover:opacity-100"><X size={12} /></button>
          </div>
        );
      })}
    </div>
  );
}
