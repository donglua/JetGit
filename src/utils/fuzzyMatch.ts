function isSubsequence(target: string, query: string): boolean {
  let qi = 0;
  for (let ti = 0; ti < target.length && qi < query.length; ti += 1) {
    if (target[ti] === query[qi]) qi += 1;
  }
  return qi === query.length;
}

/** Lower score means better match; returns null when the path does not match. */
export function scorePathMatch(path: string, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const lower = path.toLowerCase();
  const slash = lower.lastIndexOf("/");
  const name = slash >= 0 ? lower.slice(slash + 1) : lower;

  if (name === q) return path.length;
  if (name.startsWith(q)) return 100 + path.length;
  const nameIdx = name.indexOf(q);
  if (nameIdx >= 0) return 200 + nameIdx * 2 + path.length;
  const pathIdx = lower.indexOf(q);
  if (pathIdx >= 0) return 400 + pathIdx + path.length;
  if (isSubsequence(name, q)) return 600 + name.length + path.length;
  if (isSubsequence(lower, q)) return 800 + path.length;
  return null;
}

export function fuzzyFilterFiles(paths: string[], query: string, limit = 60): string[] {
  const trimmed = query.trim();
  if (!trimmed) return paths.slice(0, limit);
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of paths) {
    const score = scorePathMatch(path, trimmed);
    if (score !== null) scored.push({ path, score });
  }
  scored.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((item) => item.path);
}
