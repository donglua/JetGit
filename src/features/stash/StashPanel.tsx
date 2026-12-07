import { Archive, ChevronDown, ChevronRight, Folder, MoreHorizontal, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import FileIcon from "../../components/FileIcon";
import SplitPane from "../../components/SplitPane";
import { useContextMenu } from "../../components/useContextMenu";
import { Badge, EmptyState, IconButton, PanelHeader } from "../../components/ui";
import { confirmAction } from "../../stores/dialogStore";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildDirectoryTree, commitFilesToChanges, type ChangeTreeNode } from "../../utils/commitTree";
import { formatRelativeTime } from "../../utils/time";
import { vcsTextClass } from "../../utils/vcsStatus";
import CreateStashDialog from "./CreateStashDialog";

function StashRow({ reference, selected, onSelect, onContext }: {
  reference: string; selected: boolean; onSelect: () => void; onContext: (event: MouseEvent) => void;
}) {
  const busyAction = useGitStore((state) => state.busyAction);
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const entry = useGitStore((state) => state.stashes.find((item) => item.reference === reference));
  if (!entry) return null;
  const disabled = !!busyAction;
  return <div
    role="option"
    aria-selected={selected}
    tabIndex={0}
    onClick={onSelect}
    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(); } }}
    onContextMenu={onContext}
    className={`group flex min-h-9 cursor-pointer flex-col justify-center gap-0.5 border-b border-line/50 py-1 pl-2 pr-2.5 text-ui transition-colors duration-150 hover:bg-hover ${selected ? "bg-selected shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : ""}`}
    title={entry.message}
  >
    <div className="flex items-center gap-1.5">
      <span className="shrink-0 rounded bg-hover px-1 py-0.5 font-mono text-[10px] text-secondary">{entry.reference}</span>
      {entry.branch && <span className="min-w-0 truncate text-xs text-muted">{entry.branch}</span>}
      <span className="ml-auto shrink-0 text-[10px] text-muted">{formatRelativeTime(entry.timestamp)}</span>
    </div>
    <div className="flex items-center gap-1">
      <span className={`min-w-0 flex-1 truncate text-xs ${selected ? "text-primary" : "text-secondary"}`}>{entry.message || "(no message)"}</span>
      <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex focus-within:flex">
        <IconButton label={`Apply ${reference}`} size="sm" disabled={disabled} onClick={(event) => { event.stopPropagation(); if (repo) void useGitStore.getState().applyStash(repo, reference, false); }} className="h-5 w-5"><Archive size={12} /></IconButton>
        <IconButton label={`Actions for ${reference}`} size="sm" onClick={(event) => { event.stopPropagation(); onContext(event); }} className="h-5 w-5"><MoreHorizontal size={12} /></IconButton>
      </div>
    </div>
  </div>;
}

function StashFileRow({ node, depth, collapsed, toggleCollapsed }: {
  node: ChangeTreeNode; depth: number; collapsed: Set<string>; toggleCollapsed: (path: string) => void;
}) {
  const reference = useGitStore((state) => state.selectedStash?.reference);
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const selected = useEditorStore((state) =>
    !node.isDirectory && !!reference && state.activeTabId === `stash-diff:${repo ?? ""}:${reference}:${node.path}`,
  );
  const isCollapsed = collapsed.has(node.path);
  const open = () => {
    if (node.isDirectory) { toggleCollapsed(node.path); return; }
    if (reference) useEditorStore.getState().openStashDiff(reference, node.path, node.file?.oldPath ?? null);
  };
  return <>
    <div
      role="treeitem"
      aria-expanded={node.isDirectory ? !isCollapsed : undefined}
      aria-selected={selected}
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}
      className={`flex min-h-7 cursor-pointer items-center gap-1.5 py-0.5 pr-2 text-ui leading-snug transition-colors duration-150 hover:bg-hover ${selected ? "bg-selected shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : ""}`}
      style={{ paddingLeft: 8 + depth * 13 }}
      title={node.file?.oldPath ? `${node.file.oldPath} → ${node.path}` : node.path}
    >
      {node.isDirectory ? (isCollapsed ? <ChevronRight size={12} className="shrink-0 text-muted" /> : <ChevronDown size={12} className="shrink-0 text-muted" />) : <span className="w-3 shrink-0" />}
      {node.isDirectory ? <Folder size={13} strokeWidth={1.7} className="shrink-0 text-secondary" /> : <FileIcon name={node.name} size={13} />}
      <span className={`truncate ${node.isDirectory ? "text-primary" : vcsTextClass(node.file?.kind)}`}>{node.name}</span>
      {node.file?.oldPath && <span className="rounded bg-hover px-1 font-mono text-[10px] text-muted">R</span>}
    </div>
    {node.isDirectory && !isCollapsed && <div role="group">{node.children.map((child) => <StashFileRow key={child.path} node={child} depth={depth + 1} collapsed={collapsed} toggleCollapsed={toggleCollapsed} />)}</div>}
  </>;
}

