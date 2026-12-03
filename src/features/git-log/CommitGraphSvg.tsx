import type { GraphRow } from "../../utils/graphLayout";

const colors = ["#548AF7", "#57965C", "#C77D55", "#AA6FD3", "#4FA8A8", "#D3A64F"];
export default function CommitGraphSvg({ row, laneCount }: { row: GraphRow; laneCount: number }) {
  const x = (lane: number) => 10 + lane * 14;
  const width = Math.max(28, 20 + laneCount * 14);
  return <svg width={width} height={32} className="shrink-0 overflow-visible" aria-hidden="true">
    {row.passingLanes.map((lane) => <line key={`pass-${lane}`} x1={x(lane)} y1={0} x2={x(lane)} y2={32} stroke={colors[lane % colors.length]} strokeWidth={1.5} />)}
    {row.edges.map((edge, index) => edge.fromLane === edge.toLane
      ? <line key={index} x1={x(edge.fromLane)} y1={0} x2={x(edge.toLane)} y2={32} stroke={colors[edge.colorIndex % colors.length]} strokeWidth={1.5} />
      : <path key={index} d={`M ${x(edge.fromLane)} 0 C ${x(edge.fromLane)} 20, ${x(edge.toLane)} 12, ${x(edge.toLane)} 32`} fill="none" stroke={colors[edge.colorIndex % colors.length]} strokeWidth={1.5} />)}
    <circle cx={x(row.lane)} cy={16} r={4} fill="#2B2D30" stroke={colors[row.colorIndex % colors.length]} strokeWidth={2} />
  </svg>;
}
