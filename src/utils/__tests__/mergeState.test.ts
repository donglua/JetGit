import { assembleResolvedText, countRemainingConflicts, createMergeState, resolveConflict } from "../mergeState";
import type { MergeConflictData } from "../../types/ipc";

const data: MergeConflictData = {
  path: "a.txt", base: "a\n", ours: "ours\n", theirs: "theirs\n",
  regions: [
    { resolved: { text: "before\n" } },
    { conflict: { id: 0, base: "a\n", ours: "ours\n", theirs: "theirs\n", oursStartLine: 1, oursEndLine: 2, theirsStartLine: 1, theirsEndLine: 2 } },
    { resolved: { text: "after\n" } },
  ],
};

describe("mergeState", () => {
  it.each([
    ["ours", "before\nours\nafter\n"],
    ["theirs", "before\ntheirs\nafter\n"],
    ["both", "before\nours\ntheirs\nafter\n"],
    ["dismissed", "before\nafter\n"],
  ] as const)("resolves %s", (choice, expected) => {
    const initial = createMergeState(data);
    expect(countRemainingConflicts(initial)).toBe(1);
    const resolved = resolveConflict(initial, 0, choice);
    expect(countRemainingConflicts(resolved)).toBe(0);
    expect(assembleResolvedText(resolved)).toBe(expected);
  });
});
