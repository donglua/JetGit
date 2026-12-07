import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/tauri";
import type { AiConfigView, AiDiffStats, AiReviewResult, AiStreamEvent } from "../../types/ipc";
import { useAiStore, findingCounts, visibleFindings } from "../aiStore";
import { useGitStore } from "../gitStore";
import { useNotificationStore } from "../notificationStore";
import { useWorkspaceStore } from "../workspaceStore";

vi.mock("../../api/tauri", () => ({
  api: {
    aiTestProfile: vi.fn(),
    aiListModels: vi.fn(),
    aiGenerateCommit: vi.fn(),
    aiReviewChanges: vi.fn(),
    aiReviewChat: vi.fn(),
    aiCancelRequest: vi.fn(),
    aiGetConfig: vi.fn(),
    aiComputeDiffHash: vi.fn(),
    executeCommit: vi.fn(),
    getStatus: vi.fn(),
    listBranches: vi.fn(),
    listTags: vi.fn(),
    listStashes: vi.fn(),
    getRecentCommitMessages: vi.fn(),
  },
}));

vi.mock("../../utils/refreshCoordinator", () => ({
  refreshCoordinator: { markSelfMutation: vi.fn(), runCoalesced: vi.fn(), reset: vi.fn() },
}));

const dialogMocks = vi.hoisted(() => ({ confirmAction: vi.fn() }));
vi.mock("../dialogStore", () => ({
  confirmAction: dialogMocks.confirmAction,
  promptAction: vi.fn(),
  chooseAction: vi.fn(),
}));

const mockedGenerate = vi.mocked(api.aiGenerateCommit);
const mockedReview = vi.mocked(api.aiReviewChanges);
const mockedChat = vi.mocked(api.aiReviewChat);
const mockedCancel = vi.mocked(api.aiCancelRequest);
const mockedDiffHash = vi.mocked(api.aiComputeDiffHash);
const mockedCommit = vi.mocked(api.executeCommit);
const mockedConfirm = dialogMocks.confirmAction;

const CONFIG: AiConfigView = {
  profiles: [{
    id: "p1", name: "Fast", provider: "openaiCompatible", baseUrl: "https://a.test/v1",
    model: "m1", hasApiKey: true, apiKeyPreview: "sk-···1234",
    temperature: null, maxTokens: null, timeoutSecs: null,
  }],
  preferences: {
    defaultCommitProfileId: "p1", defaultReviewProfileId: "p1", commitLanguage: "auto",
    conventionalCommits: true, includeRecentCommits: 8, reviewBeforeCommit: true,
    customCommitInstructions: "", customReviewInstructions: "",
  },
};

const DIFF_STATS: AiDiffStats = {
  includedFiles: 1, totalFiles: 1, truncatedFiles: [], skippedFiles: [], diffHash: "hash-1", charCount: 120,
};

const reviewWith = (severities: Array<"error" | "warning" | "info">): AiReviewResult => ({
  sessionId: "session-1",
  verdict: severities.includes("error") ? "highRisk" : "warning",
  summary: "Summary",
  findings: severities.map((severity, index) => ({
    id: `f${index + 1}`, severity, category: "bug", title: `Finding ${index + 1}`,
    file: "src/a.ts", line: 3, endLine: null, explanation: "Because reasons",
    suggestion: null, codeSnippet: null,
  })),
  rawMarkdown: null, diffStats: DIFF_STATS, profileName: "Fast", model: "m1", latencyMs: 100,
});

const seedGit = () => {
  useGitStore.setState({
    commitMessage: "",
    amend: false,
    busyAction: null,
    errorToast: null,
    selectionMap: { "src/a.ts": { kind: "full" } },
    status: {
      isGitRepo: true, repoRoot: "/repo", branch: "main", headOid: "abc", isUnbornHead: false,
      isDetached: false, upstream: null, ahead: 0, behind: 0, state: "normal",
      changes: [{ path: "src/a.ts", oldPath: null, kind: "modified", indexStatus: "M", worktreeStatus: "M", conflictCode: null }],
      untracked: [], conflicts: [],
    },
  });
};

