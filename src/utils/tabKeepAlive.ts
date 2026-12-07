export const MAX_KEPT_ALIVE_TABS = 8;

/**
 * Reconciles the LRU list of kept-alive editor tabs against currently open tabs.
 * Drops closed tabs immediately, promotes the active tab to MRU position, and
 * evicts least-recently-used tabs beyond `limit`.
 */
export function reconcileKeptAliveTabs(
  current: string[],
  openTabIds: string[],
  activeTabId: string | null,
  limit = MAX_KEPT_ALIVE_TABS,
): { kept: string[]; evicted: string[] } {
  const openSet = new Set(openTabIds);
  const next: string[] = [];
  if (activeTabId && openSet.has(activeTabId)) next.push(activeTabId);
  for (const id of current) {
    if (id !== activeTabId && openSet.has(id)) next.push(id);
  }
  const kept = next.slice(0, Math.max(1, limit));
  const keptSet = new Set(kept);
  const evicted = current.filter((id) => !keptSet.has(id));
  return { kept, evicted };
}
