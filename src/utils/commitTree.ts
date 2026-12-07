import type { CommitFileChange, FileChange } from "../types/ipc";
import type { FileSelectionState } from "./diffSelection";

export interface ChangeTreeNode {
  name: string;
  path: string;
  isDirectory: boolean;
  file?: FileChange;
  children: ChangeTreeNode[];
}

export function buildDirectoryTree(files: FileChange[]): ChangeTreeNode[] {
  const root: ChangeTreeNode = { name: "", path: "", isDirectory: true, children: [] };
  const childLookup = new Map<ChangeTreeNode, Map<string, ChangeTreeNode>>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let parent = root;
    for (let i = 0; i < parts.length; i += 1) {
      const isLeaf = i === parts.length - 1;
      const part = parts[i]!;
      const key = `${isLeaf ? "f" : "d"}\0${part}`;
      let childrenByKey = childLookup.get(parent);
      if (!childrenByKey) {
        childrenByKey = new Map();
        childLookup.set(parent, childrenByKey);
      }
      let child = childrenByKey.get(key);
      if (!child) {
        const path = parts.slice(0, i + 1).join("/");
        child = isLeaf
          ? { name: part, path, isDirectory: false, file, children: [] }
          : { name: part, path, isDirectory: true, children: [] };
        childrenByKey.set(key, child);
        parent.children.push(child);
      }
      parent = child;
    }
  }
  const compact = (nodes: ChangeTreeNode[]): ChangeTreeNode[] => nodes.map((node) => {
    node.children = compact(node.children);
    if (node.isDirectory && node.children.length === 1 && node.children[0].isDirectory) {
      const child = node.children[0];
      return { ...child, name: `${node.name}/${child.name}`, children: child.children };
    }
    return node;
  });
  const sort = (nodes: ChangeTreeNode[]): ChangeTreeNode[] => nodes
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    .map((node) => ({ ...node, children: sort(node.children) }));
  return sort(compact(root.children));
}

export function collectLeafPaths(node: ChangeTreeNode): string[] {
  return node.isDirectory ? node.children.flatMap(collectLeafPaths) : [node.path];
}

export type CheckState = "checked" | "indeterminate" | "unchecked";
export function getCheckState(
  node: ChangeTreeNode,
  selectionMap: Record<string, FileSelectionState>,
): CheckState {
  if (!node.isDirectory) {
    const selection = selectionMap[node.path];
    if (!selection || selection.kind === "none") return "unchecked";
    return selection.kind === "partial" ? "indeterminate" : "checked";
  }
  const states = node.children.map((child) => getCheckState(child, selectionMap));
  if (states.length > 0 && states.every((state) => state === "checked")) return "checked";
  if (states.some((state) => state !== "unchecked")) return "indeterminate";
  return "unchecked";
}

/**
 * Computes tri-state check status for every node in `roots` via a single O(N) post-order traversal.
 */
export function computeCheckStateMap(
  roots: ChangeTreeNode[],
  selectionMap: Record<string, FileSelectionState>,
): Map<string, CheckState> {
  const result = new Map<string, CheckState>();
  const visit = (node: ChangeTreeNode): CheckState => {
    if (!node.isDirectory) {
      const selection = selectionMap[node.path];
      const state: CheckState = !selection || selection.kind === "none"
        ? "unchecked"
        : selection.kind === "partial"
          ? "indeterminate"
          : "checked";
      result.set(node.path, state);
      return state;
    }
    let allChecked = node.children.length > 0;
    let anyNonUnchecked = false;
    for (const child of node.children) {
      const childState = visit(child);
      if (childState !== "checked") allChecked = false;
      if (childState !== "unchecked") anyNonUnchecked = true;
    }
    const state: CheckState = allChecked ? "checked" : anyNonUnchecked ? "indeterminate" : "unchecked";
    result.set(node.path, state);
    return state;
  };
  for (const root of roots) visit(root);
  return result;
}

export interface FlatChangeRow {
  node: ChangeTreeNode;
  depth: number;
  collapsed: boolean;
}

/**
 * Flattens visible change tree rows in pre-order, skipping descendants of `collapsedDirs`.
 */
export function flattenChangeTree(
  roots: ChangeTreeNode[],
  collapsedDirs: ReadonlySet<string>,
): FlatChangeRow[] {
  const rows: FlatChangeRow[] = [];
  const walk = (nodes: ChangeTreeNode[], depth: number) => {
    for (const node of nodes) {
      const collapsed = node.isDirectory && collapsedDirs.has(node.path);
      rows.push({ node, depth, collapsed });
      if (node.isDirectory && !collapsed) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(roots, 0);
  return rows;
}

export function commitFilesToChanges(files: CommitFileChange[]): FileChange[] {
  return files.map((file) => ({
    path: file.path,
    oldPath: file.oldPath,
    kind: file.status.startsWith("A") ? "added" : file.status.startsWith("D") ? "deleted" : file.status.startsWith("R") ? "renamed" : "modified",
    indexStatus: file.status,
    worktreeStatus: "",
    conflictCode: null,
  }));
}
