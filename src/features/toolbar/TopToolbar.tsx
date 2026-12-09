import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDown, Download, FileSearch, FolderOpen, GitBranch, GitPullRequest, LoaderCircle, Play, Search, Settings, ShieldCheck, SquarePlus, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { Button, IconButton } from "../../components/ui";
import { useContextMenu } from "../../components/useContextMenu";
import { findingCounts, useAiStore } from "../../stores/aiStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { baseName, parentHint } from "../../utils/paths";
import { formatShortcut, isMacPlatform } from "../../utils/platform";
import { canOpenPushDialog } from "../../utils/shortcuts";
import BranchPopover from "../branches/BranchPopover";

export default function TopToolbar() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const recentRepos = useWorkspaceStore((state) => state.recentRepos);
  const status = useGitStore((state) => state.status);
  const busyAction = useGitStore((state) => state.busyAction);
  const pullMode = useSettingsStore((state) => state.pullMode);
  const aiReviewVisible = useWorkspaceStore((state) => state.aiReviewVisible);
  const reviewResult = useAiStore((state) => state.reviewResult);
  const dismissedFindingIds = useAiStore((state) => state.dismissedFindingIds);
  const openFindings = findingCounts(reviewResult, dismissedFindingIds);
  const [branchesOpen, setBranchesOpen] = useState(false);
  const branchButtonRef = useRef<HTMLButtonElement>(null);
  const repoButtonRef = useRef<HTMLButtonElement>(null);
  const pullTriggerRef = useRef<HTMLSpanElement>(null);
  const repoMenu = useContextMenu<null>();
  const pullMenu = useContextMenu<null>();
  const chooseRepo = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") await useWorkspaceStore.getState().openRepo(selected);
  };
  const repoName = activeRepo ? baseName(activeRepo) : "Open Repository";
  // The overlay title bar only exists on macOS; elsewhere the traffic-light
  // gutter would be wasted space.
  const titleBarPadding = isMacPlatform() ? "pl-20" : "pl-3";
  const newWindowShortcut = formatShortcut("Mod+N");
  const otherRecentRepos = recentRepos.filter((repo) => repo !== activeRepo);
  const repoItems: MenuItem[] = [
    { id: "open", label: "Open…", icon: FolderOpen, shortcut: formatShortcut("Mod+O"), onSelect: () => void chooseRepo() },
    { id: "new-window", label: "New Window", icon: SquarePlus, shortcut: newWindowShortcut, onSelect: () => void useWorkspaceStore.getState().openRepoInNewWindow(null) },
    ...(recentRepos.length ? [{ type: "separator", id: "sep-1" }, { type: "header", id: "recent", label: "Recent Projects" }] as MenuItem[] : []),
    ...recentRepos.map((repo): MenuItem => ({ id: repo, label: baseName(repo), hint: parentHint(repo), checked: repo === activeRepo, onSelect: () => void useWorkspaceStore.getState().openRepo(repo) })),
    ...(otherRecentRepos.length ? [{ type: "separator", id: "sep-new" }, { type: "header", id: "recent-new-window", label: "Open in New Window" }, ...otherRecentRepos.map((repo): MenuItem => ({
      id: `new-window-${repo}`,
      label: baseName(repo),
      hint: parentHint(repo),
      icon: SquarePlus,
      onSelect: () => void useWorkspaceStore.getState().openRepoInNewWindow(repo),
    }))] as MenuItem[] : []),
    ...(recentRepos.length > 1 ? [{ type: "separator", id: "sep-2" }, { id: "clear", label: "Clear Recent Projects", onSelect: () => useWorkspaceStore.getState().clearRecentRepos() }] as MenuItem[] : []),
  ];
  const SyncButton = ({ action, icon: Icon, label }: { action: "fetch" | "push"; icon: typeof Download; label: string }) => (
    <Button variant="ghost" title={label} disabled={!status?.isGitRepo || !!busyAction} onClick={() => activeRepo && void useGitStore.getState().sync(activeRepo, action)} className="whitespace-nowrap px-2.5 font-normal">
      {busyAction === action ? <LoaderCircle size={14} className="animate-spin" /> : <Icon size={14} strokeWidth={1.7} />}<span className="max-[760px]:hidden">{label}</span>
    </Button>
  );
  // macOS users expect a double-click on empty title-bar space to zoom the window.
  // Only the drag region itself reacts, so double-clicking a control (or the
  // repo/branch button that sits inside the bar) never maximises by accident.
  const handleDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).hasAttribute("data-tauri-drag-region")) return;
    if (!("__TAURI_INTERNALS__" in window)) return;
    void getCurrentWindow().toggleMaximize().catch(() => undefined);
  };
  return (
    <header
      className={`workbench-chrome relative flex min-h-11 shrink-0 items-center gap-2 border-b border-line-hairline bg-chrome ${titleBarPadding} py-1 pr-3 select-none`}
      data-tauri-drag-region="deep"
      onDoubleClick={handleDoubleClick}
    >
      <button
        type="button"
        ref={repoButtonRef}
        aria-expanded={!!repoMenu.menu}
        aria-haspopup="menu"
        onClick={(event) => { if (repoMenu.menu) repoMenu.close(); else repoMenu.openAt(event, null); }}
        title={activeRepo ?? "Open local repository"}
        className="flex min-h-8 min-w-0 items-center gap-2 rounded-md border border-line bg-panel px-2.5 py-1 text-ui font-medium leading-snug tracking-[-0.01em] text-primary transition-colors duration-150 hover:border-line-strong hover:bg-hover"
      >
        <FolderOpen size={15} strokeWidth={1.7} className="shrink-0 text-accent-text" /><span className="max-w-48 truncate">{repoName}</span><ChevronDown size={12} className="shrink-0 text-muted" />
      </button>
      {status?.isGitRepo && <div className="relative min-w-0">
        <button ref={branchButtonRef} onClick={() => setBranchesOpen(!branchesOpen)} aria-expanded={branchesOpen} aria-haspopup="dialog" className="flex min-h-8 max-w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1 text-ui leading-snug text-secondary transition-colors duration-150 hover:bg-hover hover:text-primary">
          <GitBranch size={14} strokeWidth={1.7} className="shrink-0 text-vcs-added" /><span className="max-w-36 truncate font-medium">{status.branch ?? status.headOid?.slice(0, 8) ?? "unborn HEAD"}</span><ChevronDown size={12} className={`shrink-0 transition-transform duration-150 ${branchesOpen ? "rotate-180" : ""}`} />
        </button>
        {branchesOpen && <BranchPopover anchorRef={branchButtonRef} onClose={() => setBranchesOpen(false)} />}
      </div>}
      {status?.state === "rebasing" && (
        <Button
          variant="primary"
          size="sm"
          disabled={!!busyAction || status.conflicts.length > 0}
          onClick={() => activeRepo && void useGitStore.getState().continueRebase(activeRepo)}
          title={status.conflicts.length > 0 ? "Resolve all conflicts before continuing rebase" : "Continue rebase"}
          className="whitespace-nowrap"
        >
          <Play size={13} strokeWidth={1.8} />
          Continue Rebase
        </Button>
      )}
      {status && status.state !== "normal" && <Button variant="danger" size="sm" onClick={() => activeRepo && void useGitStore.getState().abortOperation(activeRepo)} title="Abort current operation" className="whitespace-nowrap">{status.state.toUpperCase()} · Abort</Button>}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {status?.isGitRepo && (status.ahead > 0 || status.behind > 0) && <span className="mr-0.5 flex items-center gap-2 font-mono text-[11px] leading-none text-muted tabular" title={`${status.ahead} ahead, ${status.behind} behind`}><span className="text-vcs-added">↑ {status.ahead}</span><span className="text-vcs-untracked">↓ {status.behind}</span></span>}
        <div role="group" aria-label="Search and navigation" className="flex items-center gap-0.5">
          <IconButton label="Go to File (⌘P)" disabled={!activeRepo} onClick={() => useWorkspaceStore.getState().setQuickOpenVisible(true)}><FileSearch size={14} strokeWidth={1.7} /></IconButton>
          <IconButton label="Find in Files (⇧⌘F)" disabled={!activeRepo} onClick={() => useWorkspaceStore.getState().setFindInFilesVisible(true)}><Search size={14} strokeWidth={1.7} /></IconButton>
        </div>
        <div className="mx-0.5 h-4 divider-v" aria-hidden="true" />
        <div role="group" aria-label="Review and settings" className="flex items-center gap-0.5">
          <span className="relative inline-flex">
            <IconButton
              label="AI Review (⌘8)"
              selected={aiReviewVisible}
              disabled={!activeRepo}
              onClick={() => useWorkspaceStore.getState().toggleAiReview()}
            ><ShieldCheck size={14} strokeWidth={1.7} /></IconButton>
            {openFindings.total > 0 && <span
              className={`pointer-events-none absolute -right-0.5 -top-0.5 min-w-3.5 rounded-full px-1 text-center font-mono text-[9px] leading-3.5 text-white tabular ${openFindings.errors > 0 ? "bg-danger" : "bg-warning"}`}
              aria-label={`${openFindings.total} open review findings`}
            >{openFindings.total}</span>}
          </span>
          <IconButton label="Settings (⌘,)" onClick={() => useSettingsStore.getState().setSettingsOpen(true)}><Settings size={14} strokeWidth={1.7} /></IconButton>
        </div>
        <div className="mx-1 h-4 divider-v" aria-hidden="true" />
        <div role="group" aria-label="Synchronize" className="flex items-center gap-0.5">
          <SyncButton action="fetch" icon={Download} label="Fetch" />
          <div className="flex items-center">
            <Button variant="ghost" title={`Pull (${pullMode})`} disabled={!status?.isGitRepo || !!busyAction} onClick={() => activeRepo && void useGitStore.getState().sync(activeRepo, "pull", { rebase: pullMode === "rebase" })} className="whitespace-nowrap rounded-r-none px-2.5 font-normal">
              {busyAction === "pull" ? <LoaderCircle size={14} className="animate-spin" /> : <GitPullRequest size={14} strokeWidth={1.7} />}<span className="max-[760px]:hidden">Pull</span>
            </Button>
            <span ref={pullTriggerRef} className="inline-flex">
              <Button variant="ghost" aria-label="Pull options" aria-expanded={!!pullMenu.menu} aria-haspopup="menu" disabled={!status?.isGitRepo || !!busyAction} onClick={(event) => { if (pullMenu.menu) pullMenu.close(); else pullMenu.openAt(event, null); }} className="rounded-l-none px-1">
                <ChevronDown size={12} />
              </Button>
            </span>
          </div>
          <Button
            variant="ghost"
            title="Push commits… (⇧⌘K)"
            disabled={!canOpenPushDialog(status, busyAction)}
            onClick={() => useWorkspaceStore.getState().setPushDialogOpen(true)}
            className="whitespace-nowrap px-2.5 font-normal"
          >
            {busyAction === "push" ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} strokeWidth={1.7} />}
            <span className="max-[760px]:hidden">Push</span>
          </Button>
        </div>
      </div>
      {repoMenu.menu && <ContextMenu x={repoMenu.menu.x} y={repoMenu.menu.y} items={repoItems} onClose={repoMenu.close} triggerRef={repoButtonRef} label="Projects" minWidth={260} />}
      {pullMenu.menu && <ContextMenu x={pullMenu.menu.x} y={pullMenu.menu.y} onClose={pullMenu.close} triggerRef={pullTriggerRef} label="Pull options" items={[
        { id: "merge", label: "Pull (Merge)", checked: pullMode === "merge", onSelect: () => { useSettingsStore.getState().setPullMode("merge"); if (activeRepo) void useGitStore.getState().sync(activeRepo, "pull", { rebase: false }); } },
        { id: "rebase", label: "Pull (Rebase)", checked: pullMode === "rebase", onSelect: () => { useSettingsStore.getState().setPullMode("rebase"); if (activeRepo) void useGitStore.getState().sync(activeRepo, "pull", { rebase: true }); } },
      ]} />}
    </header>
  );
}
