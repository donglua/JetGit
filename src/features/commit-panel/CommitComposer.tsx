import {
  ChevronDown, GitCommitHorizontal, LoaderCircle, ShieldCheck, SlidersHorizontal, Sparkles, Square, Undo2, Upload,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { Button, Checkbox, fieldClassName, IconButton, menuClassName, menuItemClassName } from "../../components/ui";
import { findingCounts, useAiStore } from "../../stores/aiStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { profileLabel, resolveEffectiveProfile } from "../../utils/aiPresets";
import { formatShortcut } from "../../utils/platform";
import {
  resolveCommitComposerShortcut,
  stepCommitHistory,
  type CommitHistoryNavigationState,
} from "../../utils/shortcuts";

export default function CommitComposer() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const selectionMap = useGitStore((state) => state.selectionMap);
  const commitMessage = useGitStore((state) => state.commitMessage);
  const amend = useGitStore((state) => state.amend);
  const recentMessages = useGitStore((state) => state.recentMessages);
  const busyAction = useGitStore((state) => state.busyAction);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modelMenuAt, setModelMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [optionsMenuAt, setOptionsMenuAt] = useState<{ x: number; y: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const aiConfig = useAiStore((state) => state.config);
  const commitGenerating = useAiStore((state) => state.commitGenerating);
  const commitMeta = useAiStore((state) => state.commitMeta);
  const previousDraft = useAiStore((state) => state.previousDraft);
  const reviewStatus = useAiStore((state) => state.reviewStatus);
  const preCommitChecking = useAiStore((state) => state.preCommitChecking);
  const reviewResult = useAiStore((state) => state.reviewResult);
  const dismissedFindingIds = useAiStore((state) => state.dismissedFindingIds);
  const commitProfileOverrideId = useAiStore((state) => state.commitProfileOverrideId);
  const historyNavRef = useRef<CommitHistoryNavigationState & { appliedMessage: string | null }>({
    index: -1,
    draft: "",
    appliedMessage: null,
  });

  const specialState = status?.state === "merging" || status?.state === "cherryPicking" || status?.state === "reverting" || status?.state === "rebasing";
  const amendDisabled = !repo || status?.isUnbornHead || specialState || !!busyAction;
  const disabled = !repo || !status?.isGitRepo || status.state === "rebasing" || !commitMessage.trim() || !!busyAction || (status?.conflicts.length ?? 0) > 0;

  const profiles = aiConfig?.profiles ?? [];
  const preferences = aiConfig?.preferences;
  const hasProfiles = profiles.length > 0;
  const activeCommitProfile = resolveEffectiveProfile(profiles, commitProfileOverrideId, preferences?.defaultCommitProfileId ?? null);
  const checkedCount = status
    ? [...status.changes, ...status.untracked, ...status.conflicts]
        .filter((file) => (selectionMap[file.path]?.kind ?? "full") !== "none").length
    : 0;
  const aiDisabled = !repo || !status?.isGitRepo || checkedCount === 0 || commitGenerating || !!busyAction;
  const findings = findingCounts(reviewResult, dismissedFindingIds);
  const reviewing = reviewStatus === "running";

  /** AI actions need a model; without one they route the user to Settings. */
  const requireProfile = (): boolean => {
    if (hasProfiles) return true;
    useSettingsStore.getState().openSettings("ai");
    return false;
  };

  const generate = () => {
    if (!repo || !requireProfile()) return;
    void useAiStore.getState().generateCommitMessage(repo);
  };

  const review = () => {
    if (!repo || !requireProfile()) return;
    useWorkspaceStore.getState().setAiReviewVisible(true);
    // A current review is only re-run when asked, so opening the panel is cheap.
    const fresh = reviewResult && !useAiStore.getState().reviewStale;
    if (!reviewing && !fresh) void useAiStore.getState().runReview(repo);
  };

  const resetHistoryNav = () => {
    historyNavRef.current = { index: -1, draft: "", appliedMessage: null };
  };

  useEffect(() => {
    resetHistoryNav();
    setHistoryOpen(false);
  }, [repo]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const action = resolveCommitComposerShortcut({
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      key: event.key,
      code: event.code,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.nativeEvent.keyCode,
    }, { historyOpen });
    if (!action) return;

    if (action === "close-history") {
      event.preventDefault();
      event.stopPropagation();
      setHistoryOpen(false);
      textareaRef.current?.focus();
      return;
    }

    if (action === "ai-generate") {
      event.preventDefault();
      if (!aiDisabled) generate();
      return;
    }

    if (action === "commit" || action === "commit-push") {
      event.preventDefault();
      if (!disabled && repo) {
        void useGitStore.getState().commitWithReview(repo, action === "commit-push");
      }
      return;
    }

    if (action === "toggle-amend") {
      event.preventDefault();
      if (!amendDisabled && repo) {
        void useGitStore.getState().setAmend(repo, !amend);
      }
      return;
    }

    if (action === "history-prev" || action === "history-next") {
      if (recentMessages.length === 0) return;
      event.preventDefault();
      const activeNav: CommitHistoryNavigationState = commitMessage === historyNavRef.current.appliedMessage
        ? { index: historyNavRef.current.index, draft: historyNavRef.current.draft }
        : { index: -1, draft: "" };
      const step = stepCommitHistory(
        activeNav,
        action === "history-prev" ? "prev" : "next",
        commitMessage,
        recentMessages,
      );
      if (!step) return;
      historyNavRef.current = { ...step.state, appliedMessage: step.message };
      useGitStore.getState().setCommitMessage(step.message);
    }
  };

  const commitShortcut = formatShortcut("Mod+Enter");
  const commitKShortcut = formatShortcut("Mod+K");
  const commitPushShiftShortcut = formatShortcut("Shift+Mod+Enter");
  const commitPushAltShortcut = formatShortcut("Alt+Mod+Enter");
  const commitPushKShortcut = formatShortcut("Alt+Mod+K");
  const historyPrevShortcut = formatShortcut("Alt+Up");
  const historyNextShortcut = formatShortcut("Alt+Down");
  const amendShortcut = formatShortcut("Alt+A");
  const generateShortcut = formatShortcut("Alt+G");
  const reviewShortcut = formatShortcut("Mod+8");

  return <section aria-label="Commit composer" onKeyDown={handleKeyDown} className="relative shrink-0 border-t border-line bg-chrome p-3">
    <div className="mb-2 flex min-h-6 flex-wrap items-center justify-between gap-1">
      <label htmlFor="commit-message" className="min-w-0 truncate text-xs font-medium text-secondary">Commit message</label>
      <div className="ml-auto flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="xs"
          className="max-w-24 text-[11px] text-muted!"
          title={activeCommitProfile ? `Model: ${profileLabel(activeCommitProfile)}` : "Configure an AI model"}
          aria-haspopup="menu"
          onClick={(event) => {
            if (!hasProfiles) { useSettingsStore.getState().openSettings("ai"); return; }
            const rect = event.currentTarget.getBoundingClientRect();
            setModelMenuAt({ x: rect.left, y: rect.bottom });
          }}
        >
          <span className="truncate">{activeCommitProfile ? profileLabel(activeCommitProfile) : "Setup AI"}</span>
        </Button>
        <IconButton
          label={commitGenerating ? "Stop generating" : `Generate commit message (${generateShortcut})`}
          size="sm"
          disabled={commitGenerating ? !repo : aiDisabled}
          onClick={() => commitGenerating ? void useAiStore.getState().cancelCommitGeneration() : generate()}
          className={commitGenerating ? "text-danger" : "text-muted"}
        >
          {commitGenerating ? <Square size={12} /> : <Sparkles size={13} />}
        </IconButton>
        <span className="relative inline-flex">
          <IconButton
            label={`AI Review (${reviewShortcut})`}
            size="sm"
            disabled={!repo || !status?.isGitRepo || checkedCount === 0 || reviewing}
            onClick={review}
            className={findings.total > 0 ? "text-warning" : "text-muted"}
          >
            {reviewing ? <LoaderCircle size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
          </IconButton>
          {findings.total > 0 && <span
            className={`pointer-events-none absolute -right-1 -top-1 min-w-3.5 rounded-full px-1 text-center font-mono text-[9px] leading-3.5 text-white ${findings.errors > 0 ? "bg-danger" : "bg-warning"}`}
            aria-label={`${findings.total} open findings`}
          >{findings.total}</span>}
        </span>
        <IconButton
          label="Commit options"
          size="sm"
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setOptionsMenuAt({ x: rect.left, y: rect.bottom });
          }}
          className="text-muted"
        >
          <SlidersHorizontal size={13} />
        </IconButton>
        <Button
          variant="ghost"
          size="xs"
          title={`Recent commit messages (${historyPrevShortcut} / ${historyNextShortcut})`}
          onClick={() => setHistoryOpen(!historyOpen)}
          aria-expanded={historyOpen}
          aria-haspopup="menu"
          className="text-[11px] text-muted!"
        >
          <ChevronDown size={12} className={`transition-transform duration-150 ${historyOpen ? "rotate-180" : ""}`} />
        </Button>
      </div>
    </div>
    {/* Amend rewrites the previous commit, so the field itself carries the warning
        tone rather than relying on the checkbox alone to signal the mode. */}
    <textarea
      ref={textareaRef}
      id="commit-message"
      value={commitMessage}
      onChange={(event) => {
        resetHistoryNav();
        useGitStore.getState().setCommitMessage(event.target.value);
        // Typing over generated text means the Undo offer no longer applies.
        if (useAiStore.getState().previousDraft !== null && !useAiStore.getState().commitGenerating) {
          useAiStore.setState({ previousDraft: null });
        }
      }}
      placeholder="Describe what changed and why"
      className={`h-24 resize-none px-3 py-2 leading-5 select-text ${fieldClassName}${amend ? " border-warning! focus:border-warning! focus:ring-warning/25!" : ""}`}
    />
    {(commitGenerating || previousDraft !== null) && <div className="mt-1 flex min-h-5 items-center gap-1.5 text-[11px] text-muted">
      {commitGenerating
        ? <><LoaderCircle size={11} className="animate-spin shrink-0" /><span className="truncate">Generating with {commitMeta?.model ?? activeCommitProfile?.model ?? "the selected model"}…</span></>
        : <>
          <Sparkles size={11} className="shrink-0" />
          <span className="min-w-0 truncate">Generated by {commitMeta?.profileName ?? "AI"} · {commitMeta?.fileCount ?? checkedCount} files</span>
          <button type="button" onClick={() => useAiStore.getState().restorePreviousDraft()} className="hit-target ml-auto inline-flex shrink-0 items-center gap-0.5 font-medium text-accent-text transition-colors duration-150 hover:underline">
            <Undo2 size={10} />Undo
          </button>
        </>}
    </div>}
    <div className="mt-2 flex min-h-5 items-center gap-2 text-ui leading-snug">
      <label
        title={`Amend previous commit (${amendShortcut})`}
        className={`hit-target flex min-w-0 flex-1 cursor-pointer items-center gap-2 ${amend && !amendDisabled ? "text-warning" : "text-secondary"} ${amendDisabled ? "cursor-default opacity-40" : ""}`}
      >
        <Checkbox checked={amend} disabled={amendDisabled} onChange={(event) => repo && void useGitStore.getState().setAmend(repo, event.target.checked)} />
        <span className="min-w-0 break-words">Amend previous commit</span>
      </label>
      <kbd className="ml-auto shrink-0 font-mono text-[10px] text-muted" title={`Commit (${commitShortcut} / ${commitKShortcut})`}>{commitShortcut}</kbd>
    </div>
    {historyOpen && <div role="menu" aria-label="Recent commit messages" className={`absolute bottom-full right-3 z-30 mb-2 max-h-56 w-[calc(100%-24px)] overflow-auto ${menuClassName}`}>
      <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-muted">Recent messages</div>
      {recentMessages.length ? recentMessages.map((message, index) => <button role="menuitem" key={`${index}:${message}`} onClick={() => { resetHistoryNav(); useGitStore.getState().setCommitMessage(message); setHistoryOpen(false); textareaRef.current?.focus(); }} className={menuItemClassName} title={message}><span className="truncate">{message.split("\n")[0]}</span></button>) : <div className="px-2.5 py-3 text-center text-ui text-muted">No recent messages</div>}
    </div>}
    {modelMenuAt && <ContextMenu
      x={modelMenuAt.x}
      y={modelMenuAt.y}
      label="Commit model"
      onClose={() => setModelMenuAt(null)}
      items={[
        ...profiles.map<MenuItem>((profile) => ({
          id: `profile-${profile.id}`,
          label: profile.name,
          checked: activeCommitProfile?.id === profile.id,
          onSelect: () => useAiStore.getState().setCommitProfileOverride(profile.id),
        })),
        { type: "separator", id: "sep-ai" },
        { id: "configure-ai", label: "Configure AI Models…", onSelect: () => useSettingsStore.getState().openSettings("ai") },
      ]}
    />}

    {optionsMenuAt && <ContextMenu
      x={optionsMenuAt.x}
      y={optionsMenuAt.y}
      label="Commit options"
      onClose={() => setOptionsMenuAt(null)}
      items={[
        {
          id: "review-before-commit",
          label: "Review before commit",
          checked: preferences?.reviewBeforeCommit ?? false,
          onSelect: () => { if (preferences) void useAiStore.getState().updatePreferences({ ...preferences, reviewBeforeCommit: !preferences.reviewBeforeCommit }); },
        },
        {
          id: "conventional-commits",
          label: "Conventional Commits",
          checked: preferences?.conventionalCommits ?? false,
          onSelect: () => { if (preferences) void useAiStore.getState().updatePreferences({ ...preferences, conventionalCommits: !preferences.conventionalCommits }); },
        },
        { type: "separator", id: "sep-options" },
        { id: "ai-settings", label: "AI Settings…", onSelect: () => useSettingsStore.getState().openSettings("ai") },
      ]}
    />}

    <div className="mt-3 flex flex-wrap gap-2">
      {/* Amend rewrites the previous commit, so the primary action stops looking like
          an ordinary commit: same handler/disabled logic, warning tone + explicit label. */}
      <Button variant="primary" className={`flex-1 overflow-hidden whitespace-nowrap${amend ? " border-warning! bg-warning/15! text-warning! hover:border-warning/70! hover:bg-warning/25!" : ""}`} disabled={disabled || preCommitChecking} title={amend ? `Amend previous commit (${commitShortcut} / ${commitKShortcut})` : `Commit (${commitShortcut} / ${commitKShortcut})`} onClick={() => repo && void useGitStore.getState().commitWithReview(repo)}>
        {busyAction === "commit" || preCommitChecking ? <LoaderCircle size={14} className="animate-spin" /> : <GitCommitHorizontal size={14} strokeWidth={1.8} />}{preCommitChecking ? "Reviewing…" : amend ? "Amend Commit" : "Commit"}
      </Button>
      <Button variant="secondary" className="flex-1 overflow-hidden whitespace-nowrap" disabled={disabled || preCommitChecking} title={`Commit & Push (${commitPushShiftShortcut} / ${commitPushAltShortcut} / ${commitPushKShortcut})`} onClick={() => repo && void useGitStore.getState().commitWithReview(repo, true)}>
        {busyAction === "commit-push" ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} strokeWidth={1.8} />}Commit &amp; Push
      </Button>
    </div>
  </section>;
}
