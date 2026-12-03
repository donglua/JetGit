import { GitBranch, GitMerge, Plus, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export default function BranchPopover({ onClose }: { onClose: () => void }) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const { branches, checkoutBranch, createBranch, deleteBranch, mergeBranch, busyAction } = useGitStore();
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const filtered = useMemo(() => branches.filter((branch) => branch.name.toLowerCase().includes(filter.toLowerCase())), [branches, filter]);
  if (!repo) return null;
  const run = async (action: () => Promise<void>) => { await action(); onClose(); };
  return (
    <div className="absolute left-44 top-10 z-40 w-80 rounded border border-[#43454A] bg-[#2B2D30] shadow-2xl">
      <div className="flex items-center gap-2 border-b border-[#393B40] p-2">
        <input autoFocus value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter branches" className="min-w-0 flex-1 rounded border border-[#43454A] bg-[#1E1F22] px-2 py-1.5 text-[13px] outline-none focus:border-[#3574F0]" />
        <button title="New branch" onClick={() => setCreating(!creating)} className="rounded p-1.5 hover:bg-[#35373B]"><Plus size={15} /></button>
        <button title="Close" onClick={onClose} className="rounded p-1.5 hover:bg-[#35373B]"><X size={15} /></button>
      </div>
      {creating && <form className="flex gap-2 border-b border-[#393B40] p-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void run(() => createBranch(repo, name.trim())); }}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="New branch name" className="min-w-0 flex-1 rounded border border-[#43454A] bg-[#1E1F22] px-2 py-1 text-[13px]" />
        <button disabled={!name.trim() || !!busyAction} className="rounded bg-[#3574F0] px-2 text-[13px] text-white">Create</button>
      </form>}
      <div className="max-h-96 overflow-auto p-1">
        {filtered.map((branch) => (
          <div key={`${branch.isRemote}:${branch.name}`} onClick={() => !branch.isCurrent && void run(() => checkoutBranch(repo, branch.name))} className={`group flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-[13px] hover:bg-[#35373B] ${branch.isCurrent ? "text-[#75A5FF]" : ""}`}>
            <GitBranch size={13} className={branch.isRemote ? "text-[#868A91]" : "text-[#57965C]"} />
            <span className="truncate">{branch.name}</span>
            {branch.isCurrent && <span className="text-[11px] text-[#868A91]">current</span>}
            <div className="ml-auto hidden shrink-0 items-center group-hover:flex">
              {!branch.isCurrent && !branch.isRemote && <>
                <button title={`Merge ${branch.name}`} onClick={(event) => { event.stopPropagation(); void run(() => mergeBranch(repo, branch.name)); }} className="p-1 hover:text-white"><GitMerge size={13} /></button>
                <button title={`Delete ${branch.name}`} onClick={(event) => { event.stopPropagation(); if (window.confirm(`Delete branch ${branch.name}?`)) void run(() => deleteBranch(repo, branch.name)); }} className="p-1 hover:text-[#F75464]"><Trash2 size={13} /></button>
              </>}
            </div>
          </div>
        ))}
        {!filtered.length && <div className="p-4 text-center text-[13px] text-[#868A91]">No branches found</div>}
      </div>
    </div>
  );
}
