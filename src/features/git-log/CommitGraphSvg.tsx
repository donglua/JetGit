import type { GraphRow } from "../../utils/graphLayout";

const colors = ["var(--graph-1)", "var(--graph-2)", "var(--graph-3)", "var(--graph-4)", "var(--graph-5)", "var(--graph-6)"];
export default function CommitGraphSvg({ row, laneCount }: { row: GraphRow; laneCount: number }) {
  const x = (lane: number) => 10 + lane * 14;
  const width = Math.max(28, 20 + laneCount * 14);
  return <svg width={width} height={36} className="shrink-0 overflow-visible" aria-hidden="true">
    {row.passingLanes.map((lane) => <line key={`pass-${lane}`} x1={x(lane)} y1={0} x2={x(lane)} y2={36} stroke={colors[lane % colors.length]} strokeWidth={1.5} />)}
    {row.edges.map((edge, index) => edge.fromLane === edge.toLane
      ? <line key={index} x1={x(edge.fromLane)} y1={0} x2={x(edge.toLane)} y2={36} stroke={colors[edge.colorIndex % colors.length]} strokeWidth={1.5} />
      : <path key={index} d={`M ${x(edge.fromLane)} 0 C ${x(edge.fromLane)} 22, ${x(edge.toLane)} 14, ${x(edge.toLane)} 36`} fill="none" stroke={colors[edge.colorIndex % colors.length]} strokeWidth={1.5} />)}
    <circle cx={x(row.lane)} cy={18} r={4} fill="var(--surface-panel)" stroke={colors[row.colorIndex % colors.length]} strokeWidth={2} />
  </svg>;
}
