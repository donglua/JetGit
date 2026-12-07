import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/tauri";
import { memoryStorage } from "../../test/memoryStorage";
import type { DirEntry } from "../../types/ipc";
import { refreshCoordinator } from "../../utils/refreshCoordinator";
import { saveRepoSession } from "../../utils/repoSessionStore";
import { useEditorStore } from "../editorStore";
import { useGitStore } from "../gitStore";
import { activateRepo } from "../repoSession";
import { useWorkspaceStore } from "../workspaceStore";

vi.mock("../../api/tauri", () => ({
  api: {
    registerWindowRepo: vi.fn(),
    watchRepo: vi.fn(),
    listDirectory: vi.fn(),
    statRepoPaths: vi.fn(),
    readTextFile: vi.fn(),
    getStatus: vi.fn(),
    listBranches: vi.fn(),
    listTags: vi.fn(),
    listStashes: vi.fn(),
    getRecentCommitMessages: vi.fn(),
    getLogPage: vi.fn(),
  },
}));

const mockedRegister = vi.mocked(api.registerWindowRepo);
const mockedWatchRepo = vi.mocked(api.watchRepo);
const mockedListDirectory = vi.mocked(api.listDirectory);
const mockedStatRepoPaths = vi.mocked(api.statRepoPaths);
const mockedReadTextFile = vi.mocked(api.readTextFile);

const makeEntry = (relPath: string, isDir = false): DirEntry => ({
  name: relPath.split("/").pop() ?? relPath,
  relPath,
  isDir,
  isIgnored: false,
  isHidden: false,
});

