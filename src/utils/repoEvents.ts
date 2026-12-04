/**
 * Returns true when a `repo:changed` git event may have altered commits, refs,
 * branches, tags, or stashes (as opposed to index-only staging updates).
 */
export function shouldRefreshHistory(paths: string[]): boolean {
  if (paths.length === 0) return true;
  return paths.some((rawPath) => {
    const normalized = rawPath.replace(/\\/g, "/");
    if (normalized === ".git" || !normalized.startsWith(".git/")) return false;
    const rel = normalized.slice(".git/".length);
    return rel !== "index"
      && !rel.endsWith(".lock")
      && rel !== "COMMIT_EDITMSG"
      && rel !== "MERGE_MSG"
      && rel !== "SQUASH_MSG"
      && rel !== "gc.pid";
  });
}
