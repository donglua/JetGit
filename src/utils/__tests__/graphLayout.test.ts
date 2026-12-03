import { computeGraphLayout } from "../graphLayout";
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
});
