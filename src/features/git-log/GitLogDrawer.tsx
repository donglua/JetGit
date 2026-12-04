import { GitBranchPlus, History, LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import SplitPane from "../../components/SplitPane";
import { Badge, Button, EmptyState, IconButton, PanelHeader } from "../../components/ui";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { computeGraphLayout, getRowLaneCount } from "../../utils/graphLayout";
import CommitDetailPane from "./CommitDetailPane";
import CommitGraphSvg from "./CommitGraphSvg";

const relative = (timestamp: number) => {
  const seconds = Math.max(0, Date.now() / 1000 - timestamp);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 86400 * 30) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(timestamp * 1000).toLocaleDateString();
};

export default function GitLogDrawer() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const { status, branches, logItems, selectedCommit, logLoading, logHasMore, logBranch, loadLog, selectCommit, setLogFilter, initRepo } = useGitStore();
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState<string>("");
  const rows = useMemo(() => computeGraphLayout(logItems), [logItems]);
  const maxLaneCount = useMemo(() => Math.max(1, ...rows.map(getRowLaneCount)), [rows]);
  const laneStep = maxLaneCount > 12 ? 9 : 11;
  useEffect(() => { if (repo && status?.isGitRepo && !logItems.length) void loadLog(repo, true); }, [repo, status?.isGitRepo]); // eslint-disable-line react-hooks/exhaustive-deps
  if (status && !status.isGitRepo) return <div className="h-full border-t border-line bg-panel"><EmptyState icon={GitBranchPlus} title="Git Log needs a repository" description="Initialize Git in this directory to start building a commit history." action={<Button variant="primary" onClick={() => repo && void initRepo(repo)}>Initialize Git</Button>} /></div>;
  const applyFilter = (nextBranch = branch, nextSearch = search) => {
    if (!repo) return;
    setLogFilter(nextBranch || null, nextSearch.trim());
    void useGitStore.getState().loadLog(repo, true);
  };
  return <section aria-label="Git history" className="flex h-full min-h-0 flex-col border-t border-line bg-panel">
    <PanelHeader title="Git Log" count={logItems.length} actions={<div className="flex items-center gap-1.5">
      <select aria-label="Filter by branch" value={branch} onChange={(event) => { const nextBranch = event.target.value; setBranch(nextBranch); applyFilter(nextBranch, search); }} className="h-7 max-w-36 rounded-md border border-line bg-input px-2 text-xs text-secondary outline-none transition-colors duration-150 focus:border-accent"><option value="" className="bg-overlay text-primary">All Branches</option>{branches.filter((item) => !item.isRemote).map((item) => <option key={item.name} value={item.name} className="bg-overlay text-primary">{item.name}</option>)}</select>
      <form role="search" onSubmit={(event) => { event.preventDefault(); applyFilter(); }} className="flex h-7 w-52 items-center gap-1.5 rounded-md border border-line bg-input px-2 transition-[border-color,box-shadow] duration-150 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20"><Search size={12} className="shrink-0 text-muted" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search commits" aria-label="Search commits" className="min-w-0 flex-1 bg-transparent text-xs text-primary outline-none placeholder:text-muted" />{search && <button type="button" aria-label="Clear commit search" onClick={() => { setSearch(""); applyFilter(branch, ""); }} className="text-muted hover:text-primary"><X size={11} /></button>}</form>
      <IconButton label="Refresh Git Log" size="sm" disabled={logLoading} onClick={() => repo && void loadLog(repo, true)}><RefreshCw size={13} className={logLoading ? "animate-spin" : ""} /></IconButton>
    </div>} />
    <SplitPane storageKey="log-detail" initialSize={620} minSize={320} maxSize={900} className="min-h-0 flex-1" first={<div role="listbox" aria-label="Commits" className="h-full overflow-auto">
      {logItems.map((commit, index) => <div
        key={commit.hash}
        role="option"
        aria-selected={selectedCommit?.hash === commit.hash}
        tabIndex={0}
        onClick={() => repo && void selectCommit(repo, commit.hash)}
        onKeyDown={(event) => { if (repo && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); void selectCommit(repo, commit.hash); } }}
        className={`flex h-9 cursor-pointer items-center border-b border-line/50 pr-3 text-ui transition-colors duration-150 hover:bg-hover ${selectedCommit?.hash === commit.hash ? "bg-selected shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : ""}`}
      >
        <CommitGraphSvg row={rows[index]} laneStep={laneStep} />
        <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 pr-2">
          <span className="min-w-0 truncate text-primary" title={commit.subject}>{commit.subject}</span>
          {commit.refs.length > 0 && <div className="flex max-w-[45%] shrink-0 items-center gap-1 overflow-hidden">{commit.refs.slice(0, 3).map((ref) => <Badge key={ref} tone={ref.includes("HEAD") ? "success" : "accent"} className="font-normal">{ref}</Badge>)}</div>}
        </div>
        <span className="w-28 shrink-0 truncate text-xs text-muted">{commit.authorName}</span><span className="w-16 shrink-0 text-right font-mono text-[11px] text-muted">{relative(commit.timestamp)}</span>
      </div>)}
      {logLoading && !logItems.length && <div aria-busy="true" aria-label="Loading commits">{Array.from({ length: 7 }, (_, index) => <div key={index} className="flex h-9 items-center gap-4 border-b border-line/50 px-4"><div className="h-2 w-2 animate-pulse rounded-full bg-hover" /><div className="h-3 animate-pulse rounded bg-hover" style={{ width: `${62 - index * 4}%` }} /><div className="ml-auto h-3 w-20 animate-pulse rounded bg-hover opacity-60" /></div>)}</div>}
      {logLoading && !!logItems.length && <div className="flex items-center justify-center gap-2 p-3 text-ui text-muted"><LoaderCircle size={13} className="animate-spin" />Loading…</div>}
      {!logLoading && !logItems.length && <EmptyState compact icon={History} title="No commits found" description={logBranch || search ? "Try another branch or clear the search filter." : "Commits will appear here after you create your first snapshot."} />}
      {logHasMore && !logLoading && !!logItems.length && <div className="p-2 text-center"><Button variant="ghost" size="sm" onClick={() => repo && void loadLog(repo)}>Load more</Button></div>}
    </div>} second={<CommitDetailPane />} />
  </section>;
}
