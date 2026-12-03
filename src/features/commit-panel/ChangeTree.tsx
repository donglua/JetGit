import { ChevronDown, ChevronRight, File, Folder, MoreHorizontal } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import { api } from "../../api/tauri";
import { asAppError, type FileChange } from "../../types/ipc";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildDirectoryTree, collectLeafPaths, getCheckState, type ChangeTreeNode } from "../../utils/commitTree";

function SelectionCheckbox({ node, disabled }: { node: ChangeTreeNode; disabled: boolean }) {
  const selectionMap = useGitStore((state) => state.selectionMap);
  const toggleFile = useGitStore((state) => state.toggleFile);
  const toggleFolder = useGitStore((state) => state.toggleFolder);
  const state = getCheckState(node, selectionMap);
  return <input
    ref={(input) => { if (input) input.indeterminate = state === "indeterminate"; }}
    type="checkbox" checked={state === "checked"} disabled={disabled}
    onClick={(event) => event.stopPropagation()}
    onChange={() => node.isDirectory ? toggleFolder(collectLeafPaths(node), state === "unchecked") : toggleFile(node.path)}
    className="m-0 h-3 w-3 shrink-0 accent-[#3574F0]"
  />;
}

function NodeRow({ node, depth, collapsed, toggleCollapsed, disabled, untracked, onContext }: {
  node: ChangeTreeNode; depth: number; collapsed: Set<string>; toggleCollapsed: (path: string) => void;
  disabled: boolean; untracked: boolean; onContext: (event: MouseEvent, node: ChangeTreeNode) => void;
}) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const openWorkingDiff = useEditorStore((state) => state.openWorkingDiff);
  const promoteTab = useEditorStore((state) => state.promoteTab);
  const isCollapsed = collapsed.has(node.path);
  const color = node.file?.kind === "untracked" ? "text-[#C77D55]" : node.file?.kind === "added" ? "text-[#73A77B]" : node.file?.kind === "deleted" ? "text-[#868A91] line-through" : "text-[#7CA3F8]";
  return <>
    <div
      onClick={() => node.isDirectory ? toggleCollapsed(node.path) : openWorkingDiff(node.path, node.file?.oldPath, true)}
      onDoubleClick={() => !node.isDirectory && promoteTab(`working-diff:${repo ?? ""}::${node.path}`)}
      onContextMenu={(event) => onContext(event, node)}
      className="group flex h-6 cursor-pointer items-center gap-1.5 pr-2 text-[13px] hover:bg-[#35373B]"
      style={{ paddingLeft: 6 + depth * 13 }} title={node.file?.oldPath ? `${node.file.oldPath} → ${node.path}` : node.path}
    >
      <SelectionCheckbox node={node} disabled={disabled} />
      {node.isDirectory ? (isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />) : <span className="w-3" />}
      {node.isDirectory ? <Folder size={13} className="text-[#868A91]" /> : <File size={13} className={color} />}
      <span className={`truncate ${node.isDirectory ? "text-[#BCBEC4]" : color}`}>{node.name}</span>
      {node.file?.oldPath && <span className="text-[11px] text-[#868A91]">R</span>}
      <button onClick={(event) => { event.stopPropagation(); onContext(event, node); }} className="ml-auto hidden p-0.5 text-[#868A91] group-hover:block"><MoreHorizontal size={13} /></button>
    </div>
    {node.isDirectory && !isCollapsed && node.children.map((child) => <NodeRow key={child.path} node={child} depth={depth + 1} collapsed={collapsed} toggleCollapsed={toggleCollapsed} disabled={disabled} untracked={untracked} onContext={onContext} />)}
  </>;
}

export default function ChangeTree({ title, files, untracked = false }: { title: string; files: FileChange[]; untracked?: boolean }) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const refreshStatus = useGitStore((state) => state.refreshStatus);
  const rollbackFile = useGitStore((state) => state.rollbackFile);
  const openWorkingDiff = useEditorStore((state) => state.openWorkingDiff);
  const openSource = useEditorStore((state) => state.openSource);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [menu, setMenu] = useState<{ x: number; y: number; node: ChangeTreeNode } | null>(null);
  const nodes = useMemo(() => buildDirectoryTree(files), [files]);
  const disabled = status?.state === "merging" || status?.state === "cherryPicking";
  const toggleCollapsed = (path: string) => setCollapsed((current) => { const next = new Set(current); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const context = (event: MouseEvent, node: ChangeTreeNode) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, node }); };
  const action = async (kind: "diff" | "source" | "rollback" | "ignore" | "delete") => {
    if (!repo || !menu) return;
    const node = menu.node; setMenu(null);
    try {
      if (kind === "diff" && !node.isDirectory) openWorkingDiff(node.path, node.file?.oldPath, false);
      if (kind === "source" && !node.isDirectory) openSource(node.path);
      if (kind === "rollback") {
        if (!window.confirm(`Rollback ${node.path}? This cannot be undone.`)) return;
        for (const file of node.isDirectory ? collectLeafPaths(node).map((path) => files.find((item) => item.path === path)!) : [node.file!]) {
          await rollbackFile(repo, file.path, file.kind === "untracked");
        }
      }
      if (kind === "ignore") { await api.addToGitignore(repo, `/${node.path}${node.isDirectory ? "/" : ""}`); await refreshStatus(repo); }
      if (kind === "delete") {
        if (!window.confirm(`Delete ${node.path}?`)) return;
        for (const path of collectLeafPaths(node)) await api.deleteEntry(repo, path);
        await refreshStatus(repo); await useWorkspaceStore.getState().loadDirectory("");
      }
    } catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  if (!files.length) return null;
  return <div className="min-h-0" onClick={() => setMenu(null)}>
    <div className="flex h-7 items-center px-2 text-xs font-medium text-[#A8ADB7]">{title}<span className="ml-2 text-[#868A91]">{files.length}</span></div>
    <div>{nodes.map((node) => <NodeRow key={node.path} node={node} depth={0} collapsed={collapsed} toggleCollapsed={toggleCollapsed} disabled={disabled} untracked={untracked} onContext={context} />)}</div>
    {menu && <div className="fixed z-50 w-44 rounded border border-[#43454A] bg-[#2B2D30] py-1 text-[13px] shadow-2xl" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
      {!menu.node.isDirectory && <><button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => void action("diff")}>Show Diff</button><button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => void action("source")}>Open Source</button></>}
      <button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => void action("rollback")}>Rollback…</button>
      <button className="block w-full px-3 py-1.5 text-left hover:bg-[#35373B]" onClick={() => void action("ignore")}>Add to .gitignore</button>
      {untracked && <button className="block w-full px-3 py-1.5 text-left text-[#F75464] hover:bg-[#35373B]" onClick={() => void action("delete")}>Delete…</button>}
    </div>}
  </div>;
}
