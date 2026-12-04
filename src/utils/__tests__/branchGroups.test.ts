import { describe, expect, it } from "vitest";
import type { BranchInfo } from "../../types/ipc";
import { groupBranches, isNotFullyMergedError, localNameForRemote, validateBranchName } from "../branchGroups";

const branch = (name: string, extra: Partial<BranchInfo> = {}): BranchInfo => ({ name, isCurrent: false, isRemote: false, upstream: null, ahead: 0, behind: 0, lastCommitSubject: "", ...extra });

describe("groupBranches", () => {
  const branches = [branch("zeta"), branch("main", { isCurrent: true }), branch("alpha"), branch("origin/main", { isRemote: true }), branch("origin/dev", { isRemote: true })];
  it("puts the current branch first, then sorts by name", () => {
    const groups = groupBranches(branches, "");
    expect(groups.local.map((b) => b.name)).toEqual(["main", "alpha", "zeta"]);
    expect(groups.remote.map((b) => b.name)).toEqual(["origin/dev", "origin/main"]);
  });
  it("filters case-insensitively", () => {
    const groups = groupBranches(branches, " MAI ");
    expect(groups.local.map((b) => b.name)).toEqual(["main"]);
    expect(groups.remote.map((b) => b.name)).toEqual(["origin/main"]);
  });
});
describe("validateBranchName", () => {
  it.each(["feature/login", "fix-123", "release_1.2"])("accepts %s", (name) => expect(validateBranchName(name)).toBeNull());
  it.each(["has space", "a..b", "-start", "end/", "x.lock", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b", "end.", "/start", "a//b", "@"])("rejects %s", (name) => expect(validateBranchName(name)).not.toBeNull());
});
describe("helpers", () => {
  it("detects not-fully-merged errors", () => {
    expect(isNotFullyMergedError({ message: "Git command failed", stderr: "error: the branch 'x' is not fully merged." })).toBe(true);
    expect(isNotFullyMergedError({ message: "other" })).toBe(false);
  });
  it("derives local names from remote branches", () => {
    expect(localNameForRemote("origin/feature/x")).toBe("feature/x");
    expect(localNameForRemote("main")).toBe("main");
  });
});