export default function StashPanel() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const stashes = useGitStore((state) => state.stashes);
  const selectedStash = useGitStore((state) => state.selectedStash);
  const busyAction = useGitStore((state) => state.busyAction);
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const { menu, openAt, close } = useContextMenu<string>();
  const files = useMemo(() => commitFilesToChanges(selectedStash?.files ?? []), [selectedStash]);
  const nodes = useMemo(() => buildDirectoryTree(files), [files]);
  const toggleCollapsed = (path: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });
  const drop = async (reference: string) => {
    const entry = stashes.find((item) => item.reference === reference);
    const ok = await confirmAction({
      title: `Drop ${reference}?`,
      message: entry?.message ?? "This stash will be permanently deleted.",
      confirmLabel: "Drop", danger: true,
    });
    if (ok && repo) await useGitStore.getState().dropStash(repo, reference);
  };
  const menuItems = (reference: string): MenuItem[] => [
    { id: "apply", label: "Apply", icon: Archive, disabled: !!busyAction, onSelect: () => { if (repo) void useGitStore.getState().applyStash(repo, reference, false); } },
    { id: "pop", label: "Pop", disabled: !!busyAction, onSelect: () => { if (repo) void useGitStore.getState().applyStash(repo, reference, true); } },
    { type: "separator", id: "sep" },
    { id: "drop", label: "Drop…", icon: Trash2, danger: true, disabled: !!busyAction, onSelect: () => void drop(reference) },
  ];
  return <section aria-label="Stash panel" className="flex h-full min-h-0 flex-col bg-panel">
    <PanelHeader title="Stashes" count={stashes.length} actions={<>
      <IconButton label="Stash Changes…" size="sm" disabled={!repo || !!busyAction} onClick={() => setCreating(true)}><Plus size={14} /></IconButton>
      <IconButton label="Refresh stashes" size="sm" disabled={!repo} onClick={() => repo && void useGitStore.getState().refreshStashes(repo)}><RefreshCw size={14} /></IconButton>
    </>} />
    <SplitPane direction="vertical" storageKey="stash-detail" initialSize={260} minSize={140} maxSize={560} className="min-h-0 flex-1" first={
      <div role="listbox" aria-label="Stashes" className="h-full overflow-auto">
        {stashes.map((entry) => <StashRow
          key={entry.reference} reference={entry.reference}
          selected={selectedStash?.reference === entry.reference}
          onSelect={() => { if (repo) void useGitStore.getState().selectStash(repo, entry.reference); }}
          onContext={(event) => { openAt(event, entry.reference); if (repo) void useGitStore.getState().selectStash(repo, entry.reference); }}
        />)}
        {!stashes.length && <EmptyState compact icon={Archive} title="No stashes" description="Save work in progress without committing, then reapply it later." />}
      </div>
    } second={
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex h-7 shrink-0 items-center gap-2 border-b border-line bg-chrome/60 px-3 text-xs font-medium text-secondary">
          {selectedStash ? <>
            <Archive size={12} className="shrink-0 text-accent-text" />
            <span className="truncate font-mono text-primary" title={selectedStash.message}>{selectedStash.reference}</span>
            <Badge tone="neutral" className="ml-auto font-mono">{selectedStash.files.length}</Badge>
          </> : <span>Select a stash to inspect its files</span>}
        </div>
        <div role="tree" aria-label="Stashed files" className="min-h-0 flex-1 overflow-auto py-1">
          {nodes.map((node) => <StashFileRow key={node.path} node={node} depth={0} collapsed={collapsed} toggleCollapsed={toggleCollapsed} />)}
          {selectedStash && !selectedStash.files.length && <EmptyState compact icon={Folder} title="No files in this stash" />}
          {!selectedStash && <EmptyState compact icon={Folder} title="No stash selected" description="Pick a stash above to browse the files it captured." />}
        </div>
      </div>
    } />
    <CreateStashDialog open={creating} onClose={() => setCreating(false)} />
    {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.payload)} onClose={close} label={`Actions for ${menu.payload}`} />}
  </section>;
}