import { create } from "zustand";
import { api } from "../api/tauri";
import {
  asAppError, type AiConfigView, type AiPreferences, type AiReviewResult, type AiSkippedFile,
  type AiStreamEvent, type AiTestResult, type AppErrorPayload, type ReviewFinding, type ReviewSeverity,
  type UpsertAiProfileInput,
} from "../types/ipc";
import { resolveEffectiveProfile } from "../utils/aiPresets";
import { useGitStore } from "./gitStore";
import { notify } from "./notificationStore";

export type ReviewStatus = "idle" | "running" | "done" | "error";
export type SeverityFilter = "all" | ReviewSeverity;

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  error?: boolean;
}

export interface CommitMeta {
  profileName: string;
  model: string;
  fileCount: number;
}

interface AiState {
  config: AiConfigView | null;
  configLoaded: boolean;
  commitProfileOverrideId: string | null;
  reviewProfileOverrideId: string | null;

  commitGenerating: boolean;
  commitRequestId: string | null;
  commitMeta: CommitMeta | null;
  commitStreamingText: string;
  previousDraft: string | null;

  reviewStatus: ReviewStatus;
  preCommitChecking: boolean;
  reviewRequestId: string | null;
  reviewStreamingChars: number;
  reviewResult: AiReviewResult | null;
  reviewError: AppErrorPayload | null;
  reviewStale: boolean;
  dismissedFindingIds: Record<string, true>;
  severityFilter: SeverityFilter;
  showDismissed: boolean;

  chatMessages: AiChatMessage[];
  chatStreaming: boolean;
  chatRequestId: string | null;

  loadConfig: () => Promise<void>;
  applyExternalConfig: (config: AiConfigView) => void;
  upsertProfile: (input: UpsertAiProfileInput) => Promise<boolean>;
  deleteProfile: (profileId: string) => Promise<boolean>;
  updatePreferences: (preferences: AiPreferences) => Promise<boolean>;
  testProfile: (input: UpsertAiProfileInput) => Promise<AiTestResult>;
  listModels: (input: UpsertAiProfileInput) => Promise<{ models: string[]; error: string | null }>;
  setCommitProfileOverride: (profileId: string | null) => void;
  setReviewProfileOverride: (profileId: string | null) => void;

  generateCommitMessage: (repoPath: string) => Promise<void>;
  cancelCommitGeneration: () => Promise<void>;
  restorePreviousDraft: () => void;

  runReview: (repoPath: string, options?: { force?: boolean }) => Promise<boolean>;
  /**
   * Resolves with the review that is already running, if any, so the commit gate
   * can wait for it rather than cancelling and paying for a second one.
   */
  awaitRunningReview: () => Promise<boolean> | null;
  cancelReview: () => Promise<void>;
  clearReview: () => void;
  dismissFinding: (id: string) => void;
  restoreFinding: (id: string) => void;
  setSeverityFilter: (filter: SeverityFilter) => void;
  setShowDismissed: (show: boolean) => void;
  markReviewStale: () => void;

  sendFollowup: (repoPath: string, message: string) => Promise<void>;
  cancelFollowup: () => Promise<void>;
  clearFollowup: () => void;

  resetRepoSession: () => void;
  cancelAll: () => void;
}

const EMPTY_SESSION = {
  commitGenerating: false,
  commitRequestId: null,
  commitMeta: null,
  commitStreamingText: "",
  previousDraft: null,
  reviewStatus: "idle" as ReviewStatus,
  preCommitChecking: false,
  reviewRequestId: null,
  reviewStreamingChars: 0,
  reviewResult: null,
  reviewError: null,
  reviewStale: false,
  dismissedFindingIds: {},
  severityFilter: "all" as SeverityFilter,
  showDismissed: false,
  chatMessages: [],
  chatStreaming: false,
  chatRequestId: null,
};

let chatSeq = 0;
/** The review currently streaming, if any; see `awaitRunningReview`. */
let runningReview: Promise<boolean> | null = null;
const nextChatId = () => `msg-${++chatSeq}`;

