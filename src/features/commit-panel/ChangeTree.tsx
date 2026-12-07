import { ChevronDown, ChevronRight, FileCode, FileDiff, Folder, History, MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import { api } from "../../api/tauri";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import FileIcon from "../../components/FileIcon";
import { Checkbox } from "../../components/ui";
import { useContextMenu } from "../../components/useContextMenu";
import { asAppError, type FileChange } from "../../types/ipc";
import { useEditorStore } from "../../stores/editorStore";
import { confirmAction } from "../../stores/dialogStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildDirectoryTree, collectLeafPaths, getCheckState, type ChangeTreeNode } from "../../utils/commitTree";
import { openPathHistory } from "../../utils/openHistory";
import { vcsTextClass } from "../../utils/vcsStatus";

function SelectionCheckbox({ node, disabled }: { node: ChangeTreeNode; disabled: boolean }) {
  const selectionMap = useGitStore((state) => state.selectionMap);
  const toggleFile = useGitStore((state) => state.toggleFile);
  const toggleFolder = useGitStore((state) => state.toggleFolder);
  const state = getCheckState(node, selectionMap);
  return <Checkbox
    indeterminate={state === "indeterminate"}
    checked={state === "checked"} disabled={disabled}
    aria-label={`Include ${node.name} in commit`}
    onClick={(event) => event.stopPropagation()}
    onChange={() => node.isDirectory ? toggleFolder(collectLeafPaths(node), state === "unchecked") : toggleFile(node.path)}
  />;
}

function NodeRow({ node, depth, collapsed, toggleCollapsed, disabled, untracked, onContext }: {
  node: ChangeTreeNode; depth: number; collapsed: Set<string>; toggleCollapsed: (path: string) => void;
  disabled: boolean; untracked: boolean; onContext: (event: MouseEvent, node: ChangeTreeNode) => void;
}) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const openWorkingDiff = useEditorStore((state) => state.openWorkingDiff);
  const promoteTab = useEditorStore((state) => state.promoteTab);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const isCollapsed = collapsed.has(node.path);
  const selected = !node.isDirectory && activeTabId === `working-diff:${repo ?? ""}::${node.path}`;
  const color = `${vcsTextClass(node.file?.kind)} ${node.file?.kind === "deleted" ? "line-through" : ""}`;
  const open = () => node.isDirectory ? toggleCollapsed(node.path) : openWorkingDiff(node.path, node.file?.oldPath, true);
  return <>
    <div
      role="treeitem"
      aria-expanded={node.isDirectory ? !isCollapsed : undefined}
      aria-selected={selected}
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}
      onDoubleClick={() => !node.isDirectory && promoteTab(`working-diff:${repo ?? ""}::${node.path}`)}
      onContextMenu={(event) => onContext(event, node)}
      className={`group flex min-h-7 cursor-pointer items-center gap-1.5 py-0.5 pr-2 text-ui leading-snug transition-colors duration-150 hover:bg-hover ${selected ? "bg-selected shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : ""}`}
      style={{ paddingLeft: 8 + depth * 13 }} title={node.file?.oldPath ? `${node.file.oldPath} → ${node.path}` : node.path}
    >
      <SelectionCheckbox node={node} disabled={disabled} />
      {node.isDirectory ? (isCollapsed ? <ChevronRight size={12} className="shrink-0 text-muted" /> : <ChevronDown size={12} className="shrink-0 text-muted" />) : <span className="w-3 shrink-0" />}
      {node.isDirectory ? <Folder size={13} strokeWidth={1.7} className="shrink-0 text-secondary" /> : <FileIcon name={node.name} size={13} />}
      <span className={`truncate ${node.isDirectory ? "text-primary" : color}`}>{node.name}</span>
      {node.file?.oldPath && <span className="rounded bg-hover px-1 font-mono text-[10px] text-muted">R</span>}
      <button aria-label={`Actions for ${node.name}`} onClick={(event) => { event.stopPropagation(); onContext(event, node); }} className="ml-auto hidden h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-active hover:text-primary group-hover:flex focus-visible:flex"><MoreHorizontal size={13} /></button>
    </div>
    {node.isDirectory && !isCollapsed && <div role="group">{node.children.map((child) => <NodeRow key={child.path} node={child} depth={depth + 1} collapsed={collapsed} toggleCollapsed={toggleCollapsed} disabled={disabled} untracked={untracked} onContext={onContext} />)}</div>}
  </>;
}

