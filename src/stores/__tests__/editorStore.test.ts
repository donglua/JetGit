import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/tauri";
import { useDialogStore } from "../dialogStore";
import { resetSaveQueuesForTests, useEditorStore } from "../editorStore";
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
    tabs: [], activeTabId: null, previewTabId: null,
    dirtyContent: {}, externalConflictMtime: {},
  });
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
