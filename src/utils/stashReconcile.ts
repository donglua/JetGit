import type { StashDetail, StashEntry } from "../types/ipc";

/** Reconciles the currently inspected stash against a refreshed stash list by commit hash. */
export function reconcileSelectedStash(selected: StashDetail | null, stashes: StashEntry[]): StashDetail | null {
  if (!selected) return null;
  const match = stashes.find((item) => item.hash === selected.hash);
  if (!match) return null;
  if (match.index === selected.index && match.reference === selected.reference) return selected;
  return { ...selected, index: match.index, reference: match.reference };
}
