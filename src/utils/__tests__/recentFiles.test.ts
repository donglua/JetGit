import { describe, expect, it } from "vitest";
import type { WorkbenchTab } from "../../stores/editorStore";
import {
  cycleRecentSelection,
  filterRecentFiles,
  initialRecentSelection,
  recentEntryMeta,
  recordRecentFile,
  removeRecentFile,
  toRecentFileEntry,
  type RecentFileEntry,
} from "../recentFiles";

const makeTab = (overrides: Partial<WorkbenchTab> = {}): WorkbenchTab => ({
  id: "source:/repo::src/App.tsx",
  repoPath: "/repo",
  type: "source",
  path: "src/App.tsx",
  title: "App.tsx",
  ...overrides,
});

const makeEntry = (overrides: Partial<RecentFileEntry> = {}): RecentFileEntry => ({
  id: "source:/repo::src/App.tsx",
  repoPath: "/repo",
  type: "source",
  path: "src/App.tsx",
  title: "App.tsx",
  ...overrides,
});

describe("toRecentFileEntry & recordRecentFile", () => {
  it("drops merge tabs and volatile editor fields", () => {
    expect(toRecentFileEntry(makeTab({ type: "merge" }))).toBeNull();
    const entry = toRecentFileEntry(makeTab({ mtimeMs: 99, revealLine: { line: 10, token: 1 } }));
    expect(entry).toEqual({
      id: "source:/repo::src/App.tsx",
      repoPath: "/repo",
      type: "source",
      path: "src/App.tsx",
      title: "App.tsx",
    });
  });

  it("prepends new tabs, promotes duplicates to the front, and enforces the cap", () => {
    const a = makeTab({ id: "a", path: "a.ts", title: "a.ts" });
    const b = makeTab({ id: "b", path: "b.ts", title: "b.ts" });
    const c = makeTab({ id: "c", path: "c.ts", title: "c.ts" });
    const merge = makeTab({ id: "m", type: "merge", path: "m.ts", title: "m.ts" });

    let list: RecentFileEntry[] = [];
    list = recordRecentFile(list, a, 2);
    list = recordRecentFile(list, b, 2);
    list = recordRecentFile(list, merge, 2);
    expect(list.map((item) => item.id)).toEqual(["b", "a"]);

    list = recordRecentFile(list, a, 2);
    expect(list.map((item) => item.id)).toEqual(["a", "b"]);

    list = recordRecentFile(list, c, 2);
    expect(list.map((item) => item.id)).toEqual(["c", "a"]);
  });

  it("removes a specific entry by id", () => {
    const list = [makeEntry({ id: "a" }), makeEntry({ id: "b" })];
    expect(removeRecentFile(list, "a").map((item) => item.id)).toEqual(["b"]);
    expect(removeRecentFile(list, "missing")).toBe(list);
  });
});

describe("filterRecentFiles", () => {
  it("preserves MRU order when query is blank and ranks by match quality with MRU tie-breaking", () => {
    const list = [
      makeEntry({ id: "1", path: "src/features/search/QuickOpenDialog.tsx", title: "QuickOpenDialog.tsx" }),
      makeEntry({ id: "2", path: "src/utils/shortcuts.ts", title: "shortcuts.ts" }),
      makeEntry({ id: "3", type: "compare", path: "main..dev", title: "main ↔ dev", baseRef: "main", targetRef: "dev" }),
    ];

    expect(filterRecentFiles(list, "   ").map((item) => item.id)).toEqual(["1", "2", "3"]);
    expect(filterRecentFiles(list, "short").map((item) => item.id)).toEqual(["2"]);
    expect(filterRecentFiles(list, "dev").map((item) => item.id)).toEqual(["3"]);
    expect(filterRecentFiles(list, "zzz")).toEqual([]);
  });
});

describe("initialRecentSelection & cycleRecentSelection", () => {
  it("selects the second entry when opening over an active first entry with no query", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(initialRecentSelection(items, "a", "")).toBe(1);
    expect(initialRecentSelection(items, "a", "b")).toBe(0);
    expect(initialRecentSelection(items, "x", "")).toBe(0);
    expect(initialRecentSelection([{ id: "a" }], "a", "")).toBe(0);
    expect(initialRecentSelection([], "a", "")).toBe(-1);
  });

  it("cycles selection forward and backward with wrap-around", () => {
    expect(cycleRecentSelection(0, 3, 1)).toBe(1);
    expect(cycleRecentSelection(2, 3, 1)).toBe(0);
    expect(cycleRecentSelection(0, 3, -1)).toBe(2);
    expect(cycleRecentSelection(0, 0, 1)).toBe(-1);
  });
});

describe("recentEntryMeta", () => {
  it("formats badges and parent directory hints per tab type", () => {
    expect(recentEntryMeta(makeEntry({ type: "source", path: "src/utils/shortcuts.ts" }))).toEqual({
      badge: null,
      location: "/src/utils",
    });
    expect(recentEntryMeta(makeEntry({ type: "source", path: "README.md" }))).toEqual({
      badge: null,
      location: "",
    });
    expect(recentEntryMeta(makeEntry({ type: "working-diff", path: "src/App.tsx" }))).toEqual({
      badge: "Diff",
      location: "/src",
    });
    expect(recentEntryMeta(makeEntry({ type: "commit-diff", path: "src/App.tsx", commitHash: "abcdef123456" }))).toEqual({
      badge: "abcdef1",
      location: "/src",
    });
    expect(recentEntryMeta(makeEntry({ type: "stash-diff", path: "src/App.tsx", stashRef: "stash@{0}" }))).toEqual({
      badge: "stash@{0}",
      location: "/src",
    });
    expect(recentEntryMeta(makeEntry({ type: "range-diff", path: "src/App.tsx", baseRef: "main", targetRef: "feat" }))).toEqual({
      badge: "main..feat",
      location: "/src",
    });
    expect(recentEntryMeta(makeEntry({ type: "compare", path: "main..feat", title: "main ↔ feat" }))).toEqual({
      badge: "Compare",
      location: "",
    });
  });
});
