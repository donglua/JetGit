import { appendGraphLayout, computeGraphLayout, createEmptyGraphLayout, getRowLaneCount } from "../graphLayout";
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

  it("appendGraphLayout matches full computeGraphLayout and preserves prior row object identity", () => {
    const sampleCommits: CommitLogItem[] = [
      commit("tip", ["a", "b"]),
      commit("a", ["c", "d"]),
      commit("b", ["c"]),
      commit("c", ["r"]),
      commit("d", ["r"]),
      commit("r", ["base"]),
      commit("base", []),
    ];

    const full = computeGraphLayout(sampleCommits);
    const empty = createEmptyGraphLayout();
    expect(empty).toEqual({ lanes: [], rows: [], maxLaneCount: 1, lastHash: null });

    const page1 = appendGraphLayout(empty, sampleCommits.slice(0, 2));
    const page2 = appendGraphLayout(page1, sampleCommits.slice(2, 5));
    const page3 = appendGraphLayout(page2, sampleCommits.slice(5));

    expect(page3.rows).toEqual(full);
    expect(page3.rows[0]).toBe(page1.rows[0]);
    expect(page3.rows[1]).toBe(page1.rows[1]);
    expect(page3.rows[2]).toBe(page2.rows[2]);
    expect(page3.rows[3]).toBe(page2.rows[3]);
    expect(page3.rows[4]).toBe(page2.rows[4]);
    expect(page3.lastHash).toBe("base");
    expect(page3.maxLaneCount).toBe(Math.max(...full.map(getRowLaneCount)));

    const unchanged = appendGraphLayout(page3, []);
    expect(unchanged).toBe(page3);
  });
});