export default function ChangeTree({ title, files, untracked = false }: { title: string; files: FileChange[]; untracked?: boolean }) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const refreshStatus = useGitStore((state) => state.refreshStatus);
  const rollbackFile = useGitStore((state) => state.rollbackFile);
  const rollbackFiles = useGitStore((state) => state.rollbackFiles);
  const openWorkingDiff = useEditorStore((state) => state.openWorkingDiff);
  const openSource = useEditorStore((state) => state.openSource);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const { menu, openAt, close } = useContextMenu<ChangeTreeNode>();
  const nodes = useMemo(() => buildDirectoryTree(files), [files]);
  const disabled = status?.state === "merging" || status?.state === "cherryPicking" || status?.state === "reverting" || status?.state === "rebasing";
  const toggleCollapsed = (path: string) => setCollapsed((current) => { const next = new Set(current); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const action = async (kind: "diff" | "source" | "rollback" | "ignore" | "delete", node: ChangeTreeNode) => {
    if (!repo) return;
    try {
      if (kind === "diff" && !node.isDirectory) openWorkingDiff(node.path, node.file?.oldPath, false);
      if (kind === "source" && !node.isDirectory) openSource(node.path);
      if (kind === "rollback") {
        const leafPaths = node.isDirectory ? collectLeafPaths(node) : [node.path];
        const count = leafPaths.length;
        if (!(await confirmAction({ title: "Rollback changes?", message: count === 1 ? `Local changes in ${node.path} will be lost.` : `Local changes in ${count} files under ${node.path} will be lost.`, confirmLabel: "Rollback", danger: true }))) return;
        if (node.isDirectory) {
          const fileByPath = new Map(files.map((item) => [item.path, item]));
          const items = leafPaths
            .map((path) => fileByPath.get(path))
            .filter((file): file is FileChange => file !== undefined)
            .map((file) => ({ path: file.path, isUntracked: file.kind === "untracked" }));
          await rollbackFiles(repo, items);
        } else if (node.file) {
          await rollbackFile(repo, node.file.path, node.file.kind === "untracked");
        }
      }
      if (kind === "ignore") { await api.addToGitignore(repo, `/${node.path}${node.isDirectory ? "/" : ""}`); await refreshStatus(repo); }
      if (kind === "delete") {
        if (!(await confirmAction({ title: "Delete unversioned files?", message: `${node.path} will be permanently deleted.`, confirmLabel: "Delete", danger: true }))) return;
        for (const path of collectLeafPaths(node)) await api.deleteEntry(repo, path);
        await refreshStatus(repo); await useWorkspaceStore.getState().loadDirectory("");
      }
    } catch (error) { useGitStore.setState({ errorToast: asAppError(error) }); }
  };
  const menuItems = (node: ChangeTreeNode): MenuItem[] => [
    ...(node.isDirectory ? [] : [
      { id: "diff", label: "Show Diff", icon: FileDiff, onSelect: () => void action("diff", node) },
      { id: "source", label: "Open Source", icon: FileCode, onSelect: () => void action("source", node) },
      { type: "separator", id: "sep-open" },
    ] as MenuItem[]),
    { id: "rollback", label: "Rollback…", icon: RotateCcw, onSelect: () => void action("rollback", node) },
    ...(untracked ? [] : [{ id: "history", label: "Show History", icon: History, onSelect: () => { if (repo) openPathHistory(repo, node.path); } }] as MenuItem[]),
    { id: "ignore", label: "Add to .gitignore", onSelect: () => void action("ignore", node) },
    ...(untracked ? [{ id: "delete", label: "Delete…", icon: Trash2, danger: true, onSelect: () => void action("delete", node) }] as MenuItem[] : []),
  ];
  if (!files.length) return null;
  return <section className="min-h-0 pt-1">
    <div className="flex h-7 items-center px-3 text-xs font-medium text-secondary">{title}<span className="ml-2 font-mono text-[10px] text-muted">{files.length}</span></div>
    <div role="tree" aria-label={title}>{nodes.map((node) => <NodeRow key={node.path} node={node} depth={0} collapsed={collapsed} toggleCollapsed={toggleCollapsed} disabled={disabled} untracked={untracked} onContext={openAt} />)}</div>
    {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.payload)} onClose={close} label={`Actions for ${menu.payload.name}`} />}
  </section>;
}
