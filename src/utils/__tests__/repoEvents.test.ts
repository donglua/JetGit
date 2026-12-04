import { describe, expect, it } from "vitest";
import { shouldRefreshHistory } from "../repoEvents";

describe("shouldRefreshHistory", () => {
  it("refreshes when paths list is empty", () => {
    expect(shouldRefreshHistory([])).toBe(true);
  });

  it("ignores index-only and lock/message updates", () => {
    expect(shouldRefreshHistory([".git/index"])).toBe(false);
    expect(shouldRefreshHistory([".git/index.lock", ".git/COMMIT_EDITMSG"])).toBe(false);
    expect(shouldRefreshHistory([".git", "src/App.tsx"])).toBe(false);
  });

  it("refreshes when HEAD, refs, or merge/rebase metadata change", () => {
    expect(shouldRefreshHistory([".git/index", ".git/HEAD"])).toBe(true);
    expect(shouldRefreshHistory([".git/refs/heads/main"])).toBe(true);
    expect(shouldRefreshHistory([".git/packed-refs"])).toBe(true);
    expect(shouldRefreshHistory([".git/MERGE_HEAD"])).toBe(true);
  });
});