describe("workspaceStore parallel loading and session restoration", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      void cb;
      return 0;
    });
    refreshCoordinator.reset();
    mockedRegister.mockReset().mockResolvedValue({ redirected: false });
    mockedWatchRepo.mockReset().mockResolvedValue(undefined);
    mockedListDirectory.mockReset().mockResolvedValue([]);
    mockedStatRepoPaths.mockReset().mockResolvedValue([]);
    mockedReadTextFile.mockReset();
    vi.mocked(api.getStatus).mockReset().mockResolvedValue({
      isGitRepo: true,
      repoRoot: "/repo-a",
      branch: "main",
      headOid: "h1",
      isUnbornHead: false,
      isDetached: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      state: "normal",
      changes: [],
      untracked: [],
      conflicts: [],
    });
    vi.mocked(api.listBranches).mockReset().mockResolvedValue([]);
    vi.mocked(api.listTags).mockReset().mockResolvedValue([]);
    vi.mocked(api.listStashes).mockReset().mockResolvedValue([]);
    vi.mocked(api.getRecentCommitMessages).mockReset().mockResolvedValue([]);
    vi.mocked(api.getLogPage).mockReset().mockResolvedValue([]);

    useEditorStore.getState().clearAllTabs();
    useWorkspaceStore.setState({
      activeRepo: null,
      directoryChildren: {},
      expandedDirs: [],
      showIgnored: false,
      logVisible: false,
    });
    useGitStore.setState({
      status: null,
      branches: [],
      tags: [],
      stashes: [],
      logItems: [],
      logStale: false,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loadDirectories deduplicates paths and commits all directory updates in a single set", async () => {
    activateRepo("/repo-a");
    useWorkspaceStore.setState({ activeRepo: "/repo-a" });
    mockedListDirectory.mockImplementation(async (_repo, relDir) => [makeEntry(`${relDir || "root"}/file.ts`)]);

    let notifications = 0;
    const unsub = useWorkspaceStore.subscribe(() => { notifications += 1; });

    await useWorkspaceStore.getState().loadDirectories(["", "src", "src", "docs"]);

    expect(mockedListDirectory).toHaveBeenCalledTimes(3);
    expect(notifications).toBe(1);
    expect(Object.keys(useWorkspaceStore.getState().directoryChildren).sort()).toEqual(["", "docs", "src"]);
    unsub();
  });

  it("openRepo resets coordinator, loads expanded dirs in parallel, and uses statRepoPaths once", async () => {
    activateRepo("/repo-other");
    saveRepoSession({
      repoPath: "/repo-a",
      updatedAt: Date.now(),
      tabs: [
        { type: "source", path: "alive.ts", title: "alive.ts" },
        { type: "source", path: "dead.ts", title: "dead.ts" },
        { type: "working-diff", path: "diff.ts", title: "diff.ts", oldPath: null },
      ],
      recentTabs: [
        { type: "source", path: "alive.ts", title: "alive.ts" },
        { type: "source", path: "dead-recent.ts", title: "dead-recent.ts" },
      ],
      activeTabId: null,
      previewTabId: null,
      expandedDirs: ["src", "src/utils"],
      showIgnored: false,
      sidebarMode: "project",
      sidebarVisible: true,
      logVisible: false,
    });

    refreshCoordinator.markSelfMutation("/repo-a", ["status"], ["stale.ts"]);
    mockedStatRepoPaths.mockResolvedValueOnce([true, false, false]);
    mockedListDirectory.mockImplementation(async (_repo, relDir) => [makeEntry(`${relDir || "root"}/item.ts`)]);

    const ok = await useWorkspaceStore.getState().openRepo("/repo-a");
    expect(ok).toBe(true);

    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", ["stale.ts"])).toBe(false);
    expect(mockedReadTextFile).not.toHaveBeenCalled();
    expect(mockedStatRepoPaths).toHaveBeenCalledTimes(1);
    expect(mockedStatRepoPaths).toHaveBeenCalledWith("/repo-a", ["alive.ts", "dead.ts", "dead-recent.ts"]);

    expect(useEditorStore.getState().tabs.map((t) => t.path)).toEqual(["alive.ts", "diff.ts"]);
    expect(useEditorStore.getState().recentFiles.map((t) => t.path)).toEqual(["alive.ts"]);
    expect(mockedListDirectory).toHaveBeenCalledTimes(3);
    expect(Object.keys(useWorkspaceStore.getState().directoryChildren).sort()).toEqual(["", "src", "src/utils"]);
  });

  it("revealInProject expands all missing ancestors and loads missing dirs in parallel", async () => {
    activateRepo("/repo-a");
    useWorkspaceStore.setState({
      activeRepo: "/repo-a",
      expandedDirs: ["src"],
      directoryChildren: { "": [makeEntry("src", true)], src: [makeEntry("src/a", true)] },
    });
    const resolvers = new Map<string, (entries: DirEntry[]) => void>();
    mockedListDirectory.mockImplementation((_repo, relDir = "") => new Promise<DirEntry[]>((resolve) => {
      resolvers.set(relDir, resolve);
    }));

    const pending = useWorkspaceStore.getState().revealInProject("src/a/b/file.ts");
    expect(useWorkspaceStore.getState().expandedDirs).toEqual(["src", "src/a", "src/a/b"]);
    expect(mockedListDirectory).toHaveBeenCalledTimes(2);

    resolvers.get("src/a")!([makeEntry("src/a/b", true)]);
    resolvers.get("src/a/b")!([makeEntry("src/a/b/file.ts")]);
    await pending;

    expect(useWorkspaceStore.getState().directoryChildren["src/a"]).toBeDefined();
    expect(useWorkspaceStore.getState().directoryChildren["src/a/b"]).toBeDefined();
    const firstReveal = useWorkspaceStore.getState().revealTarget;
    expect(firstReveal).toMatchObject({ path: "src/a/b/file.ts" });
    expect(firstReveal?.token).toBeGreaterThan(0);

    await useWorkspaceStore.getState().revealInProject("src/a/b/file.ts");
    const secondReveal = useWorkspaceStore.getState().revealTarget;
    expect(secondReveal?.path).toBe("src/a/b/file.ts");
    expect(secondReveal?.token).toBeGreaterThan(firstReveal!.token);

    useWorkspaceStore.getState().setSidebarMode("commit");
    expect(useWorkspaceStore.getState().revealTarget).toBeNull();
  });

  it("loadDirectories discards stale results when showIgnored changes mid-flight", async () => {
    activateRepo("/repo-a");
    useWorkspaceStore.setState({ activeRepo: "/repo-a", showIgnored: false });
    let resolveDir!: (entries: DirEntry[]) => void;
    mockedListDirectory.mockImplementationOnce(() => new Promise((resolve) => { resolveDir = resolve; }));

    const pending = useWorkspaceStore.getState().loadDirectories(["src"]);
    useWorkspaceStore.setState({ showIgnored: true });
    resolveDir([makeEntry("src/ignored-stale.ts")]);
    await pending;

    expect(useWorkspaceStore.getState().directoryChildren["src"]).toBeUndefined();
  });
});
