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
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = file.path.split("/").filter(Boolean);
    let parent = root;
    for (let i = 0; i < parts.length; i += 1) {
      const isLeaf = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let child = parent.children.find((node) => node.name === parts[i] && node.isDirectory !== isLeaf);
      if (!child) {
        child = isLeaf
          ? { name: parts[i], path, isDirectory: false, file, children: [] }
          : { name: parts[i], path, isDirectory: true, children: [] };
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
