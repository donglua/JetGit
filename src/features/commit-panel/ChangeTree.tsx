import { ChevronDown, ChevronRight, FileCode, FileDiff, Folder, History, MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import { memo, useCallback, useMemo, useState, type MouseEvent, type RefObject } from "react";
import { api } from "../../api/tauri";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import FileIcon from "../../components/FileIcon";
import VirtualList from "../../components/VirtualList";
import { Checkbox } from "../../components/ui";
import { useContextMenu } from "../../components/useContextMenu";
import { asAppError, type FileChange } from "../../types/ipc";
import { useEditorStore } from "../../stores/editorStore";
import { confirmAction } from "../../stores/dialogStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  buildDirectoryTree,
  collectLeafPaths,
  computeCheckStateMap,
  flattenChangeTree,
  type ChangeTreeNode,
  type CheckState,
  type FlatChangeRow,
} from "../../utils/commitTree";
import { openPathHistory } from "../../utils/openHistory";
import { vcsTextClass } from "../../utils/vcsStatus";

const getChangeRowKey = (row: FlatChangeRow) => `${row.node.isDirectory ? "d" : "f"}:${row.node.path}`;

interface ChangeTreeRowProps {
  row: FlatChangeRow;
  rowHeight: number;
  checkState: CheckState;
  selected: boolean;
  disabled: boolean;
  onToggleCheck: (node: ChangeTreeNode, checkState: CheckState) => void;
  onOpen: (node: ChangeTreeNode) => void;
  onPromote: (node: ChangeTreeNode) => void;
  onContext: (event: MouseEvent, node: ChangeTreeNode) => void;
}

const ChangeTreeRow = memo(function ChangeTreeRow({
  row,
  rowHeight,
  checkState,
  selected,
  disabled,
  onToggleCheck,
  onOpen,
  onPromote,
  onContext,
}: ChangeTreeRowProps) {
  const { node, depth, collapsed } = row;
  const color = `${vcsTextClass(node.file?.kind)} ${node.file?.kind === "deleted" ? "line-through" : ""}`;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={node.isDirectory ? !collapsed : undefined}
      aria-selected={selected}
      tabIndex={0}
      onClick={() => onOpen(node)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(node);
        }
      }}
      onDoubleClick={() => onPromote(node)}
      onContextMenu={(event) => onContext(event, node)}
      className={`group flex cursor-pointer items-center gap-1.5 pr-2 text-ui leading-snug transition-colors duration-150 hover:bg-hover ${selected ? "bg-selected shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : ""}`}
      style={{ height: rowHeight, paddingLeft: 8 + depth * 13 }}
      title={node.file?.oldPath ? `${node.file.oldPath} → ${node.path}` : node.path}
    >
      <Checkbox
        indeterminate={checkState === "indeterminate"}
        checked={checkState === "checked"}
        disabled={disabled}
        aria-label={`Include ${node.name} in commit`}
        onClick={(event) => event.stopPropagation()}
        onChange={() => onToggleCheck(node, checkState)}
      />
      {node.isDirectory ? (collapsed ? <ChevronRight size={12} className="shrink-0 text-muted" /> : <ChevronDown size={12} className="shrink-0 text-muted" />) : <span className="w-3 shrink-0" />}
      {node.isDirectory ? <Folder size={13} strokeWidth={1.7} className="shrink-0 text-secondary" /> : <FileIcon name={node.name} size={13} />}
      <span className={`truncate ${node.isDirectory ? "text-primary" : color}`}>{node.name}</span>
      {node.file?.oldPath && <span className="rounded bg-hover px-1 font-mono text-[10px] text-muted">R</span>}
      <button aria-label={`Actions for ${node.name}`} onClick={(event) => { event.stopPropagation(); onContext(event, node); }} className="hit-target ml-auto hidden h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-active hover:text-primary group-hover:flex focus-visible:flex"><MoreHorizontal size={13} /></button>
    </div>
  );
});

export default function ChangeTree({
  title,
  files,
  untracked = false,
  scrollContainerRef,
}: {
  title: string;
  files: FileChange[];
  untracked?: boolean;
  scrollContainerRef?: RefObject<HTMLElement | null>;
}) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const statusState = useGitStore((state) => state.status?.state);
  const selectionMap = useGitStore((state) => state.selectionMap);
  const toggleFile = useGitStore((state) => state.toggleFile);
  const toggleFolder = useGitStore((state) => state.toggleFolder);
  const refreshStatus = useGitStore((state) => state.refreshStatus);
  const rollbackFile = useGitStore((state) => state.rollbackFile);
  const rollbackFiles = useGitStore((state) => state.rollbackFiles);
  const openWorkingDiff = useEditorStore((state) => state.openWorkingDiff);
  const openSource = useEditorStore((state) => state.openSource);
  const promoteTab = useEditorStore((state) => state.promoteTab);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const rowHeight = Math.max(28, Math.ceil(uiFontSize * 1.45) + 6);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const { menu, openAt, close } = useContextMenu<ChangeTreeNode>();
  const nodes = useMemo(() => buildDirectoryTree(files), [files]);
  const rows = useMemo(() => flattenChangeTree(nodes, collapsed), [nodes, collapsed]);
  const checkStateMap = useMemo(() => computeCheckStateMap(nodes, selectionMap), [nodes, selectionMap]);
  const disabled = statusState === "merging" || statusState === "cherryPicking" || statusState === "reverting" || statusState === "rebasing";
  const workingPrefix = `working-diff:${repo ?? ""}::`;
  const selectedPath = activeTabId?.startsWith(workingPrefix) ? activeTabId.slice(workingPrefix.length) : null;

  const toggleCollapsed = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const handleToggleCheck = useCallback((node: ChangeTreeNode, checkState: CheckState) => {
    if (node.isDirectory) toggleFolder(collectLeafPaths(node), checkState === "unchecked");
    else toggleFile(node.path);
  }, [toggleFolder, toggleFile]);

  const handleOpen = useCallback((node: ChangeTreeNode) => {
    if (node.isDirectory) toggleCollapsed(node.path);
    else openWorkingDiff(node.path, node.file?.oldPath, true);
  }, [toggleCollapsed, openWorkingDiff]);

  const handlePromote = useCallback((node: ChangeTreeNode) => {
    if (!node.isDirectory) promoteTab(`working-diff:${repo ?? ""}::${node.path}`);
  }, [promoteTab, repo]);

  const renderRow = useCallback((row: FlatChangeRow) => (
    <ChangeTreeRow
      row={row}
      rowHeight={rowHeight}
      checkState={checkStateMap.get(row.node.path) ?? "unchecked"}
      selected={!row.node.isDirectory && row.node.path === selectedPath}
      disabled={disabled}
      onToggleCheck={handleToggleCheck}
      onOpen={handleOpen}
      onPromote={handlePromote}
      onContext={openAt}
    />
  ), [rowHeight, checkStateMap, selectedPath, disabled, handleToggleCheck, handleOpen, handlePromote, openAt]);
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
    <VirtualList
      items={rows}
      rowHeight={rowHeight}
      renderRow={renderRow}
      getKey={getChangeRowKey}
      scrollContainerRef={scrollContainerRef}
      role="tree"
      ariaLabel={title}
    />
    {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.payload)} onClose={close} label={`Actions for ${menu.payload.name}`} />}
  </section>;
}
