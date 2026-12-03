import type { FileDiff } from "../types/ipc";

export type FileSelectionState =
  | { kind: "none" }
  | { kind: "full" }
  | { kind: "partial"; selectedLineIndices: number[] };

const changedIndices = (diff: FileDiff) => diff.hunks.flatMap((hunk) =>
  hunk.lines.filter((line) => line.tag !== "equal").map((line) => line.lineIndex));
const selectedSet = (diff: FileDiff, state: FileSelectionState) => new Set(
  state.kind === "full" ? changedIndices(diff) : state.kind === "partial" ? state.selectedLineIndices : [],
);
const makeState = (diff: FileDiff, selected: Set<number>): FileSelectionState => {
  const all = changedIndices(diff);
  const valid = all.filter((index) => selected.has(index));
  if (valid.length === 0) return { kind: "none" };
  if (valid.length === all.length) return { kind: "full" };
  return { kind: "partial", selectedLineIndices: valid };
};

export function toggleHunkSelection(diff: FileDiff, current: FileSelectionState, hunkId: number): FileSelectionState {
  const hunk = diff.hunks.find((item) => item.id === hunkId);
  if (!hunk) return current;
  const indices = hunk.lines.filter((line) => line.tag !== "equal").map((line) => line.lineIndex);
  const selected = selectedSet(diff, current);
  const shouldSelect = !indices.every((index) => selected.has(index));
  indices.forEach((index) => shouldSelect ? selected.add(index) : selected.delete(index));
  return makeState(diff, selected);
}

export function toggleLineSelection(diff: FileDiff, current: FileSelectionState, lineIndex: number): FileSelectionState {
  if (!changedIndices(diff).includes(lineIndex)) return current;
  const selected = selectedSet(diff, current);
  if (selected.has(lineIndex)) selected.delete(lineIndex); else selected.add(lineIndex);
  return makeState(diff, selected);
}

function selectionKeys(diff: FileDiff, indices: Set<number>): Set<string> {
  const occurrences = new Map<string, number>();
  const keys = new Set<string>();
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.tag === "equal") continue;
      const base = `${line.tag}\u0000${line.text}`;
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      if (indices.has(line.lineIndex)) keys.add(`${base}\u0000${occurrence}`);
    }
  }
  return keys;
}

export function reconcileSelectionAfterEdit(
  oldDiff: FileDiff,
  newDiff: FileDiff,
  current: FileSelectionState,
): FileSelectionState {
  if (current.kind === "none") return { kind: "none" };
  if (current.kind === "full") return changedIndices(newDiff).length ? { kind: "full" } : { kind: "none" };
  const keys = selectionKeys(oldDiff, new Set(current.selectedLineIndices));
  const occurrences = new Map<string, number>();
  const selected = new Set<number>();
  for (const hunk of newDiff.hunks) {
    for (const line of hunk.lines) {
      if (line.tag === "equal") continue;
      const base = `${line.tag}\u0000${line.text}`;
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      if (keys.has(`${base}\u0000${occurrence}`)) selected.add(line.lineIndex);
    }
  }
  return makeState(newDiff, selected);
}
