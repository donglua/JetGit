import { ChevronDown, GitCommitHorizontal, LoaderCircle, Upload } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, Checkbox, fieldClassName, menuClassName, menuItemClassName } from "../../components/ui";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { formatShortcut } from "../../utils/platform";
import {
  resolveCommitComposerShortcut,
  stepCommitHistory,
  type CommitHistoryNavigationState,
} from "../../utils/shortcuts";

export default function CommitComposer() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const commitMessage = useGitStore((state) => state.commitMessage);
  const amend = useGitStore((state) => state.amend);
  const recentMessages = useGitStore((state) => state.recentMessages);
  const busyAction = useGitStore((state) => state.busyAction);
  const [historyOpen, setHistoryOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const historyNavRef = useRef<CommitHistoryNavigationState & { appliedMessage: string | null }>({
    index: -1,
    draft: "",
    appliedMessage: null,
  });

  const specialState = status?.state === "merging" || status?.state === "cherryPicking" || status?.state === "reverting" || status?.state === "rebasing";
  const amendDisabled = !repo || status?.isUnbornHead || specialState || !!busyAction;
  const disabled = !repo || !status?.isGitRepo || status.state === "rebasing" || !commitMessage.trim() || !!busyAction || (status?.conflicts.length ?? 0) > 0;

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

    if (action === "commit" || action === "commit-push") {
      event.preventDefault();
      if (!disabled && repo) {
        void useGitStore.getState().commit(repo, action === "commit-push");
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

  return <section aria-label="Commit composer" onKeyDown={handleKeyDown} className="relative shrink-0 border-t border-line bg-chrome p-3">
    <div className="mb-2 flex h-6 items-center">
      <label htmlFor="commit-message" className="text-xs font-medium text-secondary">Commit message</label>
      <Button
        variant="ghost"
        size="xs"
        title={`Recent commit messages (${historyPrevShortcut} / ${historyNextShortcut})`}
        onClick={() => setHistoryOpen(!historyOpen)}
        aria-expanded={historyOpen}
        aria-haspopup="menu"
        className="ml-auto text-[11px] text-muted!"
      >
        History<ChevronDown size={12} className={`transition-transform duration-150 ${historyOpen ? "rotate-180" : ""}`} />
      </Button>
    </div>
    <textarea
      ref={textareaRef}
      id="commit-message"
      value={commitMessage}
      onChange={(event) => {
        resetHistoryNav();
        useGitStore.getState().setCommitMessage(event.target.value);
      }}
      placeholder="Describe what changed and why"
      className={`h-24 resize-none px-3 py-2 leading-5 select-text ${fieldClassName}`}
    />
    <div className="mt-2 flex h-5 items-center gap-3 text-ui">
      <label
        title={`Amend previous commit (${amendShortcut})`}
        className={`flex cursor-pointer items-center gap-2 text-secondary ${amendDisabled ? "cursor-default opacity-40" : ""}`}
      >
        <Checkbox checked={amend} disabled={amendDisabled} onChange={(event) => repo && void useGitStore.getState().setAmend(repo, event.target.checked)} />
        Amend previous commit
      </label>
      <kbd className="ml-auto font-mono text-[10px] text-muted" title={`Commit (${commitShortcut} / ${commitKShortcut})`}>{commitShortcut}</kbd>
    </div>
    {historyOpen && <div role="menu" aria-label="Recent commit messages" className={`absolute bottom-full right-3 z-30 mb-2 max-h-56 w-[calc(100%-24px)] overflow-auto ${menuClassName}`}>
      <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-muted">Recent messages</div>
      {recentMessages.length ? recentMessages.map((message, index) => <button role="menuitem" key={`${index}:${message}`} onClick={() => { resetHistoryNav(); useGitStore.getState().setCommitMessage(message); setHistoryOpen(false); textareaRef.current?.focus(); }} className={menuItemClassName} title={message}><span className="truncate">{message.split("\n")[0]}</span></button>) : <div className="px-2.5 py-3 text-center text-ui text-muted">No recent messages</div>}
    </div>}
    <div className="mt-3 grid grid-cols-2 gap-2">
      <Button variant="primary" disabled={disabled} title={`Commit (${commitShortcut} / ${commitKShortcut})`} onClick={() => repo && void useGitStore.getState().commit(repo)}>
        {busyAction === "commit" ? <LoaderCircle size={14} className="animate-spin" /> : <GitCommitHorizontal size={14} strokeWidth={1.8} />}Commit
      </Button>
      <Button variant="secondary" disabled={disabled} title={`Commit & Push (${commitPushShiftShortcut} / ${commitPushAltShortcut} / ${commitPushKShortcut})`} onClick={() => repo && void useGitStore.getState().commit(repo, true)}>
        {busyAction === "commit-push" ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} strokeWidth={1.8} />}Commit &amp; Push
      </Button>
    </div>
  </section>;
}
