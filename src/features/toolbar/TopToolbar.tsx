import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDown, Download, FolderOpen, GitBranch, GitPullRequest, LoaderCircle, Upload } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui";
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
    <Button variant="ghost" title={label} disabled={!status?.isGitRepo || !!busyAction} onClick={() => activeRepo && void sync(activeRepo, action)} className="px-2.5 font-normal">
      {busyAction === action ? <LoaderCircle size={14} className="animate-spin" /> : <Icon size={14} strokeWidth={1.7} />}<span className="max-[760px]:hidden">{label}</span>
    </Button>
  );
  return (
    <header className="relative flex h-11 shrink-0 items-center gap-2 border-b border-line bg-chrome pl-20 pr-3" data-tauri-drag-region>
      <div className="flex h-8 min-w-0 items-center rounded-md border border-line bg-panel transition-colors duration-150 focus-within:border-line-strong hover:border-line-strong">
        <button onClick={() => void chooseRepo()} className="flex h-full min-w-0 items-center gap-2 rounded-l-md px-2.5 transition-colors duration-150 hover:bg-hover" title={activeRepo ?? "Open local repository"}>
          <FolderOpen size={15} strokeWidth={1.7} className="shrink-0 text-accent-text" /><span className="max-w-48 truncate text-ui font-medium tracking-[-0.01em]">{repoName}</span>
        </button>
        {recentRepos.length > 0 && <select aria-label="Recent repositories" value={activeRepo ?? ""} onChange={(event) => event.target.value && void openRepo(event.target.value)} className="h-full w-8 cursor-pointer rounded-r-md border-0 border-l border-line bg-transparent px-1 text-secondary outline-none transition-colors duration-150 hover:bg-hover">
          {!activeRepo && <option value="" aria-label="No repository selected" />}
          {recentRepos.map((repo) => <option key={repo} value={repo} className="bg-overlay text-primary">{repo.split("/").pop()}</option>)}
        </select>}
      </div>
      {status?.isGitRepo && <button onClick={() => setBranchesOpen(!branchesOpen)} aria-expanded={branchesOpen} aria-haspopup="dialog" className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2.5 text-ui text-secondary transition-colors duration-150 hover:bg-hover hover:text-primary">
        <GitBranch size={14} strokeWidth={1.7} className="shrink-0 text-vcs-added" /><span className="max-w-36 truncate font-medium">{status.branch ?? status.headOid?.slice(0, 8) ?? "unborn HEAD"}</span><ChevronDown size={12} className={`shrink-0 transition-transform duration-150 ${branchesOpen ? "rotate-180" : ""}`} />
      </button>}
      {branchesOpen && <BranchPopover onClose={() => setBranchesOpen(false)} />}
      {status && status.state !== "normal" && <Button variant="danger" size="sm" onClick={() => activeRepo && void abortOperation(activeRepo)} title="Abort current operation">{status.state.toUpperCase()} · Abort</Button>}
      <div className="ml-auto flex items-center gap-1">
        {status?.isGitRepo && (status.ahead > 0 || status.behind > 0) && <span className="mr-1 flex items-center gap-2 font-mono text-[11px] text-muted" title={`${status.ahead} ahead, ${status.behind} behind`}><span className="text-vcs-added">↑ {status.ahead}</span><span className="text-vcs-untracked">↓ {status.behind}</span></span>}
        <div className="mr-1 h-4 w-px bg-line" aria-hidden="true" />
        <SyncButton action="fetch" icon={Download} label="Fetch" />
        <SyncButton action="pull" icon={GitPullRequest} label="Pull" />
        <SyncButton action="push" icon={Upload} label="Push" />
      </div>
    </header>
  );
}
