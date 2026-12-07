import { memo } from "react";
import { getRowLaneCount, type GraphRow } from "../../utils/graphLayout";

const colors = ["var(--graph-1)", "var(--graph-2)", "var(--graph-3)", "var(--graph-4)", "var(--graph-5)", "var(--graph-6)"];
const ROW_HEIGHT = 36;
const MID_Y = ROW_HEIGHT / 2;

const CommitGraphSvg = memo(function CommitGraphSvg({
  row,
  laneCount,
  laneStep = 11,
}: {
  row: GraphRow;
  laneCount?: number;
  laneStep?: number;
}) {
  const activeLanes = laneCount ?? row.laneCount ?? getRowLaneCount(row);
  const compact = laneStep <= 9;
  const padX = compact ? 8 : 10;
  const radius = compact ? 3 : 3.5;
  const nodeStroke = compact ? 1.5 : 1.75;
  const x = (lane: number) => padX + lane * laneStep;
  const width = Math.max(padX * 2, padX * 2 + (activeLanes - 1) * laneStep);
  const strokeFor = (colorIndex: number) => colors[colorIndex % colors.length];

  return (
    <svg width={width} height={ROW_HEIGHT} className="shrink-0" aria-hidden="true">
      {row.passingLanes.map((lane) => (
        <line key={`pass-${lane}`} x1={x(lane)} y1={0} x2={x(lane)} y2={ROW_HEIGHT} stroke={strokeFor(lane)} strokeWidth={1.5} />
      ))}
      {row.hasIncoming && (
        <line x1={x(row.lane)} y1={0} x2={x(row.lane)} y2={MID_Y} stroke={strokeFor(row.colorIndex)} strokeWidth={1.5} />
      )}
      {row.convergingLanes.map((lane) => (
        <path
          key={`conv-${lane}`}
          d={`M ${x(lane)} 0 C ${x(lane)} 11, ${x(row.lane)} 7, ${x(row.lane)} ${MID_Y}`}
          fill="none"
          stroke={strokeFor(lane)}
          strokeWidth={1.5}
        />
      ))}
      {row.edges.map((edge, index) => (
        edge.fromLane === edge.toLane
          ? <line key={index} x1={x(edge.fromLane)} y1={MID_Y} x2={x(edge.toLane)} y2={ROW_HEIGHT} stroke={strokeFor(edge.colorIndex)} strokeWidth={1.5} />
          : <path key={index} d={`M ${x(edge.fromLane)} ${MID_Y} C ${x(edge.fromLane)} 29, ${x(edge.toLane)} 25, ${x(edge.toLane)} ${ROW_HEIGHT}`} fill="none" stroke={strokeFor(edge.colorIndex)} strokeWidth={1.5} />
      ))}
      <circle cx={x(row.lane)} cy={MID_Y} r={radius} fill="var(--surface-panel)" stroke={strokeFor(row.colorIndex)} strokeWidth={nodeStroke} />
    </svg>
  );
});

export default CommitGraphSvg;
