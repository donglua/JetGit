import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/tauri";
import { memoryStorage } from "../../test/memoryStorage";
import { refreshCoordinator } from "../../utils/refreshCoordinator";
import { loadRepoSession, saveRepoSession, type PersistedTab } from "../../utils/repoSessionStore";
import { useDialogStore } from "../dialogStore";
import {
  flushLiveBuffer,
  isTabDirty,
  readDirtyBuffer,
  registerLiveBuffer,
  resetSaveQueuesForTests,
  useEditorStore,
} from "../editorStore";
import { useStatusStore } from "../statusStore";
import { useWorkspaceStore } from "../workspaceStore";

vi.mock("../../api/tauri", () => ({
  api: {
    writeTextFile: vi.fn(),
  },
}));

vi.mock("../gitStore", () => ({
  useGitStore: {
    getState: () => ({ refreshStatus: vi.fn().mockResolvedValue(undefined) }),
    setState: vi.fn(),
  },
}));

const mockedWrite = vi.mocked(api.writeTextFile);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function resetStores() {
  vi.unstubAllGlobals();
  resetSaveQueuesForTests();
  useWorkspaceStore.setState({ activeRepo: "/repo-a" });
  useEditorStore.setState({
    tabs: [], activeTabId: null, previewTabId: null, recentFiles: [],
    dirtyTabs: {}, dirtyContent: {}, externalConflictMtime: {},
  });
  useStatusStore.setState({ cursor: null, lineEnding: null });
  mockedWrite.mockReset();
}

describe("editorStore save isolation and versioning", () => {
  beforeEach(resetStores);

  it("saves to the repository captured by the tab after switching repositories", async () => {
    mockedWrite.mockResolvedValue(100);
    useEditorStore.getState().openSource("foo.txt");
    const id = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(id, "from A");
    useWorkspaceStore.setState({ activeRepo: "/repo-b" });

    expect(await useEditorStore.getState().saveActiveTab()).toBe(true);
    expect(mockedWrite).toHaveBeenCalledWith("/repo-a", "foo.txt", "from A");
  });

  it("keeps newer edits dirty when an older save completes", async () => {
    const write = deferred<number>();
    mockedWrite.mockReturnValue(write.promise);
    useEditorStore.getState().openSource("foo.txt");
    const id = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(id, "old");
    const saving = useEditorStore.getState().saveActiveTab();
    useEditorStore.getState().setDirtyContent(id, "new");

    write.resolve(100);
    expect(await saving).toBe(true);
    expect(useEditorStore.getState().dirtyContent[id]).toBe("new");
  });

  it("serializes saves for the same tab", async () => {
    const first = deferred<number>();
    const second = deferred<number>();
    mockedWrite.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    useEditorStore.getState().openSource("foo.txt");
    const id = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(id, "old");
    const firstSave = useEditorStore.getState().saveActiveTab();
    useEditorStore.getState().setDirtyContent(id, "new");
    const secondSave = useEditorStore.getState().saveActiveTab();

    expect(mockedWrite).toHaveBeenCalledTimes(1);
    first.resolve(100);
    await vi.waitUntil(() => mockedWrite.mock.calls.length === 2);
    expect(mockedWrite).toHaveBeenLastCalledWith("/repo-a", "foo.txt", "new");
    second.resolve(101);
    expect(await Promise.all([firstSave, secondSave])).toEqual([true, true]);
    expect(useEditorStore.getState().dirtyContent[id]).toBeUndefined();
  });

  it("reports save failure without clearing dirty content", async () => {
    mockedWrite.mockRejectedValue(new Error("read-only"));
    useEditorStore.getState().openSource("foo.txt");
    const id = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(id, "unsaved");

    expect(await useEditorStore.getState().saveActiveTab()).toBe(false);
    expect(useEditorStore.getState().dirtyContent[id]).toBe("unsaved");
  });
});