export const useAiStore = create<AiState>((set, get) => {
  /** Cancels a request server-side, ignoring "already finished" responses. */
  const cancelRequest = (requestId: string | null) => {
    if (requestId) void api.aiCancelRequest(requestId).catch(() => {});
  };

  /** Profiles are configured but which one a role resolves to is the backend's call. */
  const activeProfile = (role: "commit" | "review") => {
    const config = get().config;
    if (!config) return null;
    const preferences = config.preferences;
    return role === "commit"
      ? resolveEffectiveProfile(config.profiles, get().commitProfileOverrideId, preferences.defaultCommitProfileId)
      : resolveEffectiveProfile(config.profiles, get().reviewProfileOverrideId, preferences.defaultReviewProfileId);
  };

  /**
   * A stream failure surfaces through both the channel and the invoke promise.
   * `AI_CANCELLED` is the user stopping the request, so it must stay silent.
   */
  const handleStreamError = (error: AppErrorPayload, apply: (error: AppErrorPayload) => void) => {
    if (error.code === "AI_CANCELLED") return;
    apply(error);
  };

  const selectionsFor = (repoPath: string) => {
    void repoPath;
    return useGitStore.getState().buildCommitSelections();
  };

  return {
    config: null,
    configLoaded: false,
    commitProfileOverrideId: null,
    reviewProfileOverrideId: null,
    ...EMPTY_SESSION,

    loadConfig: async () => {
      try {
        const config = await api.aiGetConfig();
        set({ config, configLoaded: true });
      } catch (error) {
        // A missing config file is not a user-facing failure; the AI UI simply
        // shows its empty state until a profile is added.
        set({ configLoaded: true });
        void error;
      }
    },
    applyExternalConfig: (config) => set({ config, configLoaded: true }),
    upsertProfile: async (input) => {
      try {
        const config = await api.aiUpsertProfile(input);
        set({ config, configLoaded: true });
        return true;
      } catch (error) {
        useGitStore.setState({ errorToast: asAppError(error) });
        return false;
      }
    },
    deleteProfile: async (profileId) => {
      try {
        const config = await api.aiDeleteProfile(profileId);
        set((state) => ({
          config,
          configLoaded: true,
          commitProfileOverrideId: state.commitProfileOverrideId === profileId ? null : state.commitProfileOverrideId,
          reviewProfileOverrideId: state.reviewProfileOverrideId === profileId ? null : state.reviewProfileOverrideId,
        }));
        return true;
      } catch (error) {
        useGitStore.setState({ errorToast: asAppError(error) });
        return false;
      }
    },
    updatePreferences: async (preferences) => {
      try {
        const config = await api.aiUpdatePreferences(preferences);
        set({ config, configLoaded: true });
        return true;
      } catch (error) {
        useGitStore.setState({ errorToast: asAppError(error) });
        return false;
      }
    },
    testProfile: async (input) => {
      try {
        return await api.aiTestProfile(input);
      } catch (error) {
        return {
          ok: false,
          latencyMs: 0,
          model: input.model,
          message: asAppError(error).message,
        };
      }
    },
    listModels: async (input) => {
      try {
        return { models: await api.aiListModels(input), error: null };
      } catch (error) {
        return { models: [], error: asAppError(error).message };
      }
    },
    setCommitProfileOverride: (commitProfileOverrideId) => set({ commitProfileOverrideId }),
    setReviewProfileOverride: (reviewProfileOverrideId) => set({ reviewProfileOverrideId }),

    generateCommitMessage: async (repoPath) => {
      const profile = activeProfile("commit");
      if (!profile) {
        notify({ tone: "info", title: "Add an AI model first", message: "Configure a model profile to generate commit messages." });
        return;
      }
      const selections = selectionsFor(repoPath);
      if (selections.length === 0) return;

      await get().cancelCommitGeneration();
      const previousDraft = useGitStore.getState().commitMessage;
      const requestId = `commit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      // Generated text replaces the draft; the store keeps the old one so the
      // user can undo after the stream.
      const draftBefore = previousDraft.trim() ? previousDraft : null;
      set({
        commitGenerating: true,
        commitRequestId: requestId,
        commitStreamingText: "",
        commitMeta: null,
        previousDraft: draftBefore,
      });
      useGitStore.getState().setCommitMessage("");

      const append = (text: string) => {
        if (get().commitRequestId !== requestId) return;
        const next = get().commitStreamingText + text;
        set({ commitStreamingText: next });
        useGitStore.getState().setCommitMessage(next);
      };

      try {
        await api.aiGenerateCommit(repoPath, {
          requestId, profileId: profile.id, selections, amend: useGitStore.getState().amend,
        }, (event: AiStreamEvent) => {
          if (get().commitRequestId !== requestId) return;
          if (event.event === "meta") {
            set({
              commitMeta: {
                profileName: event.data.profileName,
                model: event.data.model,
                fileCount: event.data.diffStats?.includedFiles ?? selections.length,
              },
            });
          } else if (event.event === "delta") {
            append(event.data.text);
          } else if (event.event === "done") {
            const finalText = event.data.text || get().commitStreamingText;
            useGitStore.getState().setCommitMessage(finalText);
            set({ commitGenerating: false, commitRequestId: null, commitStreamingText: finalText });
          } else {
            handleStreamError({ code: event.data.code, message: event.data.message }, (payload) => {
              set({ commitGenerating: false, commitRequestId: null, commitStreamingText: "" });
              useGitStore.getState().setCommitMessage(payload.code === "AI_EMPTY_SELECTION" ? "" : previousDraft);
              useGitStore.setState({ errorToast: payload });
            });
          }
        });
      } catch (error) {
        const payload = asAppError(error);
        if (payload.code !== "AI_CANCELLED" && get().commitRequestId === requestId) {
          set({ commitGenerating: false, commitRequestId: null, commitStreamingText: "" });
          useGitStore.getState().setCommitMessage(previousDraft);
          useGitStore.setState({ errorToast: payload });
        }
      } finally {
        if (get().commitRequestId === requestId) set({ commitGenerating: false, commitRequestId: null });
      }
    },
    cancelCommitGeneration: async () => {
      const requestId = get().commitRequestId;
      if (!requestId) return;
      const hadStreamed = get().commitStreamingText.length > 0;
      const draft = get().previousDraft;
      if (!hadStreamed && draft !== null) {
        useGitStore.getState().setCommitMessage(draft);
        set({ commitGenerating: false, commitRequestId: null, previousDraft: null });
      } else {
        set({ commitGenerating: false, commitRequestId: null });
      }
      await api.aiCancelRequest(requestId).catch(() => false);
    },
    restorePreviousDraft: () => {
      const draft = get().previousDraft;
      if (draft === null) return;
      useGitStore.getState().setCommitMessage(draft);
      set({ previousDraft: null, commitStreamingText: "" });
    },

    awaitRunningReview: () => runningReview,
    runReview: async (repoPath, options = {}) => {
      const profile = activeProfile("review");
      if (!profile) {
        notify({ tone: "info", title: "Add an AI model first", message: "Configure a model profile to review changes." });
        return false;
      }
      const selections = selectionsFor(repoPath);
      if (selections.length === 0) return false;
      if (get().reviewStatus === "running" && !options.force) return false;

      await get().cancelReview();
      await get().cancelFollowup();
      const requestId = `review-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      set({
        reviewStatus: "running",
        reviewRequestId: requestId,
        reviewStreamingChars: 0,
        reviewError: null,
        reviewStale: false,
        // A stale review must not sit on screen looking like it covers this diff.
        reviewResult: null,
        dismissedFindingIds: {},
        chatMessages: [],
        chatStreaming: false,
        chatRequestId: null,
      });

      const run = (async (): Promise<boolean> => {
        let settled = false;
        try {
          await api.aiReviewChanges(repoPath, {
            requestId, profileId: profile.id, selections, amend: useGitStore.getState().amend,
          }, (event: AiStreamEvent) => {
            if (get().reviewRequestId !== requestId) return;
            if (event.event === "delta") {
              set((state) => ({ reviewStreamingChars: state.reviewStreamingChars + event.data.text.length }));
            } else if (event.event === "done") {
              settled = true;
              set({
                reviewStatus: "done",
                reviewRequestId: null,
                reviewResult: event.data.review ?? null,
                reviewError: event.data.review ? null : { code: "AI_EMPTY_REVIEW", message: "The model returned no review." },
              });
            } else if (event.event === "error") {
              settled = true;
              handleStreamError({ code: event.data.code, message: event.data.message }, (payload) => {
                set({ reviewStatus: "error", reviewRequestId: null, reviewError: payload });
              });
            }
          });
          // The channel reports cancellation as an error event; the command also
          // rejects. Only a run whose stream never settled is treated as stopped.
          return settled && get().reviewResult !== null;
        } catch (error) {
          const payload = asAppError(error);
          if (payload.code !== "AI_CANCELLED" && !settled && get().reviewRequestId === requestId) {
            set({ reviewStatus: "error", reviewRequestId: null, reviewError: payload });
          }
          return false;
        } finally {
          if (get().reviewRequestId === requestId) set({ reviewStatus: "idle", reviewRequestId: null });
        }
      })();

      runningReview = run;
      try {
        return await run;
      } finally {
        if (runningReview === run) runningReview = null;
      }
    },
    cancelReview: async () => {
      const requestId = get().reviewRequestId;
      if (!requestId) return;
      set({ reviewStatus: "idle", reviewRequestId: null });
      await api.aiCancelRequest(requestId).catch(() => false);
    },
    clearReview: () => {
      void get().cancelReview();
      set({
        reviewStatus: "idle",
        reviewResult: null,
        reviewError: null,
        reviewStale: false,
        reviewStreamingChars: 0,
        dismissedFindingIds: {},
        chatMessages: [],
        chatStreaming: false,
        chatRequestId: null,
      });
    },
    dismissFinding: (id) => set((state) => ({ dismissedFindingIds: { ...state.dismissedFindingIds, [id]: true } })),
    restoreFinding: (id) => set((state) => {
      const next = { ...state.dismissedFindingIds };
      delete next[id];
      return { dismissedFindingIds: next };
    }),
    setSeverityFilter: (severityFilter) => set({ severityFilter }),
    setShowDismissed: (showDismissed) => set({ showDismissed }),
    markReviewStale: () => {
      if (get().reviewResult) set({ reviewStale: true });
    },

    sendFollowup: async (repoPath, message) => {
      const text = message.trim();
      const result = get().reviewResult;
      if (!text || !result?.sessionId) return;
      const profile = activeProfile("review");
      if (!profile) return;
      await get().cancelFollowup();

      const requestId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const history = get().chatMessages
        .filter((entry) => !entry.streaming && !entry.error && entry.content.trim())
        .map((entry) => ({ role: entry.role, content: entry.content }));
      const assistantId = nextChatId();
      set((state) => ({
        chatStreaming: true,
        chatRequestId: requestId,
        chatMessages: [
          ...state.chatMessages,
          { id: nextChatId(), role: "user", content: text },
          { id: assistantId, role: "assistant", content: "", streaming: true },
        ],
      }));

      const appendAssistant = (chunk: string) => set((state) => ({
        chatMessages: state.chatMessages.map((entry) =>
          entry.id === assistantId ? { ...entry, content: entry.content + chunk } : entry),
      }));

      try {
        await api.aiReviewChat(repoPath, {
          requestId, sessionId: result.sessionId, profileId: profile.id, history, message: text,
        }, (event: AiStreamEvent) => {
          if (get().chatRequestId !== requestId) return;
          if (event.event === "delta") {
            appendAssistant(event.data.text);
          } else if (event.event === "done") {
            if (event.data.text) {
              const current = get().chatMessages.find((entry) => entry.id === assistantId)?.content ?? "";
              if (!current) appendAssistant(event.data.text);
            }
            set((state) => ({
              chatStreaming: false,
              chatRequestId: null,
              chatMessages: state.chatMessages.map((entry) =>
                entry.id === assistantId ? { ...entry, streaming: false } : entry),
            }));
          } else if (event.event === "error") {
            handleStreamError({ code: event.data.code, message: event.data.message }, (payload) => {
              set((state) => ({
                chatStreaming: false,
                chatRequestId: null,
                chatMessages: state.chatMessages.map((entry) =>
                  entry.id === assistantId
                    ? { ...entry, streaming: false, error: true, content: entry.content || `_${payload.message}_` }
                    : entry),
              }));
            });
          }
        });
      } catch (error) {
        const payload = asAppError(error);
        if (payload.code !== "AI_CANCELLED" && get().chatRequestId === requestId) {
          set((state) => ({
            chatStreaming: false,
            chatRequestId: null,
            chatMessages: state.chatMessages.map((entry) =>
              entry.id === assistantId
                ? { ...entry, streaming: false, error: true, content: entry.content || `_${payload.message}_` }
                : entry),
          }));
        }
      } finally {
        if (get().chatRequestId === requestId) set({ chatStreaming: false, chatRequestId: null });
      }
    },
    cancelFollowup: async () => {
      const requestId = get().chatRequestId;
      if (!requestId) return;
      set((state) => ({
        chatStreaming: false,
        chatRequestId: null,
        chatMessages: state.chatMessages.map((entry) => entry.streaming ? { ...entry, streaming: false } : entry),
      }));
      await api.aiCancelRequest(requestId).catch(() => false);
    },
    clearFollowup: () => {
      void get().cancelFollowup();
      set({ chatMessages: [], chatStreaming: false, chatRequestId: null });
    },

    resetRepoSession: () => {
      get().cancelAll();
      set({ ...EMPTY_SESSION });
    },
    cancelAll: () => {
      const { commitRequestId, reviewRequestId, chatRequestId } = get();
      cancelRequest(commitRequestId);
      cancelRequest(reviewRequestId);
      cancelRequest(chatRequestId);
      set({
        commitGenerating: false, commitRequestId: null,
        reviewStatus: get().reviewStatus === "running" ? "idle" : get().reviewStatus, reviewRequestId: null,
        chatStreaming: false, chatRequestId: null,
      });
    },
  };
});

