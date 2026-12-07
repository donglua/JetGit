import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/tauri";
import type { CommitDetail, CommitLogItem, RepoStatus } from "../../types/ipc";
import { refreshCoordinator } from "../../utils/refreshCoordinator";
import { useGitStore } from "../gitStore";
import { activateRepo } from "../repoSession";
import { useWorkspaceStore } from "../workspaceStore";

vi.mock("../../api/tauri", () => ({
  api: {
    getLogPage: vi.fn(),
    getStatus: vi.fn(),
    listBranches: vi.fn(),
    listTags: vi.fn(),
    listStashes: vi.fn(),
    getRecentCommitMessages: vi.fn(),
    rollbackFile: vi.fn(),
    deleteBranch: vi.fn(),
    dropStash: vi.fn(),
    deleteTag: vi.fn(),
  },
}));

const mockedGetLogPage = vi.mocked(api.getLogPage);
const mockedGetStatus = vi.mocked(api.getStatus);
const mockedListBranches = vi.mocked(api.listBranches);
const mockedListTags = vi.mocked(api.listTags);
const mockedListStashes = vi.mocked(api.listStashes);
const mockedGetRecentCommitMessages = vi.mocked(api.getRecentCommitMessages);
const mockedRollbackFile = vi.mocked(api.rollbackFile);
const mockedDeleteBranch = vi.mocked(api.deleteBranch);
const mockedDropStash = vi.mocked(api.dropStash);
const mockedDeleteTag = vi.mocked(api.deleteTag);

const defaultStatus: RepoStatus = {
  isGitRepo: true,
  repoRoot: "/repo-a",
  branch: "main",
  headOid: "hash-1",
  isUnbornHead: false,
  isDetached: false,
  upstream: null,
  ahead: 0,
  behind: 0,
  state: "normal",
  changes: [],
  untracked: [],
  conflicts: [],
};

const makeCommit = (n: number, refs: string[] = []): CommitLogItem => ({
  hash: `hash-${n}`,
  shortHash: `h${n}`,
  parents: n > 0 ? [`hash-${n - 1}`] : [],
  authorName: "Alice",
  authorEmail: "alice@example.com",
  timestamp: 1_700_000_000 + n,
  refs,
  subject: `commit ${n}`,
});

const makeDetail = (hash: string): CommitDetail => ({
  hash,
  parents: [],
  authorName: "Alice",
  authorEmail: "alice@example.com",
  timestamp: 1_700_000_000,
  fullMessage: "msg",
  files: [],
});

