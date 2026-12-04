import { describe, expect, it } from "vitest";
import type { FileChange, RepoStatus } from "../../types/ipc";
import { buildVcsIndex, vcsTextClass } from "../vcsStatus";

const change = (path: string, kind: FileChange["kind"]): FileChange => ({ path, oldPath: null, kind, indexStatus: "", worktreeStatus: "", conflictCode: null });
const status = (partial: Partial<RepoStatus>): RepoStatus => ({
  isGitRepo: true, repoRoot: "/r", branch: "main", headOid: null, isUnbornHead: false, isDetached: false,
  upstream: null, ahead: 0, behind: 0, state: "normal", changes: [], untracked: [], conflicts: [], ...partial,
});

describe("buildVcsIndex", () => {
  it("returns empty maps for null status", () => {
    const index = buildVcsIndex(null);
    expect(index.files.size).toBe(0);
    expect(index.dirs.size).toBe(0);
  });
  it("indexes files and aggregates directories by priority", () => {
    const index = buildVcsIndex(status({
      changes: [change("src/a.ts", "modified")],
      untracked: [change("src/new/b.ts", "untracked"), change("docs/c.md", "untracked")],
      conflicts: [change("src/new/d.ts", "conflicted")],
    }));
    expect(index.files.get("src/a.ts")).toBe("modified");
    expect(index.files.get("src/new/d.ts")).toBe("conflicted");
    expect(index.dirs.get("src")).toBe("conflicted");
    expect(index.dirs.get("src/new")).toBe("conflicted");
    expect(index.dirs.get("docs")).toBe("untracked");
  });
  it("prefers modified over untracked in a directory", () => {
    const index = buildVcsIndex(status({ changes: [change("x/a", "modified")], untracked: [change("x/b", "untracked")] }));
    expect(index.dirs.get("x")).toBe("modified");
  });
});
describe("vcsTextClass", () => {
  it("maps kinds to token classes", () => {
    expect(vcsTextClass("conflicted")).toBe("text-vcs-conflict");
    expect(vcsTextClass("renamed")).toBe("text-vcs-modified");
    expect(vcsTextClass(undefined)).toBe("");
  });
});
