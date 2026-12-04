import { GitBranch, LoaderCircle } from "lucide-react";
import { useGitStore } from "../../stores/gitStore";
import { useStatusStore } from "../../stores/statusStore";
import { describeBusyAction } from "../../utils/busyLabel";

export default function StatusBar() {
  const status = useGitStore((state) => state.status);
  const busyAction = useGitStore((state) => state.busyAction);
  const cursor = useStatusStore((state) => state.cursor);
  const lineEnding = useStatusStore((state) => state.lineEnding);
  const busy = describeBusyAction(busyAction);
  return <footer aria-label="Status bar" className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-chrome px-3 text-[11px] text-muted">
    <div className="flex min-w-0 items-center gap-1.5" aria-live="polite">
      {busy && <><LoaderCircle size={11} className="animate-spin" /><span className="truncate">{busy}</span></>}
    </div>
    <div className="ml-auto flex items-center gap-4">
      {cursor && <span className="font-mono">Ln {cursor.line}, Col {cursor.column}{cursor.selected > 0 ? ` (${cursor.selected} chars)` : ""}</span>}
      {lineEnding && <span>{lineEnding.toUpperCase()}</span>}
      {lineEnding && <span>UTF-8</span>}
      {status?.isGitRepo && <span className="flex items-center gap-1" title={status.upstream ? `Tracking ${status.upstream}` : "No upstream"}>
        <GitBranch size={11} className="text-vcs-added" />
        <span className="max-w-48 truncate">{status.branch ?? status.headOid?.slice(0, 8) ?? "unborn"}</span>
        {(status.ahead > 0 || status.behind > 0) && <span className="font-mono">↑{status.ahead} ↓{status.behind}</span>}
      </span>}
    </div>
  </footer>;
}
