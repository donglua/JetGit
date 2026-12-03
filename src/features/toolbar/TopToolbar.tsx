import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDown, Download, FolderOpen, GitBranch, GitPullRequest, LoaderCircle, Upload } from "lucide-react";
import { useState } from "react";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import BranchPopover from "../branches/BranchPopover";

export default function TopToolbar() {
  const { activeRepo, recentRepos, openRepo } = useWorkspaceStore();
  const { status, busyAction, sync, abortOperation } = useGitStore();
  const [branchesOpen, setBranchesOpen] = useState(false);
  const chooseRepo = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") await openRepo(selected);
  };
  const repoName = activeRepo?.split("/").filter(Boolean).pop() ?? "Open Repository";
  const SyncButton = ({ action, icon: Icon, label }: { action: "fetch" | "pull" | "push"; icon: typeof Download; label: string }) => (
    <button title={label} disabled={!status?.isGitRepo || !!busyAction} onClick={() => activeRepo && void sync(activeRepo, action)} className="flex h-7 items-center gap-1.5 rounded px-2 text-[13px] text-[#BCBEC4] hover:bg-[#35373B] disabled:hover:bg-transparent">
      {busyAction === action ? <LoaderCircle size={14} className="animate-spin" /> : <Icon size={14} />}{label}
    </button>
  );
  return (
    <div className="relative flex h-10 shrink-0 items-center gap-2 border-b border-[#393B40] bg-[#2B2D30] pl-20 pr-3" data-tauri-drag-region>
      <div className="flex min-w-0 items-center rounded border border-[#393B40] bg-[#1E1F22]">
        <button onClick={() => void chooseRepo()} className="flex h-7 min-w-0 items-center gap-2 px-2 hover:bg-[#35373B]" title={activeRepo ?? "Open local repository"}>
          <FolderOpen size={14} className="shrink-0 text-[#548AF7]" /><span className="max-w-48 truncate text-[13px]">{repoName}</span>
        </button>
        {recentRepos.length > 0 && <select aria-label="Recent repositories" value={activeRepo ?? ""} onChange={(event) => event.target.value && void openRepo(event.target.value)} className="h-7 max-w-10 border-0 bg-transparent text-[#868A91] outline-none">
          {!activeRepo && <option value="" />}
          {recentRepos.map((repo) => <option key={repo} value={repo} className="bg-[#2B2D30]">{repo.split("/").pop()}</option>)}
        </select>}
      </div>
      {status?.isGitRepo && <button onClick={() => setBranchesOpen(!branchesOpen)} className="flex h-7 min-w-0 items-center gap-1.5 rounded px-2 text-[13px] hover:bg-[#35373B]">
        <GitBranch size={14} className="text-[#57965C]" /><span className="max-w-36 truncate">{status.branch ?? status.headOid?.slice(0, 8) ?? "unborn HEAD"}</span><ChevronDown size={12} />
      </button>}
      {branchesOpen && <BranchPopover onClose={() => setBranchesOpen(false)} />}
      {status && status.state !== "normal" && <button onClick={() => activeRepo && void abortOperation(activeRepo)} className="rounded bg-[#63363B] px-2 py-1 text-xs font-semibold text-[#F7A3AC]" title="Abort current operation">{status.state.toUpperCase()} · Abort</button>}
      <div className="ml-auto flex items-center gap-1">
        {status?.isGitRepo && (status.ahead > 0 || status.behind > 0) && <span className="mr-1 text-xs text-[#868A91]">↑{status.ahead} ↓{status.behind}</span>}
        <SyncButton action="fetch" icon={Download} label="Fetch" />
        <SyncButton action="pull" icon={GitPullRequest} label="Pull" />
        <SyncButton action="push" icon={Upload} label="Push" />
      </div>
    </div>
  );
}
