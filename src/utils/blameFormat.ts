import type { BlameLine } from "../types/ipc";
import { formatDate, formatDateTime } from "./time";

export interface BlameRowMeta {
  line: BlameLine;
  isGroupStart: boolean;
  ageBucket: number;
  label: string;
  tooltip: string;
}

export function compactAuthor(name: string, maxLen = 14): string {
  const trimmed = name.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

export function buildBlameMeta(lines: BlameLine[]): Map<number, BlameRowMeta> {
  const committedTimes = lines.filter((item) => !item.isUncommitted).map((item) => item.authorTime);
  const minTime = committedTimes.length ? Math.min(...committedTimes) : 0;
  const maxTime = committedTimes.length ? Math.max(...committedTimes) : 0;
  const span = maxTime - minTime;

  const map = new Map<number, BlameRowMeta>();
  let previousHash: string | null = null;
  for (const item of lines) {
    const isGroupStart = item.hash !== previousHash;
    previousHash = item.hash;
    const ageBucket = item.isUncommitted
      ? 0
      : span <= 0
        ? 5
        : 1 + Math.min(4, Math.floor(((item.authorTime - minTime) / span) * 4.999));
    const label = item.isUncommitted
      ? "Local"
      : `${formatDate(item.authorTime)}  ${compactAuthor(item.author)}`;
    const tooltip = item.isUncommitted
      ? "Uncommitted local change"
      : `${item.shortHash} · ${item.author} · ${formatDateTime(item.authorTime)}\n${item.summary}`;
    map.set(item.lineNumber, { line: item, isGroupStart, ageBucket, label, tooltip });
  }
  return map;
}