describe("editorStore unsaved preview and close protection", () => {
  beforeEach(resetStores);

  it("keeps a dirty preview and its buffer when another preview opens", () => {
    useEditorStore.getState().openSource("a.txt", true);
    const first = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(first, "draft");
    useEditorStore.getState().openSource("b.txt", true);

    expect(useEditorStore.getState().dirtyContent[first]).toBe("draft");
    expect(useEditorStore.getState().tabs.some((tab) => tab.id === first)).toBe(true);
    expect(useEditorStore.getState().previewTabId).not.toBe(first);
  });

  it("requires confirmation before closing a dirty tab", async () => {
    useEditorStore.getState().openSource("a.txt");
    const id = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(id, "draft");

    const first = useEditorStore.getState().closeTab(id);
    expect(useDialogStore.getState().pending?.title).toBe("Discard unsaved changes?");
    useDialogStore.getState().resolve(false);
    await first;
    expect(useEditorStore.getState().tabs).toHaveLength(1);

    const second = useEditorStore.getState().closeTab(id);
    useDialogStore.getState().resolve(true);
    await second;
    expect(useEditorStore.getState().tabs).toHaveLength(0);
  });
});

describe("editorStore bulk close and reorder", () => {
  beforeEach(resetStores);

  it("closes other tabs and keeps the target active", async () => {
    ["a.txt", "b.txt", "c.txt"].forEach((path) => useEditorStore.getState().openSource(path));
    const [a, b, c] = useEditorStore.getState().tabs.map((tab) => tab.id);
    useEditorStore.getState().setActiveTab(b);
    await useEditorStore.getState().closeTabs([a, c]);
    expect(useEditorStore.getState().tabs.map((tab) => tab.id)).toEqual([b]);
    expect(useEditorStore.getState().activeTabId).toBe(b);
  });
  it("activates the next remaining tab when the active tab closes", async () => {
    ["a.txt", "b.txt", "c.txt"].forEach((path) => useEditorStore.getState().openSource(path));
    const [a, b, c] = useEditorStore.getState().tabs.map((tab) => tab.id);
    useEditorStore.getState().setActiveTab(a);
    await useEditorStore.getState().closeTabs([a, b]);
    expect(useEditorStore.getState().activeTabId).toBe(c);
  });
  it("asks once when several dirty tabs close", async () => {
    ["a.txt", "b.txt"].forEach((path) => useEditorStore.getState().openSource(path));
    const ids = useEditorStore.getState().tabs.map((tab) => tab.id);
    ids.forEach((id) => useEditorStore.getState().setDirtyContent(id, "x"));
    const closing = useEditorStore.getState().closeTabs(ids);
    expect(useDialogStore.getState().pending?.message).toBe("2 files have unsaved changes.");
    useDialogStore.getState().resolve(true);
    await closing;
    expect(useEditorStore.getState().tabs).toHaveLength(0);
  });
  it("reorders tabs", () => {
    ["a.txt", "b.txt", "c.txt"].forEach((path) => useEditorStore.getState().openSource(path));
    const [a, , c] = useEditorStore.getState().tabs.map((tab) => tab.id);
    useEditorStore.getState().moveTab(a, c);
    expect(useEditorStore.getState().tabs.map((tab) => tab.title)).toEqual(["b.txt", "c.txt", "a.txt"]);
  });
  it("opens stash-diff tabs with distinct ids per stash reference", () => {
    useEditorStore.getState().openStashDiff("stash@{0}", "a.txt");
    useEditorStore.getState().openStashDiff("stash@{1}", "a.txt");
    expect(useEditorStore.getState().tabs).toHaveLength(2);
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ type: "stash-diff", stashRef: "stash@{0}" });
  });
  it("opens source at a target line and updates revealLine on repeated jumps", () => {
    useEditorStore.getState().openSourceAtLine("a.txt", 12);
    const first = useEditorStore.getState().tabs[0]?.revealLine;
    expect(first?.line).toBe(12);

    useEditorStore.getState().openSourceAtLine("a.txt", 45);
    const second = useEditorStore.getState().tabs[0]?.revealLine;
    expect(second?.line).toBe(45);
    expect(second?.token).not.toBe(first?.token);
  });
  it("carries the symbol column so a definition jump selects the symbol", () => {
    useEditorStore.getState().openSourceAtLocation("a.txt", 7, 12, 20);
    const reveal = useEditorStore.getState().tabs[0]?.revealLine;
    expect(reveal).toMatchObject({ line: 7, col: 12, endCol: 20 });

    // A later jump to the same tab must replace the previous token, otherwise
    // the reveal effect would treat the second jump as already applied.
    useEditorStore.getState().openSourceAtLocation("a.txt", 9, 4, 9);
    const updated = useEditorStore.getState().tabs[0]?.revealLine;
    expect(updated).toMatchObject({ line: 9, col: 4, endCol: 9 });
    expect(updated?.token).not.toBe(reveal?.token);
    expect(useEditorStore.getState().tabs).toHaveLength(1);
  });

  it("keeps line-only jumps column-free so existing callers are unchanged", () => {
    useEditorStore.getState().openSourceAtLine("b.txt", 3);
    const reveal = useEditorStore.getState().tabs[0]?.revealLine;
    expect(reveal).toMatchObject({ line: 3 });
    expect(reveal).not.toHaveProperty("col");
  });

  it("opens compare and range-diff tabs with distinct ids and titles", () => {
    useEditorStore.getState().openCompare("main", "feature/login");
    useEditorStore.getState().openRangeDiff("abc123", "feature/login", "src/auth.ts", null, true);
    const tabs = useEditorStore.getState().tabs;
    expect(tabs).toHaveLength(2);
    expect(tabs[0].type).toBe("compare");
    expect(tabs[0].title).toBe("main ↔ feature/login");
    expect(tabs[1].type).toBe("range-diff");
    expect(tabs[1].baseRef).toBe("abc123");
    expect(tabs[1].targetRef).toBe("feature/login");
    expect(useEditorStore.getState().previewTabId).toBe(tabs[1].id);
  });
});

