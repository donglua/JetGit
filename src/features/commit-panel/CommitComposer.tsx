import { ChevronDown, GitCommitHorizontal, LoaderCircle, Upload } from "lucide-react";
import { useState } from "react";
import { Button, Checkbox, fieldClassName, menuClassName, menuItemClassName } from "../../components/ui";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export default function CommitComposer() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const { status, commitMessage, amend, recentMessages, busyAction, setCommitMessage, setAmend, commit } = useGitStore();
  const [historyOpen, setHistoryOpen] = useState(false);
  const specialState = status?.state === "merging" || status?.state === "cherryPicking" || status?.state === "reverting" || status?.state === "rebasing";
  const disabled = !repo || !status?.isGitRepo || status.state === "rebasing" || !commitMessage.trim() || !!busyAction || (status?.conflicts.length ?? 0) > 0;
  return <section aria-label="Commit composer" className="relative shrink-0 border-t border-line bg-chrome p-3">
    <div className="mb-2 flex h-6 items-center">
      <label htmlFor="commit-message" className="text-xs font-medium text-secondary">Commit message</label>
      <Button variant="ghost" size="xs" onClick={() => setHistoryOpen(!historyOpen)} aria-expanded={historyOpen} aria-haspopup="menu" className="ml-auto text-[11px] text-muted!">History<ChevronDown size={12} className={`transition-transform duration-150 ${historyOpen ? "rotate-180" : ""}`} /></Button>
    </div>
    <textarea id="commit-message" value={commitMessage} onChange={(event) => setCommitMessage(event.target.value)} placeholder="Describe what changed and why" className={`h-24 resize-none px-3 py-2 leading-5 select-text ${fieldClassName}`} />
    <div className="mt-2 flex h-5 items-center gap-3 text-ui">
      <label className={`flex cursor-pointer items-center gap-2 text-secondary ${status?.isUnbornHead || specialState ? "cursor-default opacity-40" : ""}`}><Checkbox checked={amend} disabled={status?.isUnbornHead || specialState} onChange={(event) => repo && void setAmend(repo, event.target.checked)} />Amend previous commit</label>
      <kbd className="ml-auto font-mono text-[10px] text-muted">⌘ K</kbd>
    </div>
    {historyOpen && <div role="menu" aria-label="Recent commit messages" className={`absolute bottom-full right-3 z-30 mb-2 max-h-56 w-[calc(100%-24px)] overflow-auto ${menuClassName}`}>
      <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-muted">Recent messages</div>
      {recentMessages.length ? recentMessages.map((message, index) => <button role="menuitem" key={`${index}:${message}`} onClick={() => { setCommitMessage(message); setHistoryOpen(false); }} className={menuItemClassName} title={message}><span className="truncate">{message.split("\n")[0]}</span></button>) : <div className="px-2.5 py-3 text-center text-ui text-muted">No recent messages</div>}
    </div>}
    <div className="mt-3 grid grid-cols-2 gap-2">
      <Button variant="primary" disabled={disabled} title="Commit (⌘K)" onClick={() => repo && void commit(repo)}>
        {busyAction === "commit" ? <LoaderCircle size={14} className="animate-spin" /> : <GitCommitHorizontal size={14} strokeWidth={1.8} />}Commit
      </Button>
      <Button variant="secondary" disabled={disabled} title="Commit & Push (⌥⌘K)" onClick={() => repo && void commit(repo, true)}>
        {busyAction === "commit-push" ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} strokeWidth={1.8} />}Commit &amp; Push
      </Button>
    </div>
  </section>;
}
