import { computeGraphLayout, getRowLaneCount } from "../graphLayout";
import type { CommitLogItem } from "../../types/ipc";

const commit = (hash: string, parents: string[]): CommitLogItem => ({
  hash, shortHash: hash, parents, authorName: "A", authorEmail: "a@b.c", timestamp: 1, refs: [], subject: hash,
});

describe("graphLayout", () => {
  it("keeps linear history and root on lane zero", () => {
    const rows = computeGraphLayout([commit("c", ["b"]), commit("b", ["a"]), commit("a", [])]);
    expect(rows.map((row) => row.lane)).toEqual([0, 0, 0]);
    expect(rows[2].edges).toEqual([]);
    expect(rows[2].passingLanes).toEqual([]);
  });

  it("opens a second lane for a merge parent and reuses existing lanes", () => {
    const rows = computeGraphLayout([
      commit("m", ["a", "b"]), commit("b", ["r"]), commit("a", ["r"]), commit("r", []),
    ]);
    expect(rows[0].lane).toBe(0);
    expect(rows[0].edges.map((edge) => edge.toLane)).toEqual([0, 1]);
    expect(rows[1].lane).toBe(1);
    expect(rows[2].lane).toBe(0);
    expect(rows[3].lane).toBe(1);
    expect(rows[3].edges).toEqual([]);
  });

  it("tracks incoming lines and per-row lane counts", () => {
    const rows = computeGraphLayout([
      commit("tip", ["a", "b"]),
      commit("a", ["r"]),
      commit("b", ["r"]),
      commit("r", ["base"]),
      commit("base", []),
    ]);
    expect(rows[0].hasIncoming).toBe(false);
    expect(rows[1].hasIncoming).toBe(true);
    expect(rows[2].edges).toEqual([{ fromLane: 1, toLane: 0, colorIndex: 0, isMerge: false }]);
    expect(rows[3].lane).toBe(0);
    expect(rows[3].passingLanes).toEqual([]);
    expect(rows.map(getRowLaneCount)).toEqual([2, 2, 2, 1, 1]);
  });
});