/** Persisted session shape used by the restore tests below. */
const persistedSource: PersistedTab = { type: "source", path: "a.txt", title: "a.txt" };
const persistedCommitDiff: PersistedTab = { type: "commit-diff", path: "b.txt", title: "b.txt", commitHash: "abc123" };
const persistedStashDiff: PersistedTab = { type: "stash-diff", path: "c.txt", title: "c.txt", stashRef: "stash@{0}" };

describe("editorStore session persistence", () => {
  beforeEach(() => {
    resetStores();
    // `exportSessionTabs` reads `activeRepo` from the workspace store; the tab
    // payloads themselves stay in memory, so a stub is only needed when a test
    // touches the repo session store.
    vi.stubGlobal("localStorage", memoryStorage());
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("exports only persistable tabs and drops volatile fields", () => {
    useEditorStore.getState().openSource("a.txt");
    useEditorStore.getState().openSourceAtLine("b.txt", 7);
    useEditorStore.getState().openCommitDiff("abc123", "c.txt", "c-old.txt");
    useEditorStore.getState().openStashDiff("stash@{0}", "d.txt");
    useEditorStore.getState().openCompare("main", "feature/x");
    useEditorStore.getState().openRangeDiff("abc123", "feature/x", "e.txt", null, true);
    useEditorStore.getState().openMerge("conflict.txt");

    // Prime volatile state that must never reach storage.
    useEditorStore.setState({
      tabs: useEditorStore.getState().tabs.map((tab) => tab.type === "source"
        ? { ...tab, mtimeMs: 1234, revealLine: { line: 7, token: 99 } }
        : tab),
    });

    const exported = useEditorStore.getState().exportSessionTabs();

    expect(exported.map((tab) => tab.type)).toEqual([
      "source", "source", "commit-diff", "stash-diff", "compare", "range-diff",
    ]);
    expect(exported.some((tab) => tab.type === "merge")).toBe(false);
    expect(exported.map((tab) => tab.path)).toEqual(["a.txt", "b.txt", "c.txt", "d.txt", "main..feature/x", "e.txt"]);
    for (const tab of exported) {
      expect(tab).not.toHaveProperty("mtimeMs");
      expect(tab).not.toHaveProperty("revealLine");
    }
    expect(exported).toEqual([
      { type: "source", path: "a.txt", title: "a.txt" },
      { type: "source", path: "b.txt", title: "b.txt" },
      {
        type: "commit-diff", path: "c.txt", title: "c.txt",
        oldPath: "c-old.txt", commitHash: "abc123",
      },
      {
        type: "stash-diff", path: "d.txt", title: "d.txt",
        oldPath: null, stashRef: "stash@{0}",
      },
      {
        type: "compare", path: "main..feature/x", title: "main ↔ feature/x",
        baseRef: "main", targetRef: "feature/x",
      },
      {
        type: "range-diff", path: "e.txt", title: "e.txt",
        oldPath: null, baseRef: "abc123", targetRef: "feature/x",
      },
    ]);
  });

  it("exports only the tabs belonging to the active repository", () => {
    useWorkspaceStore.setState({ activeRepo: "/repo-a" });
    useEditorStore.getState().openTab({ type: "source", path: "a.txt" });
    useEditorStore.getState().openTab({ type: "source", path: "b.txt", repoPath: "/repo-b" });

    const exported = useEditorStore.getState().exportSessionTabs();
    expect(exported.map((tab) => tab.path)).toEqual(["a.txt"]);

    useWorkspaceStore.setState({ activeRepo: "/repo-b" });
    expect(useEditorStore.getState().exportSessionTabs().map((tab) => tab.path)).toEqual(["b.txt"]);
  });

  it("exports nothing when no repository is active", () => {
    useEditorStore.getState().openSource("a.txt");
    useWorkspaceStore.setState({ activeRepo: null });
    expect(useEditorStore.getState().exportSessionTabs()).toEqual([]);
  });

  it("round-trips exported tabs through storage into a restored session", () => {
    useWorkspaceStore.setState({ activeRepo: "/repo-a" });
    useEditorStore.getState().openSource("a.txt");
    useEditorStore.getState().openStashDiff("stash@{0}", "b.txt", "b-old.txt");
    const exported = useEditorStore.getState().exportSessionTabs();
    saveRepoSession({
      repoPath: "/repo-a", updatedAt: Date.now(), tabs: exported,
      activeTabId: null, previewTabId: null,
      expandedDirs: [], showIgnored: false,
      sidebarMode: "project", sidebarVisible: true, logVisible: false,
    });

    const stored = loadRepoSession("/repo-a");
    expect(stored?.tabs).toEqual(exported);

    useEditorStore.getState().clearAllTabs();
    useEditorStore.getState().restoreSession("/repo-a", stored!.tabs, null, null);
    expect(useEditorStore.getState().tabs.map((tab) => tab.path)).toEqual(["a.txt", "b.txt"]);
    expect(useEditorStore.getState().tabs[1]).toMatchObject({
      type: "stash-diff", repoPath: "/repo-a", stashRef: "stash@{0}", oldPath: "b-old.txt",
    });
  });

  it("restores tab order, the active tab and the preview tab", () => {
    useEditorStore.getState().restoreSession(
      "/repo-a",
      [persistedSource, persistedCommitDiff, persistedStashDiff],
      null,
      null,
    );
    const restored = useEditorStore.getState().tabs;
    expect(restored).toHaveLength(3);
    expect(restored.map((tab) => tab.path)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(restored.map((tab) => tab.repoPath)).toEqual(["/repo-a", "/repo-a", "/repo-a"]);
    expect(restored.map((tab) => tab.type)).toEqual(["source", "commit-diff", "stash-diff"]);
    expect(restored[1]).toMatchObject({ commitHash: "abc123", title: "b.txt" });
    expect(restored[2]).toMatchObject({ stashRef: "stash@{0}" });

    // Ids are derived by tabId(); assert through the restored tabs, not literals.
    const ids = restored.map((tab) => tab.id);
    expect(new Set(ids).size).toBe(3);

    useEditorStore.getState().restoreSession("/repo-a", [persistedSource, persistedCommitDiff, persistedStashDiff], ids[1], ids[2]);
    expect(useEditorStore.getState().activeTabId).toBe(useEditorStore.getState().tabs[1].id);
    expect(useEditorStore.getState().previewTabId).toBe(useEditorStore.getState().tabs[2].id);
  });

  it("derives restored tab ids the same way as freshly opened tabs", () => {
    useEditorStore.getState().openSource("a.txt");
    useEditorStore.getState().openStashDiff("stash@{0}", "c.txt");
    const openedIds = useEditorStore.getState().tabs.map((tab) => tab.id);

    useEditorStore.getState().restoreSession("/repo-a", [persistedSource, persistedStashDiff], null, null);
    expect(useEditorStore.getState().tabs.map((tab) => tab.id)).toEqual(openedIds);
  });

  it("falls back to the first tab when the active tab is gone", () => {
    useEditorStore.getState().restoreSession(
      "/repo-a",
      [persistedSource, persistedCommitDiff],
      "source:/repo-a::missing.txt",
      "commit-diff:/repo-a:abc123:missing.txt",
    );
    const state = useEditorStore.getState();
    expect(state.activeTabId).toBe(state.tabs[0].id);
    // An unknown preview id simply drops the preview instead of guessing.
    expect(state.previewTabId).toBeNull();
  });

  it("falls back to an empty editor when nothing is restored", () => {
    useEditorStore.getState().openSource("stale.txt");
    useEditorStore.getState().restoreSession("/repo-a", [], "source:/repo-a::stale.txt", "source:/repo-a::stale.txt");
    const state = useEditorStore.getState();
    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.previewTabId).toBeNull();
  });

  it("clears dirty buffers and external conflicts when restoring", () => {
    useEditorStore.getState().openSource("stale.txt");
    const stale = useEditorStore.getState().activeTabId!;
    const unregisterStale = registerLiveBuffer(stale, () => "live stale");
    useEditorStore.getState().markTabDirty(stale, true);
    useEditorStore.getState().setDirtyContent(stale, "unsaved");
    useEditorStore.getState().setExternalConflict(stale, 4242);

    useEditorStore.getState().restoreSession("/repo-a", [persistedSource], null, null);

    const state = useEditorStore.getState();
    const restoredId = state.tabs[0].id;
    expect(state.dirtyTabs).toEqual({});
    expect(state.dirtyContent).toEqual({});
    expect(state.externalConflictMtime).toEqual({});
    expect(readDirtyBuffer(stale)).toBeUndefined();
    expect(state.dirtyContent[restoredId]).toBeUndefined();
    expect(state.externalConflictMtime[restoredId]).toBeUndefined();
    unregisterStale();
  });

  it("clearAllTabs resets every editor slot", () => {
    useEditorStore.getState().openSource("a.txt", true);
    const id = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(id, "draft");
    useEditorStore.getState().setExternalConflict(id, 1717);
    expect(useEditorStore.getState().previewTabId).toBe(id);

    useEditorStore.getState().clearAllTabs();

    expect(useEditorStore.getState()).toMatchObject({
      tabs: [], activeTabId: null, previewTabId: null,
      dirtyTabs: {}, dirtyContent: {}, externalConflictMtime: {},
    });
  });
});

describe("editorStore live buffer registry and statusStore short-circuiting", () => {
  beforeEach(resetStores);

  it("tracks live dirty buffer without mutating store on repeated markTabDirty(true)", () => {
    useEditorStore.getState().clearAllTabs();
    useEditorStore.getState().openTab({ repoPath: "/repo", type: "source", path: "a.ts" });
    const tabId = useEditorStore.getState().activeTabId!;
    let text = "v1";
    const unregister = registerLiveBuffer(tabId, () => text);

    let notifications = 0;
    const unsub = useEditorStore.subscribe(() => { notifications += 1; });

    useEditorStore.getState().markTabDirty(tabId, true);
    text = "v2";
    useEditorStore.getState().markTabDirty(tabId, true);
    useEditorStore.getState().markTabDirty(tabId, true);

    expect(notifications).toBe(1);
    expect(isTabDirty(useEditorStore.getState(), tabId)).toBe(true);
    expect(readDirtyBuffer(tabId)).toBe("v2");

    flushLiveBuffer(tabId);
    unregister();
    expect(useEditorStore.getState().dirtyContent[tabId]).toBe("v2");
    expect(readDirtyBuffer(tabId)).toBe("v2");
    unsub();
  });

  it("markTabDirty(false) clears dirtyTabs and dirtyContent and short-circuits when clean", () => {
    useEditorStore.getState().openSource("a.ts");
    const tabId = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().markTabDirty(tabId, true);
    useEditorStore.getState().setDirtyContent(tabId, "draft");

    let notifications = 0;
    const unsub = useEditorStore.subscribe(() => { notifications += 1; });

    useEditorStore.getState().markTabDirty(tabId, false);
    useEditorStore.getState().markTabDirty(tabId, false);

    expect(notifications).toBe(1);
    expect(isTabDirty(useEditorStore.getState(), tabId)).toBe(false);
    expect(useEditorStore.getState().dirtyTabs[tabId]).toBeUndefined();
    expect(useEditorStore.getState().dirtyContent[tabId]).toBeUndefined();
    unsub();
  });

  it("setDirtyContent(id, undefined) clears both dirtyContent and dirtyTabs", () => {
    useEditorStore.getState().openSource("a.ts");
    const tabId = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().markTabDirty(tabId, true);
    useEditorStore.getState().setDirtyContent(tabId, "draft");
    expect(isTabDirty(useEditorStore.getState(), tabId)).toBe(true);

    useEditorStore.getState().setDirtyContent(tabId, undefined);
    expect(isTabDirty(useEditorStore.getState(), tabId)).toBe(false);
    expect(useEditorStore.getState().dirtyTabs[tabId]).toBeUndefined();
    expect(useEditorStore.getState().dirtyContent[tabId]).toBeUndefined();
  });

  it("saveActiveTab reads from live buffer and preserves mid-save edits", async () => {
    const write = deferred<number>();
    mockedWrite.mockReturnValue(write.promise);
    useEditorStore.getState().openSource("a.ts");
    const tabId = useEditorStore.getState().activeTabId!;
    let text = "v1";
    const unregister = registerLiveBuffer(tabId, () => text);
    useEditorStore.getState().markTabDirty(tabId, true);

    const saving = useEditorStore.getState().saveActiveTab();
    expect(mockedWrite).toHaveBeenCalledWith("/repo-a", "a.ts", "v1");

    // Edit typed mid-save must keep the tab dirty when the older write resolves.
    text = "v2";
    write.resolve(200);
    expect(await saving).toBe(true);
    expect(isTabDirty(useEditorStore.getState(), tabId)).toBe(true);
    expect(readDirtyBuffer(tabId)).toBe("v2");

    // Saving again without mid-save edits clears dirty state.
    mockedWrite.mockResolvedValueOnce(201);
    expect(await useEditorStore.getState().saveActiveTab()).toBe(true);
    expect(mockedWrite).toHaveBeenLastCalledWith("/repo-a", "a.ts", "v2");
    expect(isTabDirty(useEditorStore.getState(), tabId)).toBe(false);
    expect(readDirtyBuffer(tabId)).toBeUndefined();
    unregister();
  });

  it("protects dirtyTabs preview tabs, requires close confirmation, and cleans up liveBuffers", async () => {
    useEditorStore.getState().openSource("a.ts", true);
    const previewId = useEditorStore.getState().activeTabId!;
    const unregister = registerLiveBuffer(previewId, () => "live draft");
    useEditorStore.getState().markTabDirty(previewId, true);

    useEditorStore.getState().openSource("b.ts", true);
    expect(useEditorStore.getState().tabs.some((tab) => tab.id === previewId)).toBe(true);
    expect(useEditorStore.getState().previewTabId).not.toBe(previewId);

    const closing = useEditorStore.getState().closeTab(previewId);
    expect(useDialogStore.getState().pending?.title).toBe("Discard unsaved changes?");
    useDialogStore.getState().resolve(true);
    await closing;

    expect(isTabDirty(useEditorStore.getState(), previewId)).toBe(false);
    expect(readDirtyBuffer(previewId)).toBeUndefined();
    unregister();
  });

  it("short-circuits useStatusStore.setCursor and setLineEnding when values are identical", () => {
    let calls = 0;
    const unsub = useStatusStore.subscribe(() => { calls += 1; });
    useStatusStore.getState().setCursor({ line: 3, column: 5, selected: 0 });
    useStatusStore.getState().setCursor({ line: 3, column: 5, selected: 0 });
    expect(calls).toBe(1);

    useStatusStore.getState().setLineEnding("lf");
    useStatusStore.getState().setLineEnding("lf");
    expect(calls).toBe(2);

    useStatusStore.getState().setLineEnding("crlf");
    expect(calls).toBe(3);
    unsub();
  });
});

describe("editorStore recentFiles MRU tracking", () => {
  beforeEach(resetStores);

  it("records opened and activated tabs in MRU order and skips merge tabs", () => {
    const store = useEditorStore.getState();
    store.openSource("a.ts");
    store.openSource("b.ts");
    store.openWorkingDiff("c.ts");
    store.openMerge("conflict.ts");

    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["c.ts", "b.ts", "a.ts"]);

    const tabA = useEditorStore.getState().tabs.find((tab) => tab.path === "a.ts")!;
    useEditorStore.getState().setActiveTab(tabA.id);
    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["a.ts", "c.ts", "b.ts"]);
  });

  it("keeps closed tabs in recentFiles and promotes the newly active neighbor tab", async () => {
    const store = useEditorStore.getState();
    store.openSource("a.ts");
    store.openSource("b.ts");
    const tabB = useEditorStore.getState().tabs.find((tab) => tab.path === "b.ts")!;

    await useEditorStore.getState().closeTab(tabB.id);

    expect(useEditorStore.getState().tabs.map((tab) => tab.path)).toEqual(["a.ts"]);
    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["a.ts", "b.ts"]);

    const closedEntry = useEditorStore.getState().recentFiles[1];
    useEditorStore.getState().openRecentFile(closedEntry);
    expect(useEditorStore.getState().tabs.map((tab) => tab.path)).toEqual(["a.ts", "b.ts"]);
    expect(useEditorStore.getState().activeTabId).toBe(closedEntry.id);
    expect(useEditorStore.getState().previewTabId).toBeNull();
    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["b.ts", "a.ts"]);
  });

  it("removes a recent entry without closing any open tab", () => {
    const store = useEditorStore.getState();
    store.openSource("a.ts");
    store.openSource("b.ts");
    const entryA = useEditorStore.getState().recentFiles.find((item) => item.path === "a.ts")!;

    useEditorStore.getState().removeRecentFile(entryA.id);
    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["b.ts"]);
    expect(useEditorStore.getState().tabs.map((tab) => tab.path)).toEqual(["a.ts", "b.ts"]);
  });

  it("restores persisted recentTabs or seeds from restored tabs when absent, and resets on clearAllTabs", () => {
    const persistedA: PersistedTab = { type: "source", path: "a.ts", title: "a.ts" };
    const persistedB: PersistedTab = { type: "source", path: "b.ts", title: "b.ts" };
    const persistedClosed: PersistedTab = { type: "working-diff", path: "closed.ts", title: "closed.ts", oldPath: null };

    // When persistedRecentTabs is omitted, seed from restored tabs with active tab first.
    useEditorStore.getState().restoreSession("/repo-a", [persistedA, persistedB], "source:/repo-a::b.ts", null);
    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["b.ts", "a.ts"]);

    // When persistedRecentTabs is provided, preserve closed entries and keep active tab on top.
    useEditorStore.getState().restoreSession(
      "/repo-a",
      [persistedA],
      "source:/repo-a::a.ts",
      null,
      [persistedClosed, persistedA],
    );
    expect(useEditorStore.getState().recentFiles.map((item) => item.path)).toEqual(["a.ts", "closed.ts"]);
    expect(useEditorStore.getState().exportSessionRecentTabs()).toEqual([persistedA, persistedClosed]);

    useEditorStore.getState().clearAllTabs();
    expect(useEditorStore.getState().recentFiles).toEqual([]);
  });
});

