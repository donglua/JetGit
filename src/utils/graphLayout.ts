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
  laneCount: number;
}

export interface GraphLayoutState {
  lanes: (string | null)[];
  rows: GraphRow[];
  maxLaneCount: number;
  lastHash: string | null;
}

/** Returns the minimum number of lanes needed to render a single graph row. */
export function getRowLaneCount(row: GraphRow): number {
  let max = Math.max(1, row.lane + 1);
  for (let i = 0; i < row.passingLanes.length; i += 1) {
    const count = row.passingLanes[i]! + 1;
    if (count > max) max = count;
  }
  for (let i = 0; i < row.convergingLanes.length; i += 1) {
    const count = row.convergingLanes[i]! + 1;
    if (count > max) max = count;
  }
  for (let i = 0; i < row.edges.length; i += 1) {
    const edge = row.edges[i]!;
    if (edge.fromLane + 1 > max) max = edge.fromLane + 1;
    if (edge.toLane + 1 > max) max = edge.toLane + 1;
  }
  return max;
}

/** Creates an empty incremental graph layout state. */
export function createEmptyGraphLayout(): GraphLayoutState {
  return { lanes: [], rows: [], maxLaneCount: 1, lastHash: null };
}

/** Appends new commits to an existing graph layout without mutating or recreating prior rows. */
export function appendGraphLayout(
  prev: GraphLayoutState,
  newCommits: CommitLogItem[],
): GraphLayoutState {
  if (newCommits.length === 0) return prev;

  const lanes = prev.lanes.slice();
  const rows = prev.rows.slice();
  let maxLaneCount = prev.maxLaneCount;
  let lastHash = prev.lastHash;

  for (const commit of newCommits) {
    const matching: number[] = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (lanes[i] === commit.hash) matching.push(i);
    }
    const hasIncoming = matching.length > 0;
    const convergingLanes = matching.slice(1);
    let lane = matching[0] ?? lanes.indexOf(null);
    if (lane < 0) lane = lanes.length;
    if (!hasIncoming && lane === lanes.length) lanes.push(null);
    for (const duplicate of convergingLanes) lanes[duplicate] = null;

    const passingLanes: number[] = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (lanes[i] && i !== lane) passingLanes.push(i);
    }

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

    const row: GraphRow = {
      hash: commit.hash,
      lane,
      colorIndex: lane,
      hasIncoming,
      convergingLanes,
      passingLanes,
      edges,
      laneCount: 1,
    };
    row.laneCount = getRowLaneCount(row);
    if (row.laneCount > maxLaneCount) maxLaneCount = row.laneCount;
    rows.push(row);
    lastHash = commit.hash;
  }

  return { lanes, rows, maxLaneCount, lastHash };
}

export function computeGraphLayout(commits: CommitLogItem[]): GraphRow[] {
  return appendGraphLayout(createEmptyGraphLayout(), commits).rows;
}
