import type { DirEntry } from "../types/ipc";

export interface FlatProjectRow {
  entry: DirEntry;
  depth: number;
  expanded: boolean;
}

/**
 * Flattens visible project tree rows in pre-order according to `expandedSet`.
 */
export function flattenProjectTree(
  directoryChildren: Record<string, DirEntry[]>,
  expandedSet: ReadonlySet<string>,
): FlatProjectRow[] {
  const rows: FlatProjectRow[] = [];
  const activeAncestors = new Set<string>();

  const walk = (entries: DirEntry[] | undefined, depth: number) => {
    if (!entries?.length) return;
    for (const entry of entries) {
      const expanded = entry.isDir && expandedSet.has(entry.relPath);
      rows.push({ entry, depth, expanded });
      if (expanded && !activeAncestors.has(entry.relPath)) {
        activeAncestors.add(entry.relPath);
        walk(directoryChildren[entry.relPath], depth + 1);
        activeAncestors.delete(entry.relPath);
      }
    }
  };

  walk(directoryChildren[""], 0);
  return rows;
}
