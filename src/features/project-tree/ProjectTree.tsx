import { ChevronDown, ChevronRight, Eye, EyeOff, FilePlus, Folder, FolderOpen, FolderPlus, History, MoreHorizontal } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import { api } from "../../api/tauri";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import FileIcon from "../../components/FileIcon";
import { useContextMenu } from "../../components/useContextMenu";
import { Button, EmptyState, fieldClassName, IconButton, PanelHeader } from "../../components/ui";
import { asAppError, type DirEntry } from "../../types/ipc";
import { useEditorStore } from "../../stores/editorStore";
import { confirmAction } from "../../stores/dialogStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildVcsIndex, vcsTextClass, type VcsIndex } from "../../utils/vcsStatus";
import { openPathHistory } from "../../utils/openHistory";

function TreeEntry({ entry, depth, vcs, onContext }: { entry: DirEntry; depth: number; vcs: VcsIndex; onContext: (event: MouseEvent, entry: DirEntry | null) => void }) {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const expanded = useWorkspaceStore((state) => entry.isDir && state.expandedDirs.includes(entry.relPath));
  const children = useWorkspaceStore((state) => (entry.isDir && expanded ? state.directoryChildren[entry.relPath] : undefined));
  const sourceId = `source:${activeRepo ?? ""}::${entry.relPath}`;
  const selected = useEditorStore((state) => !entry.isDir && state.activeTabId === sourceId);
  const open = () =>
    entry.isDir
      ? void useWorkspaceStore.getState().toggleDirectory(entry.relPath)
      : useEditorStore.getState().openSource(entry.relPath, true);
  return <>
    <div
      role="treeitem"
      aria-expanded={entry.isDir ? expanded : undefined}
      aria-selected={selected}
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}
      onDoubleClick={() => !entry.isDir && useEditorStore.getState().promoteTab(sourceId)}
      onContextMenu={(event) => onContext(event, entry)}
      className={`group flex min-h-7 cursor-pointer items-center gap-1.5 py-0.5 pr-2 text-ui leading-snug transition-colors duration-150 hover:bg-hover ${selected ? "bg-selected text-primary shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : entry.isIgnored ? "text-disabled" : "text-primary"}`}
      style={{ paddingLeft: 10 + depth * 14 }}
      title={entry.relPath}
      data-path={entry.relPath}
    >
      {entry.isDir ? (expanded ? <ChevronDown size={12} className="shrink-0 text-muted" /> : <ChevronRight size={12} className="shrink-0 text-muted" />) : <span className="w-3 shrink-0" />}
      {entry.isDir ? (expanded ? <FolderOpen size={14} strokeWidth={1.7} className="shrink-0 text-secondary" /> : <Folder size={14} strokeWidth={1.7} className="shrink-0 text-secondary" />) : <FileIcon name={entry.name} />}
      <span className={`truncate ${entry.isIgnored ? "text-disabled" : vcsTextClass(entry.isDir ? vcs.dirs.get(entry.relPath) : vcs.files.get(entry.relPath))}`}>{entry.name}</span>
      <button aria-label={`Actions for ${entry.name}`} onClick={(event) => { event.stopPropagation(); onContext(event, entry); }} className="ml-auto hidden h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-active hover:text-primary group-hover:flex focus-visible:flex"><MoreHorizontal size={13} /></button>
    </div>
    {entry.isDir && expanded && <div role="group">{(children ?? []).map((child) => <TreeEntry key={child.relPath} entry={child} depth={depth + 1} vcs={vcs} onContext={onContext} />)}</div>}
  </>;
}

