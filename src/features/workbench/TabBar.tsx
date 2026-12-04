import { FileDiff, GitMerge, X } from "lucide-react";
import FileIcon from "../../components/FileIcon";
import { useEditorStore } from "../../stores/editorStore";

export default function TabBar() {
  const { tabs, activeTabId, previewTabId, dirtyContent, setActiveTab, closeTab, promoteTab } = useEditorStore();
  if (!tabs.length) return null;
  return (
    <div role="tablist" aria-label="Open editors" className="flex h-10 shrink-0 items-stretch overflow-x-auto border-b border-line bg-chrome px-1 pt-1">
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId;
        const Icon = tab.type === "merge" ? GitMerge : FileDiff;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            aria-controls="workbench-tabpanel"
            tabIndex={active ? 0 : -1}
            onClick={() => setActiveTab(tab.id)}
            onDoubleClick={() => promoteTab(tab.id)}
            onAuxClick={(event) => { if (event.button === 1) void closeTab(tab.id); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setActiveTab(tab.id); }
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                const offset = event.key === "ArrowRight" ? 1 : -1;
                const next = tabs[(index + offset + tabs.length) % tabs.length];
                setActiveTab(next.id);
                const tabElements = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[role='tab']");
                tabElements?.[(index + offset + tabs.length) % tabs.length]?.focus();
              }
            }}
            className={`group relative flex min-w-32 max-w-56 cursor-pointer items-center gap-2 rounded-t-md border-r border-line px-3 text-ui transition-[background-color,color] duration-150 ${active ? "bg-editor text-primary shadow-[inset_0_2px_0_var(--accent)]" : "text-muted hover:bg-hover hover:text-secondary"}`}
          >
            {tab.type === "source" ? <FileIcon name={tab.title} /> : <Icon size={14} strokeWidth={1.7} className={tab.type === "merge" ? "shrink-0 text-vcs-conflict" : "shrink-0 text-vcs-modified"} />}
            <span className={`truncate ${previewTabId === tab.id ? "italic" : ""}`} title={tab.path}>{tab.title}</span>
            {dirtyContent[tab.id] !== undefined && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-label="Unsaved changes" />}
            <button aria-label={`Close ${tab.title}`} onClick={(event) => { event.stopPropagation(); void closeTab(tab.id); }} className={`ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-[background-color,color,opacity] duration-150 hover:bg-active hover:text-primary focus-visible:opacity-100 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}><X size={12} /></button>
          </div>
        );
      })}
    </div>
  );
}
