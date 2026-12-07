import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchTab } from "../../stores/editorStore";
import { memoryStorage } from "../../test/memoryStorage";
import {
  MAX_STORED_SESSIONS,
  loadRepoSession,
  normalizePathKey,
  saveRepoSession,
  serializeSessionTabs,
  type RepoSessionSnapshot,
} from "../repoSessionStore";

const STORAGE_KEY = "jetgit.repoSessions.v1";

const tab = (overrides: Partial<WorkbenchTab> = {}): WorkbenchTab => ({
  id: "source:/repo:a.ts",
  repoPath: "/repo",
  type: "source",
  path: "a.ts",
  title: "a.ts",
  ...overrides,
});

const snapshot = (repoPath: string, updatedAt = 1): RepoSessionSnapshot => ({
  repoPath,
  updatedAt,
  tabs: [],
  activeTabId: null,
  previewTabId: null,
  expandedDirs: [],
  showIgnored: false,
  sidebarMode: "project",
  sidebarVisible: true,
  logVisible: false,
});

describe("normalizePathKey", () => {
  it("normalizes posix paths", () => {
    expect(normalizePathKey("/a/b/")).toBe("/a/b");
    expect(normalizePathKey("/a//b///c")).toBe("/a/b/c");
    expect(normalizePathKey("/")).toBe("/");
  });

  it("normalizes windows paths and keeps drive roots", () => {
    expect(normalizePathKey("C:\\Users\\me\\repo\\")).toBe("C:/Users/me/repo");
    expect(normalizePathKey("C:\\")).toBe("C:/");
  });
});

describe("serializeSessionTabs", () => {
  it("drops merge tabs and volatile fields while preserving order", () => {
    const tabs = [
      tab({ id: "a", path: "a.ts", mtimeMs: 123, revealLine: { line: 4, token: 1 } }),
      tab({ id: "b", type: "merge", path: "b.ts", title: "b.ts" }),
      tab({ id: "c", type: "working-diff", path: "c.ts", title: "c.ts", oldPath: "c-old.ts" }),
      tab({ id: "d", type: "compare", path: "", title: "main..dev", baseRef: "main", targetRef: "dev" }),
    ];
    expect(serializeSessionTabs(tabs)).toEqual([
      { type: "source", path: "a.ts", title: "a.ts" },
      { type: "working-diff", path: "c.ts", title: "c.ts", oldPath: "c-old.ts" },
      { type: "compare", path: "", title: "main..dev", baseRef: "main", targetRef: "dev" },
    ]);
  });

  it("returns an empty list when every tab is live-only", () => {
    expect(serializeSessionTabs([tab({ type: "merge" })])).toEqual([]);
    expect(serializeSessionTabs([])).toEqual([]);
  });
});

describe("repo session store", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("round-trips a saved snapshot by normalized path", () => {
    const saved: RepoSessionSnapshot = {
      ...snapshot("/repo/a/", 10),
      tabs: [{ type: "source", path: "a.ts", title: "a.ts" }],
      activeTabId: "source:/repo/a:a.ts",
      previewTabId: null,
      expandedDirs: ["src"],
      showIgnored: true,
      sidebarMode: "commit",
      sidebarVisible: false,
      logVisible: true,
    };
    saveRepoSession(saved);
    expect(loadRepoSession("/repo/a")).toEqual(saved);
    expect(loadRepoSession("/repo//a/")).toEqual(saved);
    expect(loadRepoSession("/repo/missing")).toBeNull();
  });

  it("round-trips recentTabs when present and omits it for legacy snapshots", () => {
    const saved: RepoSessionSnapshot = {
      ...snapshot("/repo/recent", 20),
      recentTabs: [
        { type: "source", path: "src/b.ts", title: "b.ts" },
        { type: "working-diff", path: "src/a.ts", title: "a.ts", oldPath: null },
      ],
    };
    saveRepoSession(saved);
    expect(loadRepoSession("/repo/recent")?.recentTabs).toEqual(saved.recentTabs);

    // Legacy payloads without recentTabs still parse cleanly without inventing the field.
    const legacy = snapshot("/repo/legacy", 21);
    saveRepoSession(legacy);
    expect(loadRepoSession("/repo/legacy")).toEqual(legacy);
    expect(loadRepoSession("/repo/legacy")?.recentTabs).toBeUndefined();
  });

  it("caps stored repositories by dropping the oldest updatedAt entries", () => {
    for (let index = 0; index < MAX_STORED_SESSIONS + 3; index += 1) {
      saveRepoSession(snapshot(`/repo/${index}`, index));
    }
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as Record<string, RepoSessionSnapshot>;
    expect(Object.keys(stored)).toHaveLength(MAX_STORED_SESSIONS);
    expect(loadRepoSession("/repo/0")).toBeNull();
    expect(loadRepoSession("/repo/2")).toBeNull();
    expect(loadRepoSession("/repo/3")).not.toBeNull();
    expect(loadRepoSession(`/repo/${MAX_STORED_SESSIONS + 2}`)).not.toBeNull();
  });

  it("refreshes recency when a repository is saved again", () => {
    for (let index = 0; index < MAX_STORED_SESSIONS; index += 1) {
      saveRepoSession(snapshot(`/repo/${index}`, index));
    }
    saveRepoSession(snapshot("/repo/0", 1000));
    saveRepoSession(snapshot("/repo/fresh", 1001));
    expect(loadRepoSession("/repo/0")).not.toBeNull();
    expect(loadRepoSession("/repo/1")).toBeNull();
  });

  it("falls back safely on corrupt or unexpected payloads", () => {
    localStorage.setItem(STORAGE_KEY, "{oops");
    expect(loadRepoSession("/repo/a")).toBeNull();
    expect(() => saveRepoSession(snapshot("/repo/a", 5))).not.toThrow();
    expect(loadRepoSession("/repo/a")).not.toBeNull();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ "/repo/b": { repoPath: "/repo/b" } }));
    expect(loadRepoSession("/repo/b")).toBeNull();

    localStorage.setItem(STORAGE_KEY, JSON.stringify(["nope"]));
    expect(loadRepoSession("/repo/a")).toBeNull();
  });

  it("is a no-op without localStorage", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("localStorage", undefined);
    expect(loadRepoSession("/repo/a")).toBeNull();
    expect(() => saveRepoSession(snapshot("/repo/a"))).not.toThrow();
  });
});
