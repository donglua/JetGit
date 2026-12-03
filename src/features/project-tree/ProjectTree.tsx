import { ChevronDown, ChevronRight, Eye, EyeOff, File, FilePlus, Folder, FolderOpen, FolderPlus, MoreHorizontal } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { api } from "../../api/tauri";
import { asAppError, type DirEntry } from "../../types/ipc";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

function TreeEntry({ entry, depth, onContext }: { entry: DirEntry; depth: number; onContext: (event: MouseEvent, entry: DirEntry | null) => void }) {
  const { activeRepo, directoryChildren, expandedDirs, toggleDirectory } = useWorkspaceStore();
  const { openSource, promoteTab } = useEditorStore();
  const expanded = expandedDirs.includes(entry.relPath);
  const sourceId = `source:${activeRepo ?? ""}::${entry.relPath}`;
  const open = () => entry.isDir ? void toggleDirectory(entry.relPath) : openSource(entry.relPath, true);
  return <>
    <div
      onClick={open}
      onDoubleClick={() => !entry.isDir && promoteTab(sourceId)}
      onContextMenu={(event) => onContext(event, entry)}
      className={`group flex h-6 cursor-pointer items-center gap-1.5 pr-2 text-[13px] hover:bg-[#35373B] ${entry.isIgnored ? "text-[#6E7278]" : "text-[#BCBEC4]"}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      title={entry.relPath}
    >
      {entry.isDir ? (expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : <span className="w-3" />}
      {entry.isDir ? (expanded ? <FolderOpen size={14} className="text-[#A8ADB7]" /> : <Folder size={14} className="text-[#A8ADB7]" />) : <File size={14} className="text-[#868A91]" />}
      <span className="truncate">{entry.name}</span>
      <button onClick={(event) => { event.stopPropagation(); onContext(event, entry); }} className="ml-auto hidden p-0.5 group-hover:block"><MoreHorizontal size={13} /></button>
    </div>
    {entry.isDir && expanded && (directoryChildren[entry.relPath] ?? []).map((child) => <TreeEntry key={child.relPath} entry={child} depth={depth + 1} onContext={onContext} />)}
  </>;
}

export default function ProjectTree() {
  const { activeRepo, directoryChildren, expandedDirs, loadDirectory, showIgnored, setShowIgnored } = useWorkspaceStore();
  const [menu, setMenu] = useState<{ x: number; y: number; entry: DirEntry | null } | null>(null);
  const [creating, setCreating] = useState<"file" | "folder" | null>(null);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const refresh = async () => { await Promise.all(["", ...expandedDirs].map((dir) => loadDirectory(dir))); };
  const context = (event: MouseEvent, entry: DirEntry | null) => { event.preventDefault(); event.stopPropagation(); setMenu({ x: event.clientX, y: event.clientY, entry }); };
  const create = async () => {
    if (!activeRepo || !name.trim() || !creating) return;
    const parent = menu?.entry?.isDir ? menu.entry.relPath : menu?.entry ? menu.entry.relPath.split("/").slice(0, -1).join("/") : "";
    const relPath = parent ? `${parent}/${name.trim()}` : name.trim();
    try { await api.createEntry(activeRepo, relPath, creating === "folder"); setCreating(null); setName(""); setMenu(null); await refresh(); }
    catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  const action = async (kind: "rename" | "delete" | "reveal") => {
    if (!activeRepo || !menu?.entry) return;
    const entry = menu.entry; setMenu(null);
    if (kind === "rename") { setRenaming(true); setName(entry.name); setMenu({ x: 0, y: 0, entry }); return; }
    if (kind === "delete" && !window.confirm(`Delete ${entry.relPath}?`)) return;
    try {
      if (kind === "delete") await api.deleteEntry(activeRepo, entry.relPath);
      if (kind === "reveal") await api.revealInFinder(activeRepo, entry.relPath);
      await refresh();
    } catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  const rename = async () => {
    if (!activeRepo || !menu?.entry || !name.trim()) return;
    const parts = menu.entry.relPath.split("/"); parts[parts.length - 1] = name.trim();
    try { await api.renameEntry(activeRepo, menu.entry.relPath, parts.join("/")); setRenaming(false); setName(""); setMenu(null); await refresh(); }
    catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  return <div className="flex h-full min-h-0 flex-col bg-[#25272A]" onClick={() => !creating && !renaming && setMenu(null)}>
    <div className="flex h-9 shrink-0 items-center border-b border-[#393B40] px-3 text-[13px] font-medium">
      Project
      <div className="ml-auto flex items-center gap-1">
        <button title="New file" onClick={() => { setCreating("file"); setMenu({ x: 0, y: 0, entry: null }); }} className="rounded p-1 hover:bg-[#35373B]"><FilePlus size={14} /></button>
        <button title="New folder" onClick={() => { setCreating("folder"); setMenu({ x: 0, y: 0, entry: null }); }} className="rounded p-1 hover:bg-[#35373B]"><FolderPlus size={14} /></button>
        <button title={showIgnored ? "Hide ignored files" : "Show ignored files"} onClick={() => setShowIgnored(!showIgnored)} className="rounded p-1 hover:bg-[#35373B]">{showIgnored ? <Eye size={14} /> : <EyeOff size={14} />}</button>
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-auto py-1" onContextMenu={(event) => context(event, null)}>
      {(directoryChildren[""] ?? []).map((entry) => <TreeEntry key={entry.relPath} entry={entry} depth={0} onContext={context} />)}
      {activeRepo && !directoryChildren[""]?.length && <div className="p-4 text-center text-[13px] text-[#868A91]">Empty directory</div>}
    </div>
    {menu && !creating && !renaming && <div className="fixed z-50 w-48 rounded border border-[#43454A] bg-[#2B2D30] py-1 text-[13px] shadow-2xl" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
      <button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => { setCreating("file"); }}>New File…</button>
      <button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => { setCreating("folder"); }}>New Folder…</button>
      {menu.entry && <>
        <button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => void action("rename")}>Rename…</button>
        <button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => void action("reveal")}>Reveal in Finder</button>
        <button className="block w-full px-3 py-1.5 text-left text-[#F75464] hover:bg-[#35373B]" onClick={() => void action("delete")}>Delete</button>
      </>}
    </div>}
    {(creating || renaming) && <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/20 pt-24" onClick={() => { setCreating(null); setRenaming(false); setMenu(null); }}>
      <form onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); void (renaming ? rename() : create()); }} className="w-80 rounded border border-[#43454A] bg-[#2B2D30] p-4 shadow-2xl">
        <label className="text-[13px]">{renaming ? "Rename entry" : creating === "folder" ? "New folder" : "New file"}</label>
        <input autoFocus value={name} onChange={(event) => setName(event.target.value)} className="mt-2 w-full rounded border border-[#43454A] bg-[#1E1F22] px-2 py-1.5 text-[13px] outline-none focus:border-[#3574F0]" />
        <div className="mt-3 flex justify-end gap-2"><button type="button" onClick={() => { setCreating(null); setRenaming(false); setMenu(null); }} className="px-2 py-1 text-[13px]">Cancel</button><button disabled={!name.trim()} className="rounded bg-[#3574F0] px-3 py-1 text-[13px] text-white">OK</button></div>
      </form>
    </div>}
  </div>;
}
