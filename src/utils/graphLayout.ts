import type { CommitLogItem } from "../types/ipc";

export interface GraphEdge { fromLane: number; toLane: number; colorIndex: number; isMerge: boolean }
export interface GraphRow {
  hash: string;
  lane: number;
  colorIndex: number;
  hasIncoming: boolean;
  convergingLanes: number[];
  passingLanes: number[];
  edges: GraphEdge[];
}

/** Returns the minimum number of lanes needed to render a single graph row. */
export function getRowLaneCount(row: GraphRow): number {
  return Math.max(
    1,
    row.lane + 1,
    ...row.passingLanes.map((lane) => lane + 1),
    ...row.convergingLanes.map((lane) => lane + 1),
    ...row.edges.flatMap((edge) => [edge.fromLane + 1, edge.toLane + 1]),
  );
}

export function computeGraphLayout(commits: CommitLogItem[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const commit of commits) {
    const matching = lanes.reduce<number[]>((indices, hash, index) => {
      if (hash === commit.hash) indices.push(index);
      return indices;
    }, []);
    const hasIncoming = matching.length > 0;
    const convergingLanes = matching.slice(1);
    let lane = matching[0] ?? lanes.indexOf(null);
    if (lane < 0) lane = lanes.length;
    if (!hasIncoming && lane === lanes.length) lanes.push(null);
    for (const duplicate of convergingLanes) lanes[duplicate] = null;
    const passingLanes = lanes.flatMap((hash, index) => hash && index !== lane ? [index] : []);
    const edges: GraphEdge[] = [];
    commit.parents.forEach((parent, parentIndex) => {
      let target = lanes.indexOf(parent);
      if (parentIndex === 0) {
        if (target >= 0 && target !== lane) {
          edges.push({ fromLane: lane, toLane: target, colorIndex: target, isMerge: false });
          lanes[lane] = null;
        } else {
          target = lane;
          lanes[lane] = parent;
        }
      } else if (target < 0) {
        target = lanes.indexOf(null);
        if (target < 0) { target = lanes.length; lanes.push(null); }
        lanes[target] = parent;
      }
      if (!(parentIndex === 0 && edges.some((edge) => edge.toLane === target && edge.fromLane === lane))) {
        edges.push({ fromLane: lane, toLane: target, colorIndex: target, isMerge: parentIndex > 0 });
      }
    });
    if (commit.parents.length === 0) lanes[lane] = null;
    rows.push({ hash: commit.hash, lane, colorIndex: lane, hasIncoming, convergingLanes, passingLanes, edges });
  }
  return rows;
}
