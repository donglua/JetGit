import type { FileChangeKind, RepoStatus } from "../types/ipc";

export interface VcsIndex { files: Map<string, FileChangeKind>; dirs: Map<string, FileChangeKind> }
const PRIORITY: FileChangeKind[] = ["conflicted", "modified", "renamed", "added", "deleted", "untracked"];
const rank = (kind: FileChangeKind) => PRIORITY.indexOf(kind);

export function buildVcsIndex(status: RepoStatus | null): VcsIndex {
  const files = new Map<string, FileChangeKind>();
  const dirs = new Map<string, FileChangeKind>();
  if (!status) return { files, dirs };
  const entries: Array<[string, FileChangeKind]> = [
    ...status.conflicts.map((file): [string, FileChangeKind] => [file.path, "conflicted"]),
    ...status.changes.map((file): [string, FileChangeKind] => [file.path, file.kind]),
    ...status.untracked.map((file): [string, FileChangeKind] => [file.path, "untracked"]),
  ];
  for (const [path, kind] of entries) {
    if (!files.has(path)) files.set(path, kind);
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const dir = parts.slice(0, index).join("/");
      const previous = dirs.get(dir);
      if (!previous || rank(kind) < rank(previous)) dirs.set(dir, kind);
    }
  }
  return { files, dirs };
}

export function vcsTextClass(kind: FileChangeKind | undefined): string {
  switch (kind) {
    case "conflicted": return "text-vcs-conflict";
    case "added": return "text-vcs-added";
    case "untracked": return "text-vcs-untracked";
    case "deleted": return "text-vcs-deleted";
    case "modified":
    case "renamed": return "text-vcs-modified";
    default: return "";
  }
}
