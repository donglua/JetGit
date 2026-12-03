import { reconcileSelectionAfterEdit, toggleHunkSelection, toggleLineSelection } from "../diffSelection";
import type { FileDiff } from "../../types/ipc";

const diff = (hunks: number[][]): FileDiff => ({
  path: "a.txt", oldPath: null, kind: "text", baseContent: "", modifiedContent: "",
  baseImageUrl: null, modifiedImageUrl: null, baseSize: 0, modifiedSize: 0,
  modifiedMtimeMs: null, isReadOnly: false,
  hunks: hunks.map((indices, id) => ({ id, oldStart: 1, oldCount: 1, newStart: 1, newCount: 1,
    lines: indices.map((lineIndex) => ({ lineIndex, tag: "insert", oldLine: null, newLine: lineIndex + 1, text: `line ${lineIndex}\n` })) })),
});

describe("diffSelection", () => {
  it("toggles hunks between none, partial and full", () => {
    const value = diff([[1, 2], [5]]);
    const first = toggleHunkSelection(value, { kind: "none" }, 0);
    expect(first).toEqual({ kind: "partial", selectedLineIndices: [1, 2] });
    expect(toggleHunkSelection(value, first, 1)).toEqual({ kind: "full" });
    expect(toggleHunkSelection(value, { kind: "full" }, 0)).toEqual({ kind: "partial", selectedLineIndices: [5] });
    expect(toggleHunkSelection(value, first, 0)).toEqual({ kind: "none" });
  });

  it("toggles individual lines", () => {
    const value = diff([[1, 2]]);
    expect(toggleLineSelection(value, { kind: "none" }, 2)).toEqual({ kind: "partial", selectedLineIndices: [2] });
    expect(toggleLineSelection(value, { kind: "full" }, 2)).toEqual({ kind: "partial", selectedLineIndices: [1] });
  });

  it("keeps unchanged hunk selection after another hunk changes", () => {
    const oldDiff = diff([[1], [2]]);
    const newDiff = diff([[1], [3]]);
    newDiff.hunks[0].lines[0].text = "line 1\n";
    newDiff.hunks[1].lines[0].text = "new line\n";
    expect(reconcileSelectionAfterEdit(oldDiff, newDiff, { kind: "partial", selectedLineIndices: [1] })).toEqual({ kind: "partial", selectedLineIndices: [1] });
    oldDiff.hunks[0].lines[0].text = "same\n";
    newDiff.hunks[0].lines[0].text = "same\n";
    expect(reconcileSelectionAfterEdit(oldDiff, newDiff, { kind: "partial", selectedLineIndices: [1] })).toEqual({ kind: "partial", selectedLineIndices: [1] });
  });
});