export default function ProjectTree() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const rootEntries = useWorkspaceStore((state) => state.directoryChildren[""]);
  const showIgnored = useWorkspaceStore((state) => state.showIgnored);
  const status = useGitStore((state) => state.status);
  const vcs = useMemo(() => buildVcsIndex(status), [status]);
  const { menu, openAt, close } = useContextMenu<DirEntry | null>();
  const [target, setTarget] = useState<DirEntry | null>(null);
  const [creating, setCreating] = useState<"file" | "folder" | null>(null);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const refresh = async () => {
    const { expandedDirs, loadDirectory } = useWorkspaceStore.getState();
    await Promise.all(["", ...expandedDirs].map((dir) => loadDirectory(dir)));
  };
  const create = async () => {
    if (!activeRepo || !name.trim() || !creating) return;
    const parent = target?.isDir ? target.relPath : target ? target.relPath.split("/").slice(0, -1).join("/") : "";
    const relPath = parent ? `${parent}/${name.trim()}` : name.trim();
    try { await api.createEntry(activeRepo, relPath, creating === "folder"); setCreating(null); setName(""); setTarget(null); await refresh(); }
    catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  const action = async (kind: "rename" | "delete" | "reveal", entry: DirEntry) => {
    if (!activeRepo) return;
    if (kind === "rename") { setTarget(entry); setRenaming(true); setName(entry.name); return; }
    if (kind === "delete" && !(await confirmAction({ title: `Delete ${entry.name}?`, message: `${entry.relPath} will be permanently deleted.`, confirmLabel: "Delete", danger: true }))) return;
    try {
      if (kind === "delete") await api.deleteEntry(activeRepo, entry.relPath);
      if (kind === "reveal") await api.revealInFinder(activeRepo, entry.relPath);
      await refresh();
    } catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  const rename = async () => {
    if (!activeRepo || !target || !name.trim()) return;
    const parts = target.relPath.split("/"); parts[parts.length - 1] = name.trim();
    try { await api.renameEntry(activeRepo, target.relPath, parts.join("/")); setRenaming(false); setName(""); setTarget(null); await refresh(); }
    catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  const closeForm = () => { setCreating(null); setRenaming(false); setTarget(null); setName(""); };
  return <section aria-label="Project panel" className="flex h-full min-h-0 flex-col bg-panel">
    <PanelHeader title="Project" actions={<>
      <IconButton label="New file" size="sm" onClick={() => { setTarget(null); setCreating("file"); }}><FilePlus size={14} /></IconButton>
      <IconButton label="New folder" size="sm" onClick={() => { setTarget(null); setCreating("folder"); }}><FolderPlus size={14} /></IconButton>
      <IconButton label={showIgnored ? "Hide ignored files" : "Show ignored files"} selected={showIgnored} size="sm" onClick={() => useWorkspaceStore.getState().setShowIgnored(!showIgnored)}>{showIgnored ? <Eye size={14} /> : <EyeOff size={14} />}</IconButton>
    </>} />
    <div role="tree" aria-label="Project files" className="min-h-0 flex-1 overflow-auto py-1.5" onContextMenu={(event) => openAt(event, null)}>
      {(rootEntries ?? []).map((entry) => <TreeEntry key={entry.relPath} entry={entry} depth={0} vcs={vcs} onContext={openAt} />)}
      {activeRepo && !rootEntries?.length && <EmptyState compact icon={FolderOpen} title="Empty directory" description="Create a file or folder to start building your project." />}
    </div>
    {menu && <ContextMenu x={menu.x} y={menu.y} onClose={close} label="Project actions" items={[
      { id: "new-file", label: "New File…", icon: FilePlus, onSelect: () => { setTarget(menu.payload); setCreating("file"); } },
      { id: "new-folder", label: "New Folder…", icon: FolderPlus, onSelect: () => { setTarget(menu.payload); setCreating("folder"); } },
      ...(menu.payload ? [
        { type: "separator", id: "sep" },
        { id: "history", label: "Show History", icon: History, disabled: !status?.isGitRepo, onSelect: () => openPathHistory(activeRepo, menu.payload!.relPath) },
        { id: "rename", label: "Rename…", onSelect: () => void action("rename", menu.payload!) },
        { id: "reveal", label: "Reveal in Finder", onSelect: () => void action("reveal", menu.payload!) },
        { id: "delete", label: "Delete…", danger: true, onSelect: () => void action("delete", menu.payload!) },
      ] as MenuItem[] : []),
    ]} />}
    {(creating || renaming) && <dialog
      ref={(dialog) => { if (dialog && !dialog.open) dialog.showModal(); }}
      aria-labelledby="entry-dialog-title"
      onCancel={(event) => { event.preventDefault(); closeForm(); }}
      onClick={(event) => { if (event.target === event.currentTarget) closeForm(); }}
      className="fixed inset-x-0 top-0 mx-auto mt-24 w-84 max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
    >
      <form onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); void (renaming ? rename() : create()); }} className="p-5">
        <label id="entry-dialog-title" htmlFor="entry-name" className="text-ui font-medium text-primary">{renaming ? "Rename entry" : creating === "folder" ? "New folder" : "New file"}</label>
        <input id="entry-name" autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder={renaming ? "Entry name" : creating === "folder" ? "Folder name" : "File name"} className={`mt-3 min-h-9 px-3 py-1.5 ${fieldClassName}`} />
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={closeForm}>Cancel</Button><Button variant="primary" type="submit" disabled={!name.trim()}>OK</Button></div>
      </form>
    </dialog>}
  </section>;
}
