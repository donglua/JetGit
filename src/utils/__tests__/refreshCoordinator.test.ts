import { describe, expect, it } from "vitest";
import { RefreshCoordinator, resolveAffectedDirs } from "../refreshCoordinator";

describe("resolveAffectedDirs", () => {
  it("returns only expanded ancestor dirs affected by changed paths", () => {
    expect(resolveAffectedDirs(["src/a/foo.ts", "README.md"], ["src", "src/a", "docs"])).toEqual(["", "src/a"]);
  });

  it("falls back to all expanded dirs deduplicated when eventPaths is empty", () => {
    expect(resolveAffectedDirs([], ["src", "docs", "", "src"])).toEqual(["", "src", "docs"]);
  });

  it("normalizes backslashes, strips trailing slashes, and deduplicates output", () => {
    expect(
      resolveAffectedDirs(["src\\a\\foo.ts", "src\\a\\bar.ts", "docs/"], ["docs", "src", "src/a", "src/a"]),
    ).toEqual(["", "src/a"]);
  });

  it("ignores .git metadata paths so root is not falsely refreshed", () => {
    expect(resolveAffectedDirs([".git", ".git/HEAD", ".git\\index"], ["src"])).toEqual([]);
  });
});

describe("RefreshCoordinator", () => {
  it("coalesces overlapping refreshes into one follow-up pass using the latest task", async () => {
    const coord = new RefreshCoordinator();
    const executed: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const p1 = coord.runCoalesced("/repo", "status", async () => {
      executed.push("t1:start");
      await firstGate;
      executed.push("t1:end");
    });
    const p2 = coord.runCoalesced("/repo", "status", async () => {
      executed.push("t2");
    });
    const p3 = coord.runCoalesced("/repo", "status", async () => {
      executed.push("t3");
    });

    releaseFirst();
    await Promise.all([p1, p2, p3]);
    expect(executed).toEqual(["t1:start", "t1:end", "t3"]);
  });

  it("resolves p2 only after the follow-up pass finishes", async () => {
    const coord = new RefreshCoordinator();
    let releaseFirst!: () => void;
    let releaseFollowUp!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const followUpGate = new Promise<void>((r) => {
      releaseFollowUp = r;
    });
    let followUpFinished = false;
    let p2ResolvedAfterFollowUp = false;

    const p1 = coord.runCoalesced("/repo", "status", async () => {
      await firstGate;
    });
    const p2 = coord
      .runCoalesced("/repo", "status", async () => {
        await followUpGate;
        followUpFinished = true;
      })
      .then(() => {
        p2ResolvedAfterFollowUp = followUpFinished;
      });

    releaseFirst();
    // Yield a microtask tick; p2 must still be waiting on followUpGate
    await Promise.resolve();
    expect(followUpFinished).toBe(false);
    expect(p2ResolvedAfterFollowUp).toBe(false);

    releaseFollowUp();
    await Promise.all([p1, p2]);
    expect(followUpFinished).toBe(true);
    expect(p2ResolvedAfterFollowUp).toBe(true);
  });

  it("isolates scopes/repos and cleans up after task errors", async () => {
    const coord = new RefreshCoordinator();
    const order: string[] = [];

    await expect(
      coord.runCoalesced("/repo", "status", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    await Promise.all([
      coord.runCoalesced("/repo", "status", async () => {
        order.push("status");
      }),
      coord.runCoalesced("/repo", "branches", async () => {
        order.push("branches");
      }),
      coord.runCoalesced("/other", "status", async () => {
        order.push("other");
      }),
    ]);

    expect(order).toEqual(["status", "branches", "other"]);
  });

  it("suppresses matching self-mutation echo within ttl but passes unrelated paths", () => {
    const coord = new RefreshCoordinator();
    coord.markSelfMutation("/repo", ["status"], ["src/a.ts"], 400);
    expect(coord.shouldSuppressWatcher("/repo", "status", ["src/a.ts"])).toBe(true);
    expect(coord.shouldSuppressWatcher("/repo", "status", ["src/b.ts"])).toBe(false);
    expect(coord.shouldSuppressWatcher("/repo", "status", [])).toBe(false);
  });

  it("suppresses any watcher event when paths is undefined and expires after ttl", () => {
    const coord = new RefreshCoordinator();
    const start = Date.now();
    coord.markSelfMutation("/repo", ["status", "branches"], undefined, 400);

    expect(coord.shouldSuppressWatcher("/repo", "status", [], start + 100)).toBe(true);
    expect(coord.shouldSuppressWatcher("/repo", "branches", ["any/file.ts"], start + 400)).toBe(true);
    expect(coord.shouldSuppressWatcher("/repo", "status", ["any/file.ts"], start + 401)).toBe(false);
    // Once expired, entry is deleted and stays false
    expect(coord.shouldSuppressWatcher("/repo", "status", ["any/file.ts"], start + 100)).toBe(false);
  });

  it("merges path-scoped self-mutations and preserves wildcard null until expired", () => {
    const coord = new RefreshCoordinator();
    coord.markSelfMutation("/repo", ["status"], ["src\\a.ts"], 400);
    coord.markSelfMutation("/repo", ["status"], ["src/b.ts"], 400);

    expect(coord.shouldSuppressWatcher("/repo", "status", ["src/a.ts", "src\\b.ts"])).toBe(true);
    expect(coord.shouldSuppressWatcher("/repo", "status", ["src/a.ts", "src/c.ts"])).toBe(false);

    // Wildcard overrides path list
    coord.markSelfMutation("/repo", ["status"], undefined, 400);
    // Subsequent path-scoped call keeps wildcard null while unexpired
    coord.markSelfMutation("/repo", ["status"], ["src/d.ts"], 400);
    expect(coord.shouldSuppressWatcher("/repo", "status", ["src/unrelated.ts"])).toBe(true);
  });

  it("reset clears matching repoPath or all entries", async () => {
    const coord = new RefreshCoordinator();
    coord.markSelfMutation("/repo", ["status"], ["src/a.ts"], 400);
    coord.markSelfMutation("/repo-2", ["status"], ["src/b.ts"], 400);

    coord.reset("/repo");
    expect(coord.shouldSuppressWatcher("/repo", "status", ["src/a.ts"])).toBe(false);
    expect(coord.shouldSuppressWatcher("/repo-2", "status", ["src/b.ts"])).toBe(true);

    coord.reset();
    expect(coord.shouldSuppressWatcher("/repo-2", "status", ["src/b.ts"])).toBe(false);
  });
});
