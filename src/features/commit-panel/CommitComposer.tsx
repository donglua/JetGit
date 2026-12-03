import { ChevronDown, GitCommitHorizontal, LoaderCircle, Upload } from "lucide-react";
import { useState } from "react";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export default function CommitComposer() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const { status, commitMessage, amend, recentMessages, busyAction, setCommitMessage, setAmend, commit } = useGitStore();
  const [historyOpen, setHistoryOpen] = useState(false);
  const specialState = status?.state === "merging" || status?.state === "cherryPicking";
  const disabled = !repo || !status?.isGitRepo || !commitMessage.trim() || !!busyAction || (status?.conflicts.length ?? 0) > 0;
  return <div className="relative shrink-0 border-t border-[#393B40] bg-[#2B2D30] p-2">
    <textarea value={commitMessage} onChange={(event) => setCommitMessage(event.target.value)} placeholder="Commit Message" className="h-24 w-full resize-none rounded border border-[#43454A] bg-[#1E1F22] p-2 text-[13px] leading-5 text-[#BCBEC4] outline-none placeholder:text-[#6E7278] focus:border-[#3574F0] select-text" />
    <div className="mt-1.5 flex h-6 items-center gap-3 text-[13px]">
      <label className={`flex items-center gap-1.5 ${status?.isUnbornHead || specialState ? "opacity-40" : ""}`}><input type="checkbox" checked={amend} disabled={status?.isUnbornHead || specialState} onChange={(event) => repo && void setAmend(repo, event.target.checked)} />Amend</label>
      <button onClick={() => setHistoryOpen(!historyOpen)} className="ml-auto flex items-center gap-1 text-[#868A91] hover:text-[#BCBEC4]">History<ChevronDown size={12} /></button>
    </div>
    {historyOpen && <div className="absolute bottom-full right-2 z-30 mb-1 max-h-56 w-[calc(100%-16px)] overflow-auto rounded border border-[#43454A] bg-[#2B2D30] p-1 shadow-xl">
      {recentMessages.length ? recentMessages.map((message, index) => <button key={`${index}:${message}`} onClick={() => { setCommitMessage(message); setHistoryOpen(false); }} className="block w-full truncate rounded px-2 py-1.5 text-left text-[13px] hover:bg-[#35373B]" title={message}>{message.split("\n")[0]}</button>) : <div className="p-2 text-[13px] text-[#868A91]">No recent messages</div>}
    </div>}
    <div className="mt-1 flex gap-2">
      <button disabled={disabled} onClick={() => repo && void commit(repo)} className="flex flex-1 items-center justify-center gap-1.5 rounded bg-[#3574F0] px-2 py-1.5 text-[13px] text-white hover:bg-[#4682F2]">
        {busyAction === "commit" ? <LoaderCircle size={13} className="animate-spin" /> : <GitCommitHorizontal size={13} />}Commit
      </button>
      <button disabled={disabled} onClick={() => repo && void commit(repo, true)} className="flex flex-1 items-center justify-center gap-1.5 rounded border border-[#43454A] px-2 py-1.5 text-[13px] hover:bg-[#35373B]">
        {busyAction === "commit-push" ? <LoaderCircle size={13} className="animate-spin" /> : <Upload size={13} />}Commit and Push
      </button>
    </div>
  </div>;
}
