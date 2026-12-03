import { GitBranchPlus, LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import SplitPane from "../../components/SplitPane";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { computeGraphLayout } from "../../utils/graphLayout";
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
  const laneCount = Math.max(1, ...rows.flatMap((row) => [row.lane + 1, ...row.passingLanes.map((lane) => lane + 1)]));
  useEffect(() => { if (repo && status?.isGitRepo && !logItems.length) void loadLog(repo, true); }, [repo, status?.isGitRepo]); // eslint-disable-line react-hooks/exhaustive-deps
  if (status && !status.isGitRepo) return <div className="flex h-full items-center justify-center gap-3 bg-[#25272A] text-[13px] text-[#868A91]"><GitBranchPlus size={18} />Git Log is unavailable outside a Git repository.<button onClick={() => repo && void initRepo(repo)} className="rounded bg-[#3574F0] px-3 py-1 text-white">Initialize Git</button></div>;
  const applyFilter = (nextBranch = branch, nextSearch = search) => {
    if (!repo) return;
    setLogFilter(nextBranch || null, nextSearch.trim());
    void useGitStore.getState().loadLog(repo, true);
  };
  return <div className="flex h-full min-h-0 flex-col border-t border-[#393B40] bg-[#25272A]">
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[#393B40] px-3">
      <span className="text-[13px] font-medium">Git Log</span>
      <select value={branch} onChange={(event) => { const nextBranch = event.target.value; setBranch(nextBranch); applyFilter(nextBranch, search); }} className="h-6 max-w-40 rounded border border-[#43454A] bg-[#1E1F22] px-1 text-[13px] outline-none"><option value="">All Branches</option>{branches.filter((item) => !item.isRemote).map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}</select>
      <form onSubmit={(event) => { event.preventDefault(); applyFilter(); }} className="flex h-6 w-56 items-center gap-1 rounded border border-[#43454A] bg-[#1E1F22] px-2"><Search size={12} className="text-[#868A91]" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search commits" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" />{search && <button type="button" onClick={() => { setSearch(""); applyFilter(branch, ""); }}><X size={11} /></button>}</form>
      <button title="Refresh" disabled={logLoading} onClick={() => repo && void loadLog(repo, true)} className="rounded p-1 hover:bg-[#35373B]"><RefreshCw size={13} className={logLoading ? "animate-spin" : ""} /></button>
    </div>
    <SplitPane initialSize={620} minSize={320} maxSize={900} className="min-h-0 flex-1" first={<div className="h-full overflow-auto">
      {logItems.map((commit, index) => <div key={commit.hash} onClick={() => repo && void selectCommit(repo, commit.hash)} className={`flex h-8 cursor-pointer items-center pr-3 text-[13px] hover:bg-[#35373B] ${selectedCommit?.hash === commit.hash ? "bg-[#2E436E]" : ""}`}>
        <CommitGraphSvg row={rows[index]} laneCount={laneCount} />
        <span className="w-[min(42vw,520px)] shrink-0 truncate" title={commit.subject}>{commit.subject}</span>
        <div className="flex min-w-0 flex-1 gap-1 overflow-hidden">{commit.refs.slice(0, 3).map((ref) => <span key={ref} className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${ref.includes("HEAD") ? "bg-[#355D3A] text-[#9CD6A5]" : "bg-[#3B465D] text-[#A9C2F5]"}`}>{ref}</span>)}</div>
        <span className="w-28 shrink-0 truncate text-[#868A91]">{commit.authorName}</span><span className="w-16 shrink-0 text-right text-[#868A91]">{relative(commit.timestamp)}</span>
      </div>)}
      {logLoading && <div className="flex items-center justify-center gap-2 p-3 text-[13px] text-[#868A91]"><LoaderCircle size={13} className="animate-spin" />Loading…</div>}
      {!logLoading && !logItems.length && <div className="p-6 text-center text-[13px] text-[#868A91]">No commits found</div>}
      {logHasMore && !logLoading && !!logItems.length && <button onClick={() => repo && void loadLog(repo)} className="m-2 rounded px-3 py-1 text-[13px] text-[#75A5FF] hover:bg-[#35373B]">Load more</button>}
    </div>} second={<CommitDetailPane />} />
  </div>;
}
