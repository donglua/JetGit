import { FileDiff, GitCompareArrows, GitMerge, History, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import FileIcon from "../../components/FileIcon";
import { useContextMenu } from "../../components/useContextMenu";
import { isTabDirty, useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { notify } from "../../stores/notificationStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { idsToClose, type CloseMode } from "../../utils/tabOps";
import { openPathHistory } from "../../utils/openHistory";

export default function TabBar() {
  const tabs = useEditorStore((state) => state.tabs);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const previewTabId = useEditorStore((state) => state.previewTabId);
  const dirtyTabs = useEditorStore((state) => state.dirtyTabs);
  const dirtyContent = useEditorStore((state) => state.dirtyContent);
  const isGitRepo = useGitStore((state) => state.status?.isGitRepo ?? false);
  const listRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; active: boolean } | null>(null);
  const { menu, openAt, close } = useContextMenu<WorkbenchTab>();
  useEffect(() => {
    if (!activeTabId) return;
    listRef.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);
  if (!tabs.length) return null;
  const closeMode = (tab: WorkbenchTab, mode: CloseMode) => void useEditorStore.getState().closeTabs(idsToClose(tabs.map((item) => item.id), tab.id, mode));
  const menuItems = (tab: WorkbenchTab): MenuItem[] => {
    const index = tabs.findIndex((item) => item.id === tab.id);
    const { closeTab } = useEditorStore.getState();
    return [
      { id: "close", label: "Close", onSelect: () => void closeTab(tab.id) },
      { id: "close-others", label: "Close Other Tabs", disabled: tabs.length < 2, onSelect: () => closeMode(tab, "others") },
      { id: "close-right", label: "Close Tabs to the Right", disabled: index === tabs.length - 1, onSelect: () => closeMode(tab, "right") },
      { id: "close-all", label: "Close All Tabs", onSelect: () => closeMode(tab, "all") },
      { type: "separator", id: "sep" },
      { id: "copy-path", label: "Copy Path", disabled: tab.type === "compare", onSelect: () => void navigator.clipboard.writeText(tab.path).then(() => notify({ tone: "success", title: "Copied path", message: tab.path })) },
      { id: "history", label: "Show File History", icon: History, disabled: !isGitRepo || !tab.repoPath || tab.type === "merge" || tab.type === "compare", onSelect: () => openPathHistory(tab.repoPath, tab.path) },
      { id: "reveal", label: "Select in Project View", disabled: tab.type === "commit-diff" || tab.type === "stash-diff" || tab.type === "compare" || tab.type === "range-diff", onSelect: () => void useWorkspaceStore.getState().revealInProject(tab.path) },
    ];
  };
  return (
    <>
    <div ref={listRef} role="tablist" aria-label="Open editors" onWheel={(event) => { if (event.deltaY && !event.deltaX && listRef.current) listRef.current.scrollLeft += event.deltaY; }} className="flex min-h-10 shrink-0 items-stretch overflow-x-auto border-b border-line bg-chrome px-1 pt-1">
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId;
        const Icon = tab.type === "merge" ? GitMerge : tab.type === "compare" ? GitCompareArrows : FileDiff;
        const iconClass = tab.type === "merge" ? "shrink-0 text-vcs-conflict" : tab.type === "compare" ? "shrink-0 text-accent-text" : "shrink-0 text-vcs-modified";
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            aria-controls="workbench-tabpanel"
            tabIndex={active ? 0 : -1}
            data-tab-id={tab.id}
            onClick={() => useEditorStore.getState().setActiveTab(tab.id)}
            onDoubleClick={() => useEditorStore.getState().promoteTab(tab.id)}
            onAuxClick={(event) => { if (event.button === 1) void useEditorStore.getState().closeTab(tab.id); }}
            onContextMenu={(event) => openAt(event, tab)}
            onPointerDown={(event) => {
              if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
              drag.current = { id: tab.id, x: event.clientX, active: false };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const current = drag.current;
              if (!current) return;
              if (!current.active && Math.abs(event.clientX - current.x) < 5) return;
              current.active = true;
              const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
              if (over && over !== current.id) useEditorStore.getState().moveTab(current.id, over);
            }}
            onPointerUp={() => { drag.current = null; }}
            onPointerCancel={() => { drag.current = null; }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); useEditorStore.getState().setActiveTab(tab.id); }
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                const offset = event.key === "ArrowRight" ? 1 : -1;
                const next = tabs[(index + offset + tabs.length) % tabs.length];
                useEditorStore.getState().setActiveTab(next.id);
                const tabElements = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[role='tab']");
                tabElements?.[(index + offset + tabs.length) % tabs.length]?.focus();
              }
            }}
            className={`group relative flex min-w-32 max-w-56 cursor-pointer items-center gap-2 rounded-t-md border-r border-line px-3 py-1 text-ui leading-snug transition-[background-color,color] duration-150 ${active ? "bg-editor text-primary shadow-[inset_0_2px_0_var(--accent)]" : "text-muted hover:bg-hover hover:text-secondary"}`}
          >
            {tab.type === "source" ? <FileIcon name={tab.title} /> : <Icon size={14} strokeWidth={1.7} className={iconClass} />}
            <span className={`truncate ${previewTabId === tab.id ? "italic" : ""}`} title={tab.path}>{tab.title}</span>
            {isTabDirty({ dirtyTabs, dirtyContent }, tab.id) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-label="Unsaved changes" />}
            <button aria-label={`Close ${tab.title}`} onClick={(event) => { event.stopPropagation(); void useEditorStore.getState().closeTab(tab.id); }} className={`ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-[background-color,color,opacity] duration-150 hover:bg-active hover:text-primary focus-visible:opacity-100 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}><X size={12} /></button>
          </div>
        );
      })}
    </div>
    {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.payload)} onClose={close} label={`Actions for ${menu.payload.title}`} />}
    </>
  );
}
