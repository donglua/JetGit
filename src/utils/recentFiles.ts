import type { WorkbenchTab, WorkbenchTabType } from "../stores/editorStore";
import { scorePathMatch } from "./fuzzyMatch";
import { parentHint } from "./paths";

export const MAX_RECENT_FILES = 30;
export type RecentFileTabType = Exclude<WorkbenchTabType, "merge">;

export interface RecentFileEntry {
  id: string;
  repoPath: string;
  type: RecentFileTabType;
  path: string;
  title: string;
  oldPath?: string | null;
  commitHash?: string;
  stashRef?: string;
  baseRef?: string;
  targetRef?: string;
}

/**
 * Converts a live workbench tab into a recent-files entry, dropping live-only
 * `merge` tabs and volatile editor fields (`mtimeMs`, `revealLine`).
 */
export function toRecentFileEntry(tab: WorkbenchTab): RecentFileEntry | null {
  if (tab.type === "merge") return null;
  const entry: RecentFileEntry = {
    id: tab.id,
    repoPath: tab.repoPath,
    type: tab.type,
    path: tab.path,
    title: tab.title,
  };
  if (tab.oldPath !== undefined) entry.oldPath = tab.oldPath;
  if (tab.commitHash !== undefined) entry.commitHash = tab.commitHash;
  if (tab.stashRef !== undefined) entry.stashRef = tab.stashRef;
  if (tab.baseRef !== undefined) entry.baseRef = tab.baseRef;
  if (tab.targetRef !== undefined) entry.targetRef = tab.targetRef;
  return entry;
}

/**
 * Promotes `tab` to the front of the MRU list, deduplicating by `id` and
 * capping the list at `limit`.
 */
export function recordRecentFile(
  list: RecentFileEntry[],
  tab: WorkbenchTab,
  limit = MAX_RECENT_FILES,
): RecentFileEntry[] {
  const entry = toRecentFileEntry(tab);
  if (!entry) return list;
  const rest = list.filter((item) => item.id !== entry.id);
  return [entry, ...rest].slice(0, limit);
}

/**
 * Removes an entry by `id`, returning the original array reference if absent.
 */
export function removeRecentFile(list: RecentFileEntry[], id: string): RecentFileEntry[] {
  const next = list.filter((item) => item.id !== id);
  return next.length === list.length ? list : next;
}

/**
 * Filters recent entries by `query` against both path and title. Empty queries
 * preserve MRU order; non-empty queries rank by match quality with MRU index
 * as tie-breaker.
 */
export function filterRecentFiles(list: RecentFileEntry[], query: string): RecentFileEntry[] {
  const trimmed = query.trim();
  if (!trimmed) return list;
  const scored: Array<{ entry: RecentFileEntry; score: number; index: number }> = [];
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index];
    const pathScore = scorePathMatch(entry.path, trimmed);
    const titleScore = entry.title !== entry.path ? scorePathMatch(entry.title, trimmed) : null;
    const score = pathScore !== null && titleScore !== null
      ? Math.min(pathScore, titleScore)
      : (pathScore ?? titleScore);
    if (score !== null) scored.push({ entry, score, index });
  }
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.map((item) => item.entry);
}

/**
 * Picks the initial highlighted row when opening Recent Files or changing the
 * filter: highlights index 1 (previous file) when the query is empty and index
 * 0 is the currently active tab.
 */
export function initialRecentSelection(
  items: readonly { id: string }[],
  activeTabId: string | null,
  query: string,
): number {
  if (!items.length) return -1;
  if (query.trim()) return 0;
  if (items.length >= 2 && activeTabId !== null && items[0].id === activeTabId) return 1;
  return 0;
}

/**
 * Moves the highlighted index by `delta` with wrap-around.
 */
export function cycleRecentSelection(current: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return -1;
  const base = current < 0 || current >= count ? 0 : current;
  return (base + delta + count) % count;
}

/**
 * Formats secondary badge and parent-directory hint for a recent entry row.
 */
export function recentEntryMeta(entry: RecentFileEntry): { badge: string | null; location: string } {
  const location = entry.type === "compare" || !entry.path.includes("/") ? "" : parentHint(entry.path);
  switch (entry.type) {
    case "source":
      return { badge: null, location };
    case "working-diff":
      return { badge: "Diff", location };
    case "commit-diff":
      return { badge: entry.commitHash ? entry.commitHash.slice(0, 7) : "Commit", location };
    case "stash-diff":
      return { badge: entry.stashRef ?? "Stash", location };
    case "range-diff":
      return {
        badge: entry.baseRef && entry.targetRef ? `${entry.baseRef}..${entry.targetRef}` : "Range",
        location,
      };
    case "compare":
      return { badge: "Compare", location: "" };
  }
}