const resetAi = () => useAiStore.setState({
  config: CONFIG,
  configLoaded: true,
  commitProfileOverrideId: null,
  reviewProfileOverrideId: null,
  commitGenerating: false,
  commitRequestId: null,
  commitMeta: null,
  commitStreamingText: "",
  previousDraft: null,
  reviewStatus: "idle",
  preCommitChecking: false,
  reviewRequestId: null,
  reviewStreamingChars: 0,
  reviewResult: null,
  reviewError: null,
  reviewStale: false,
  dismissedFindingIds: {},
  severityFilter: "all",
  showDismissed: false,
  chatMessages: [],
  chatStreaming: false,
  chatRequestId: null,
});

/** Replays a scripted event sequence through the channel callback. */
const scripted = (events: AiStreamEvent[]) => {
  mockedGenerate.mockImplementation(async (_repo, _request, onEvent) => {
    for (const event of events) onEvent(event);
  });
};

describe("aiStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedGit();
    resetAi();
    useNotificationStore.setState({ items: [] });
    useWorkspaceStore.setState({ activeRepo: "/repo", aiReviewVisible: false });
    mockedCancel.mockResolvedValue(true);
    mockedCommit.mockResolvedValue({ commitHash: "newhash1234", summary: "feat: ready" });
    mockedDiffHash.mockResolvedValue("hash-1");
  });

  it("streams commit message deltas and allows restoring previous draft", async () => {
    useGitStore.getState().setCommitMessage("wip");
    scripted([
      { event: "meta", data: { requestId: "r1", profileName: "Fast", model: "m1" } },
      { event: "delta", data: { requestId: "r1", text: "feat: " } },
      { event: "delta", data: { requestId: "r1", text: "add ai" } },
      { event: "done", data: { requestId: "r1", text: "feat: add ai", latencyMs: 12 } },
    ]);

    await useAiStore.getState().generateCommitMessage("/repo");

    expect(mockedGenerate).toHaveBeenCalledTimes(1);
    expect(useGitStore.getState().commitMessage).toBe("feat: add ai");
    expect(useAiStore.getState().commitMeta).toMatchObject({ profileName: "Fast", fileCount: 1 });

    useAiStore.getState().restorePreviousDraft();
    expect(useGitStore.getState().commitMessage).toBe("wip");
    expect(useAiStore.getState().previousDraft).toBeNull();
  });

  it("sends the checked selections and the amend flag to the backend", async () => {
    useGitStore.setState({ amend: true, selectionMap: { "src/a.ts": { kind: "none" } } });
    scripted([{ event: "done", data: { requestId: "r1", text: "chore: nothing", latencyMs: 1 } }]);
    await useAiStore.getState().generateCommitMessage("/repo");
    // Nothing is checked, so no request is made at all.
    expect(mockedGenerate).not.toHaveBeenCalled();

    useGitStore.setState({ selectionMap: { "src/a.ts": { kind: "full" } } });
    await useAiStore.getState().generateCommitMessage("/repo");
    expect(mockedGenerate.mock.calls[0]![1]).toMatchObject({
      amend: true,
      selections: [{ path: "src/a.ts", oldPath: null, mode: "full" }],
    });
  });

  it("cancels in-flight commit generation silently without error toast", async () => {
    mockedGenerate.mockImplementation(async (_repo, request, onEvent) => {
      onEvent({ event: "delta", data: { requestId: request.requestId, text: "feat: partial" } });
      // The user pressed Stop, which surfaces as AI_CANCELLED from the command.
      throw { code: "AI_CANCELLED", message: "AI request cancelled" };
    });

    await useAiStore.getState().generateCommitMessage("/repo");

    expect(useGitStore.getState().errorToast).toBeNull();
    expect(useAiStore.getState().commitGenerating).toBe(false);
    expect(useAiStore.getState().commitRequestId).toBeNull();
  });

  it("reuses a cached review when diffHash matches during commitWithReview", async () => {
    mockedDiffHash.mockResolvedValue("hash-1");
    useGitStore.getState().setCommitMessage("feat: ready");
    useAiStore.setState({ reviewResult: reviewWith(["warning"]), reviewError: null });

    const committed = await useGitStore.getState().commitWithReview("/repo");

    expect(mockedReview).not.toHaveBeenCalled();
    expect(mockedCommit).toHaveBeenCalledTimes(1);
    expect(committed).toBe(true);
  });

  it("runs a review when the cached diffHash is stale", async () => {
    mockedDiffHash.mockResolvedValue("hash-2");
    useGitStore.getState().setCommitMessage("feat: ready");
    useAiStore.setState({ reviewResult: reviewWith(["info"]), reviewError: null });
    mockedReview.mockImplementation(async (_repo, request, onEvent) => {
      onEvent({ event: "done", data: { requestId: request.requestId, text: "", review: reviewWith([]), latencyMs: 5 } });
    });

    await useGitStore.getState().commitWithReview("/repo");

    expect(mockedReview).toHaveBeenCalledTimes(1);
    expect(mockedCommit).toHaveBeenCalledTimes(1);
  });

  it("blocks commit on undismissed error findings and allows proceeding after dismiss", async () => {
    mockedDiffHash.mockResolvedValue("hash-1");
    useGitStore.getState().setCommitMessage("feat: risky");
    useAiStore.setState({ reviewResult: reviewWith(["error"]) });

    mockedConfirm.mockResolvedValue(false);
    expect(await useGitStore.getState().commitWithReview("/repo")).toBe(false);
    expect(mockedCommit).not.toHaveBeenCalled();
    expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({
      confirmLabel: "Commit Anyway", cancelLabel: "Review Issues", danger: true,
    }));

    useAiStore.getState().dismissFinding("f1");
    mockedConfirm.mockClear();
    expect(await useGitStore.getState().commitWithReview("/repo")).toBe(true);
    expect(mockedConfirm).not.toHaveBeenCalled();
    expect(mockedCommit).toHaveBeenCalledTimes(1);
  });

  it("lets an urgent commit through when the AI review fails", async () => {
    mockedDiffHash.mockResolvedValue("hash-3");
    useGitStore.getState().setCommitMessage("hotfix: urgent");
    mockedReview.mockImplementation(async (_repo, request, onEvent) => {
      onEvent({ event: "error", data: { requestId: request.requestId, code: "AI_AUTH_FAILED", message: "bad key" } });
    });
    mockedConfirm.mockResolvedValue(true);

    expect(await useGitStore.getState().commitWithReview("/repo")).toBe(true);
    expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "Skip Review & Commit" }));
    expect(mockedCommit).toHaveBeenCalledTimes(1);
  });

  it("waits for an already-running review instead of cancelling it or aborting silently", async () => {
    mockedDiffHash.mockResolvedValue("hash-1");
    useGitStore.getState().setCommitMessage("feat: ready");
    let finishReview: ((ok: boolean) => void) | null = null;
    mockedReview.mockImplementation(() => new Promise<void>((resolve) => {
      finishReview = () => resolve();
    }));

    // Start a review the way the panel's button would.
    const running = useAiStore.getState().runReview("/repo");
    await vi.waitFor(() => expect(useAiStore.getState().reviewStatus).toBe("running"));

    const commitPromise = useGitStore.getState().commitWithReview("/repo");
    await vi.waitFor(() => expect(finishReview).not.toBeNull());
    // The gate must not have started a second review.
    expect(mockedReview).toHaveBeenCalledTimes(1);

    useAiStore.setState({ reviewResult: reviewWith(["info"]), reviewStatus: "done" });
    finishReview!(true);
    await running;
    await commitPromise;
    expect(mockedReview).toHaveBeenCalledTimes(1);
  });

  it("reports a cancelled review instead of aborting the commit silently", async () => {
    mockedDiffHash.mockResolvedValue("hash-9");
    useGitStore.getState().setCommitMessage("feat: ready");
    mockedReview.mockImplementation(async () => {
      throw { code: "AI_CANCELLED", message: "AI request cancelled" };
    });

    expect(await useGitStore.getState().commitWithReview("/repo")).toBe(false);
    expect(mockedCommit).not.toHaveBeenCalled();
    // Silence here would look like a dead Commit button.
    expect(useNotificationStore.getState().items).toHaveLength(1);
    expect(useNotificationStore.getState().items[0]!.title).toBe("Commit cancelled");
  });

  it("drops the previous result when a re-review fails", async () => {
    useGitStore.getState().setCommitMessage("feat: ready");
    useAiStore.setState({ reviewResult: reviewWith(["error"]) });
    mockedReview.mockImplementation(async (_repo, request, onEvent) => {
      onEvent({ event: "error", data: { requestId: request.requestId, code: "AI_NETWORK_ERROR", message: "offline" } });
    });

    await useAiStore.getState().runReview("/repo");

    // Stale findings must not stay on screen as if they described this diff.
    expect(useAiStore.getState().reviewResult).toBeNull();
    expect(useAiStore.getState().reviewError).toMatchObject({ code: "AI_NETWORK_ERROR" });
  });

  it("skips the AI gate entirely when reviewBeforeCommit is off", async () => {
    useAiStore.setState({ config: { ...CONFIG, preferences: { ...CONFIG.preferences, reviewBeforeCommit: false } } });
    useGitStore.getState().setCommitMessage("chore: plain");
    await useGitStore.getState().commitWithReview("/repo");
    expect(mockedDiffHash).not.toHaveBeenCalled();
    expect(mockedCommit).toHaveBeenCalledTimes(1);
  });

  it("streams follow-up chat and cancels in-flight work on repo switch", async () => {
    useAiStore.setState({ reviewResult: reviewWith(["warning"]) });
    // A stream that never settles stands in for the repository switch happening
    // mid-answer; `resetRepoSession` must abort it rather than leak the request.
    mockedChat.mockImplementation(() => new Promise<void>(() => {}));

    void useAiStore.getState().sendFollowup("/repo", "Why?");
    await vi.waitFor(() => expect(useAiStore.getState().chatStreaming).toBe(true));
    expect(useAiStore.getState().chatMessages.map((entry) => entry.role)).toEqual(["user", "assistant"]);

    useAiStore.getState().resetRepoSession();
    expect(mockedCancel).toHaveBeenCalled();
    expect(useAiStore.getState().reviewResult).toBeNull();
    expect(useAiStore.getState().chatMessages).toEqual([]);
    expect(useAiStore.getState().chatStreaming).toBe(false);
  });

  it("appends a completed follow-up answer to the conversation", async () => {
    useAiStore.setState({ reviewResult: reviewWith(["warning"]) });
    mockedChat.mockImplementation(async (_repo, request, onEvent) => {
      onEvent({ event: "delta", data: { requestId: request.requestId, text: "It is about " } });
      onEvent({ event: "delta", data: { requestId: request.requestId, text: "the buffer." } });
      onEvent({ event: "done", data: { requestId: request.requestId, text: "It is about the buffer.", latencyMs: 9 } });
    });

    await useAiStore.getState().sendFollowup("/repo", "Why?");

    const messages = useAiStore.getState().chatMessages;
    expect(messages.map((entry) => entry.role)).toEqual(["user", "assistant"]);
    expect(messages[1]!.content).toBe("It is about the buffer.");
    expect(messages[1]!.streaming).toBe(false);
    expect(mockedChat.mock.calls[0]![1]).toMatchObject({ sessionId: "session-1", message: "Why?" });
  });

  it("marks the review stale when selections change and clears it on demand", () => {
    useAiStore.setState({ reviewResult: reviewWith(["info"]) });
    useGitStore.getState().toggleFile("src/a.ts");
    expect(useAiStore.getState().reviewStale).toBe(true);
    useAiStore.getState().clearReview();
    expect(useAiStore.getState().reviewResult).toBeNull();
    expect(useAiStore.getState().reviewStale).toBe(false);
  });

  it("applies an external config broadcast from another window", () => {
    useAiStore.getState().applyExternalConfig({ ...CONFIG, profiles: [] });
    expect(useAiStore.getState().config?.profiles).toEqual([]);
    expect(useAiStore.getState().configLoaded).toBe(true);
  });

  it("clears previous follow-up messages when starting a new review", async () => {
    useAiStore.setState({
      reviewResult: reviewWith(["warning"]),
      chatMessages: [{ id: "m1", role: "user", content: "old question" }],
    });
    mockedReview.mockImplementation(async (_repo, request, onEvent) => {
      onEvent({ event: "done", data: { requestId: request.requestId, text: "", review: reviewWith([]), latencyMs: 5 } });
    });

    await useAiStore.getState().runReview("/repo");

    expect(useAiStore.getState().chatMessages).toEqual([]);
  });

  it("omits failed follow-up turns from subsequent chat history", async () => {
    useAiStore.setState({ reviewResult: reviewWith(["warning"]) });
    mockedChat.mockImplementationOnce(async (_repo, request, onEvent) => {
      onEvent({ event: "error", data: { requestId: request.requestId, code: "AI_NETWORK_ERROR", message: "timeout" } });
    });
    await useAiStore.getState().sendFollowup("/repo", "first?");
    expect(useAiStore.getState().chatMessages[1]!.error).toBe(true);

    mockedChat.mockImplementationOnce(async (_repo, request, onEvent) => {
      onEvent({ event: "done", data: { requestId: request.requestId, text: "answer", latencyMs: 5 } });
    });
    await useAiStore.getState().sendFollowup("/repo", "second?");

    const sentHistory = mockedChat.mock.calls[1]![1].history;
    expect(sentHistory).toEqual([{ role: "user", content: "first?" }]);
  });

  it("restores the previous draft when commit generation is cancelled before the first delta", async () => {
    useGitStore.getState().setCommitMessage("existing draft");
    mockedGenerate.mockImplementation(() => new Promise<void>(() => {}));

    void useAiStore.getState().generateCommitMessage("/repo");
    await vi.waitFor(() => expect(useAiStore.getState().commitGenerating).toBe(true));
    expect(useGitStore.getState().commitMessage).toBe("");

    await useAiStore.getState().cancelCommitGeneration();
    expect(useGitStore.getState().commitMessage).toBe("existing draft");
    expect(useAiStore.getState().previousDraft).toBeNull();
  });

  it("returns inline failures from testProfile and listModels", async () => {
    vi.mocked(api.aiTestProfile).mockRejectedValueOnce({ code: "AI_AUTH_FAILED", message: "invalid key" });
    vi.mocked(api.aiListModels).mockRejectedValueOnce({ code: "AI_NETWORK_ERROR", message: "offline" });

    const input = {
      name: "Test", provider: "openaiCompatible" as const, baseUrl: "https://a.test/v1",
      model: "gpt-4o", apiKey: { mode: "keep" as const },
    };
    expect(await useAiStore.getState().testProfile(input)).toEqual({
      ok: false, latencyMs: 0, model: "gpt-4o", message: "invalid key",
    });
    expect(await useAiStore.getState().listModels(input)).toEqual({
      models: [], error: "offline",
    });
  });
});

describe("aiStore finding helpers", () => {
  it("orders visible findings by severity and honours dismiss + filter", () => {
    const result = reviewWith(["info", "error", "warning"]);
    expect(visibleFindings(result, {}, "all", false).map((finding) => finding.severity))
      .toEqual(["error", "warning", "info"]);
    expect(visibleFindings(result, {}, "warning", false).map((finding) => finding.id)).toEqual(["f3"]);
    // Dismissing the error leaves warning before info.
    expect(visibleFindings(result, { f2: true }, "all", false).map((finding) => finding.id)).toEqual(["f3", "f1"]);
    expect(visibleFindings(result, { f2: true }, "all", true)).toHaveLength(3);
    expect(visibleFindings(null, {}, "all", false)).toEqual([]);
  });

  it("counts undismissed findings for the toolbar badge", () => {
    const result = reviewWith(["error", "error", "warning"]);
    expect(findingCounts(result, {})).toMatchObject({ errors: 2, warnings: 1, total: 3 });
    expect(findingCounts(result, { f1: true })).toMatchObject({ errors: 1, total: 2 });
    expect(findingCounts(null, {})).toMatchObject({ total: 0 });
  });
});