describe("editorStore batchBumpTabMtime and self-mutation tracking", () => {
  beforeEach(() => {
    resetStores();
    refreshCoordinator.reset();
  });

  it("updates mtimeMs for all matched clean tabs in one store update and skips dirty tabs", () => {
    const store = useEditorStore.getState();
    store.openSource("a.ts");
    store.openSource("b.ts");
    store.openWorkingDiff("a.ts");
    const [tabA, tabB, diffA] = useEditorStore.getState().tabs;
    store.setDirtyContent(tabB.id, "unsaved");

    let notifications = 0;
    const unsub = useEditorStore.subscribe(() => { notifications += 1; });

    useEditorStore.getState().batchBumpTabMtime([tabA.id, tabB.id, diffA.id], 9999);

    expect(notifications).toBe(1);
    const updated = useEditorStore.getState().tabs;
    expect(updated.find((t) => t.id === tabA.id)?.mtimeMs).toBe(9999);
    expect(updated.find((t) => t.id === diffA.id)?.mtimeMs).toBe(9999);
    expect(updated.find((t) => t.id === tabB.id)?.mtimeMs).toBeUndefined();
    unsub();
  });

  it("short-circuits batchBumpTabMtime when no clean tabs match", () => {
    const store = useEditorStore.getState();
    store.openSource("a.ts");
    const tabId = useEditorStore.getState().activeTabId!;
    store.markTabDirty(tabId, true);

    let notifications = 0;
    const unsub = useEditorStore.subscribe(() => { notifications += 1; });

    useEditorStore.getState().batchBumpTabMtime([], 1234);
    useEditorStore.getState().batchBumpTabMtime([tabId, "missing"], 1234);
    expect(notifications).toBe(0);
    unsub();
  });

  it("batchBumpTabMtime strictly advances mtimeMs even within the same millisecond", () => {
    const spy = vi.spyOn(Date, "now").mockReturnValue(5000);
    try {
      useEditorStore.getState().openSource("a.ts");
      const tabId = useEditorStore.getState().activeTabId!;
      useEditorStore.getState().batchBumpTabMtime([tabId]);
      expect(useEditorStore.getState().tabs[0].mtimeMs).toBe(5000);

      useEditorStore.getState().batchBumpTabMtime([tabId]);
      expect(useEditorStore.getState().tabs[0].mtimeMs).toBe(5001);
    } finally {
      spy.mockRestore();
    }
  });

  it("saveActiveTab marks status self-mutation for the saved file path", async () => {
    mockedWrite.mockResolvedValueOnce(555);
    useEditorStore.getState().openSource("saved.ts");
    const tabId = useEditorStore.getState().activeTabId!;
    useEditorStore.getState().setDirtyContent(tabId, "content");

    expect(await useEditorStore.getState().saveActiveTab()).toBe(true);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", ["saved.ts"])).toBe(true);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", ["other.ts"])).toBe(false);
  });
});