/** Findings the user has not dismissed, in `error → warning → info` order. */
export function visibleFindings(
  result: AiReviewResult | null,
  dismissed: Record<string, true>,
  filter: SeverityFilter,
  showDismissed: boolean,
): ReviewFinding[] {
  if (!result) return [];
  const rank: Record<ReviewSeverity, number> = { error: 0, warning: 1, info: 2 };
  return result.findings
    .filter((finding) => showDismissed || !dismissed[finding.id])
    .filter((finding) => filter === "all" || finding.severity === filter)
    .slice()
    .sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/** Count of undismissed findings, split so the toolbar badge can pick a tone. */
export function findingCounts(result: AiReviewResult | null, dismissed: Record<string, true>) {
  const open = (result?.findings ?? []).filter((finding) => !dismissed[finding.id]);
  return {
    errors: open.filter((finding) => finding.severity === "error").length,
    warnings: open.filter((finding) => finding.severity === "warning").length,
    infos: open.filter((finding) => finding.severity === "info").length,
    total: open.length,
  };
}

export function countBySeverity(result: AiReviewResult | null, dismissed: Record<string, true>) {
  const counts: Record<ReviewSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const finding of result?.findings ?? []) {
    if (!dismissed[finding.id]) counts[finding.severity] += 1;
  }
  return counts;
}

/** Skipped files grouped for the coverage tooltip. */
export function describeSkippedFiles(skipped: AiSkippedFile[]): string {
  return skipped.map((file) => `${file.path} (${file.reason})`).join("\n");
}
