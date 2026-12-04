import { describe, expect, it } from "vitest";
import type { StashDetail, StashEntry } from "../../types/ipc";
import { reconcileSelectedStash } from "../stashReconcile";

const entry = (index: number, hash: string): StashEntry => ({
  index,
  reference: `stash@{${index}}`,
  hash,
  branch: "main",
  message: `msg ${hash}`,
  timestamp: 1700000000 + index,
});

const detail = (index: number, hash: string): StashDetail => ({
  index,
  reference: `stash@{${index}}`,
  hash,
  message: `msg ${hash}`,
  timestamp: 1700000000 + index,
  files: [{ path: "a.txt", oldPath: null, status: "M" }],
});

describe("reconcileSelectedStash", () => {
  it("returns null when nothing is selected or the selected hash was popped/dropped", () => {
    expect(reconcileSelectedStash(null, [entry(0, "aaa")])).toBeNull();
    expect(reconcileSelectedStash(detail(0, "old"), [entry(0, "new")])).toBeNull();
  });

  it("updates index and reference when a newer stash shifts the selected stash down", () => {
    const selected = detail(0, "aaa");
    const updated = reconcileSelectedStash(selected, [entry(0, "bbb"), entry(1, "aaa")]);
    expect(updated).toEqual({
      ...selected,
      index: 1,
      reference: "stash@{1}",
    });
  });

  it("preserves the same reference when index and reference are unchanged", () => {
    const selected = detail(0, "aaa");
    expect(reconcileSelectedStash(selected, [entry(0, "aaa")])).toBe(selected);
  });
});
