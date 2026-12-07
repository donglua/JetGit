export interface PreparedFileEntry {
  path: string;
  lower: string;
  nameStart: number;
}

function isSubsequence(target: string, query: string, start = 0): boolean {
  let qi = 0;
  for (let ti = start; ti < target.length && qi < query.length; ti += 1) {
    if (target[ti] === query[qi]) qi += 1;
  }
  return qi === query.length;
}

function scoreNormalizedPath(path: string, lower: string, nameStart: number, q: string): number | null {
  if (!q) return 0;
  const nameLen = lower.length - nameStart;

  if (nameLen === q.length && lower.startsWith(q, nameStart)) return path.length;
  if (lower.startsWith(q, nameStart)) return 100 + path.length;
  const foundNameIdx = lower.indexOf(q, nameStart);
  if (foundNameIdx >= 0) return 200 + (foundNameIdx - nameStart) * 2 + path.length;
  const pathIdx = lower.indexOf(q);
  if (pathIdx >= 0) return 400 + pathIdx + path.length;
  if (isSubsequence(lower, q, nameStart)) return 600 + nameLen + path.length;
  if (isSubsequence(lower, q, 0)) return 800 + path.length;
  return null;
}

export function prepareFuzzyFiles(paths: string[]): PreparedFileEntry[] {
  return paths.map((path) => {
    const lower = path.toLowerCase();
    const lastSlash = lower.lastIndexOf("/");
    return {
      path,
      lower,
      nameStart: lastSlash >= 0 ? lastSlash + 1 : 0,
    };
  });
}

/** Lower score means better match; returns null when the path does not match. */
export function scorePathMatch(path: string, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const lower = path.toLowerCase();
  const slash = lower.lastIndexOf("/");
  const nameStart = slash >= 0 ? slash + 1 : 0;
  return scoreNormalizedPath(path, lower, nameStart, q);
}

export function fuzzyFilterPrepared(entries: PreparedFileEntry[], query: string, limit = 60): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries.slice(0, limit).map((entry) => entry.path);
  const scored: Array<{ path: string; lower: string; score: number }> = [];
  for (const entry of entries) {
    const score = scoreNormalizedPath(entry.path, entry.lower, entry.nameStart, q);
    if (score !== null) scored.push({ path: entry.path, lower: entry.lower, score });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return scored.slice(0, limit).map((item) => item.path);
}

export function fuzzyFilterFiles(paths: string[], query: string, limit = 60): string[] {
  if (!query.trim()) return paths.slice(0, limit);
  return fuzzyFilterPrepared(prepareFuzzyFiles(paths), query, limit);
}