describe("gitStore loadLog behavior", () => {
  beforeEach(() => {
    activateRepo("/repo-a");
    refreshCoordinator.reset();
    mockedGetLogPage.mockReset();
    mockedGetStatus.mockReset().mockResolvedValue(defaultStatus);
    mockedListBranches.mockReset().mockResolvedValue([]);
    mockedListTags.mockReset().mockResolvedValue([]);
    mockedListStashes.mockReset().mockResolvedValue([]);
    mockedGetRecentCommitMessages.mockReset().mockResolvedValue([]);
    mockedRollbackFile.mockReset().mockResolvedValue(undefined);
    mockedDeleteBranch.mockReset().mockResolvedValue(undefined);
    mockedDropStash.mockReset().mockResolvedValue(undefined);
    mockedDeleteTag.mockReset().mockResolvedValue(undefined);
    useWorkspaceStore.setState({ logVisible: false });
    useGitStore.setState({
      status: defaultStatus,
      busyAction: null,
      logItems: [],
      selectedCommit: null,
      selectedHash: null,
      logLoading: false,
      logHasMore: true,
      logBranch: null,
      logSearch: "",
      logPath: null,
      logQueryKey: null,
      logStale: false,
    });
  });

  it("preserves existing logItems and selection during same-query refresh", async () => {
    const page = [makeCommit(2, ["HEAD -> main"]), makeCommit(1)];
    mockedGetLogPage.mockResolvedValueOnce(page);
    await useGitStore.getState().loadLog("/repo-a", true);

    useGitStore.setState({ selectedHash: "hash-1", selectedCommit: makeDetail("hash-1") });
    const initialRef = useGitStore.getState().logItems;

    let resolveRefresh!: (items: CommitLogItem[]) => void;
    mockedGetLogPage.mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));

    const pending = useGitStore.getState().loadLog("/repo-a", true);
    expect(useGitStore.getState().logLoading).toBe(true);
    expect(useGitStore.getState().logItems).toBe(initialRef);
    expect(useGitStore.getState().selectedHash).toBe("hash-1");

    resolveRefresh([makeCommit(2, ["HEAD -> main"]), makeCommit(1)]);
    await pending;

    expect(useGitStore.getState().logLoading).toBe(false);
    expect(useGitStore.getState().logItems).toBe(initialRef);
    expect(useGitStore.getState().selectedHash).toBe("hash-1");
    expect(useGitStore.getState().selectedCommit?.hash).toBe("hash-1");
  });

  it("keeps loaded pages when refreshing a 200-item list whose top 100 did not change", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeCommit(200 - i));
    const page2 = Array.from({ length: 100 }, (_, i) => makeCommit(100 - i));
    mockedGetLogPage.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);

    await useGitStore.getState().loadLog("/repo-a", true);
    await useGitStore.getState().loadLog("/repo-a", false);
    expect(useGitStore.getState().logItems).toHaveLength(200);

    mockedGetLogPage.mockResolvedValueOnce(page1.map((c) => ({ ...c })));
    await useGitStore.getState().loadLog("/repo-a", true);
    expect(useGitStore.getState().logItems).toHaveLength(200);
  });

  it("clears logItems when filter changes", async () => {
    mockedGetLogPage.mockResolvedValueOnce([makeCommit(1)]);
    await useGitStore.getState().loadLog("/repo-a", true);
    expect(useGitStore.getState().logItems).toHaveLength(1);

    let resolveFiltered!: (items: CommitLogItem[]) => void;
    mockedGetLogPage.mockImplementationOnce(() => new Promise((resolve) => { resolveFiltered = resolve; }));

    useGitStore.getState().setLogFilter("feature", "");
    const pending = useGitStore.getState().loadLog("/repo-a", true);
    expect(useGitStore.getState().logItems).toEqual([]);
    expect(useGitStore.getState().logLoading).toBe(true);

    resolveFiltered([makeCommit(2)]);
    await pending;
    expect(useGitStore.getState().logItems.map((c) => c.hash)).toEqual(["hash-2"]);
  });

  it("clears stale selection when refreshed commits no longer include selectedHash", async () => {
    mockedGetLogPage.mockResolvedValueOnce([makeCommit(2), makeCommit(1)]);
    await useGitStore.getState().loadLog("/repo-a", true);
    useGitStore.setState({ selectedHash: "hash-2", selectedCommit: makeDetail("hash-2") });

    mockedGetLogPage.mockResolvedValueOnce([makeCommit(1)]);
    await useGitStore.getState().loadLog("/repo-a", true);

    expect(useGitStore.getState().selectedHash).toBeNull();
    expect(useGitStore.getState().selectedCommit).toBeNull();
  });

  it("skips loadLog during refreshAll when logVisible is false and marks log stale", async () => {
    useWorkspaceStore.setState({ logVisible: false });
    mockedGetRecentCommitMessages.mockResolvedValueOnce(["feat: one"]);

    await useGitStore.getState().refreshAll("/repo-a");

    expect(mockedGetLogPage).not.toHaveBeenCalled();
    expect(useGitStore.getState().logStale).toBe(true);
    expect(mockedGetStatus).toHaveBeenCalledTimes(1);
    expect(mockedListBranches).toHaveBeenCalledTimes(1);
    expect(mockedListTags).toHaveBeenCalledTimes(1);
    expect(mockedListStashes).toHaveBeenCalledTimes(1);
    expect(mockedGetRecentCommitMessages).toHaveBeenCalledWith("/repo-a", 20);
    expect(useGitStore.getState().recentMessages).toEqual(["feat: one"]);
  });

  it("loads log during refreshAll when logVisible is true", async () => {
    useWorkspaceStore.setState({ logVisible: true });
    mockedGetLogPage.mockResolvedValueOnce([makeCommit(1)]);

    await useGitStore.getState().refreshAll("/repo-a");

    expect(mockedGetLogPage).toHaveBeenCalledTimes(1);
    expect(useGitStore.getState().logStale).toBe(false);
    expect(useGitStore.getState().logItems.map((c) => c.hash)).toEqual(["hash-1"]);
  });

  it("rollbackFiles rolls back every item, marks self-mutation, and refreshes status once", async () => {
    await useGitStore.getState().rollbackFiles("/repo-a", [
      { path: "src/a.ts", isUntracked: false },
      { path: "src/b.ts", isUntracked: true },
    ]);

    expect(mockedRollbackFile).toHaveBeenCalledTimes(2);
    expect(mockedRollbackFile).toHaveBeenNthCalledWith(1, "/repo-a", "src/a.ts", false);
    expect(mockedRollbackFile).toHaveBeenNthCalledWith(2, "/repo-a", "src/b.ts", true);
    expect(mockedGetStatus).toHaveBeenCalledTimes(1);
    expect(useGitStore.getState().busyAction).toBeNull();
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", ["src/a.ts"])).toBe(true);
  });

  it("rollbackFiles still refreshes status when a file rollback fails mid-batch", async () => {
    mockedRollbackFile
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("permission denied"));

    await useGitStore.getState().rollbackFiles("/repo-a", [
      { path: "src/a.ts", isUntracked: false },
      { path: "src/b.ts", isUntracked: false },
    ]);

    expect(mockedGetStatus).toHaveBeenCalledTimes(1);
    expect(useGitStore.getState().busyAction).toBeNull();
    expect(useGitStore.getState().errorToast?.message).toContain("permission denied");
  });

  it("deleteBranch, dropStash, and deleteTag narrow self-mutation suppression to refreshed scopes", async () => {
    await useGitStore.getState().deleteBranch("/repo-a", "feature/old");
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "branches", [".git/refs/heads/feature/old"])).toBe(true);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "log", [".git/refs/heads/feature/old"])).toBe(false);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", [".git/refs/heads/feature/old"])).toBe(false);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "tags", [".git/refs/heads/feature/old"])).toBe(false);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "stashes", [".git/refs/heads/feature/old"])).toBe(false);

    refreshCoordinator.reset();
    await useGitStore.getState().dropStash("/repo-a", "stash@{0}");
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "stashes", [".git/refs/stash"])).toBe(true);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "log", [".git/refs/stash"])).toBe(false);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", [".git/refs/stash"])).toBe(false);

    refreshCoordinator.reset();
    mockedGetLogPage.mockResolvedValueOnce([]);
    await useGitStore.getState().deleteTag("/repo-a", "v1.0.0");
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "tags", [".git/refs/tags/v1.0.0"])).toBe(true);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "log", [".git/refs/tags/v1.0.0"])).toBe(true);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "status", [".git/refs/tags/v1.0.0"])).toBe(false);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "branches", [".git/refs/tags/v1.0.0"])).toBe(false);
    expect(refreshCoordinator.shouldSuppressWatcher("/repo-a", "stashes", [".git/refs/tags/v1.0.0"])).toBe(false);
  });
});
