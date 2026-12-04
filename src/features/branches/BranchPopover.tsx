import { GitBranch, GitMerge, Plus, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, Button, fieldClassName, IconButton } from "../../components/ui";
import { confirmAction } from "../../stores/dialogStore";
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
    <div role="dialog" aria-label="Branches" className="absolute left-48 top-12 z-40 w-84 overflow-hidden rounded-lg border border-line-strong bg-overlay shadow-overlay">
      <div className="flex items-center gap-2 border-b border-line bg-chrome p-2.5">
        <input autoFocus value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter branches" aria-label="Filter branches" className={`h-8 min-w-0 flex-1 px-2.5 ${fieldClassName}`} />
        <IconButton label="New branch" selected={creating} onClick={() => setCreating(!creating)}><Plus size={15} /></IconButton>
        <IconButton label="Close branches" onClick={onClose}><X size={15} /></IconButton>
      </div>
      {creating && <form className="flex gap-2 border-b border-line bg-panel p-2.5" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void run(() => createBranch(repo, name.trim())); }}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="New branch name" aria-label="New branch name" className={`h-8 min-w-0 flex-1 px-2.5 ${fieldClassName}`} />
        <Button variant="primary" size="sm" type="submit" disabled={!name.trim() || !!busyAction} className="h-8">Create</Button>
      </form>}
      <div role="listbox" aria-label="Available branches" className="max-h-96 overflow-auto p-1.5">
        <div className="flex items-center px-2 py-1 text-[11px] font-medium text-muted"><span>Branches</span><span className="ml-auto font-mono">{filtered.length}</span></div>
        {filtered.map((branch) => (
          <div
            key={`${branch.isRemote}:${branch.name}`}
            role="option"
            aria-selected={branch.isCurrent}
            tabIndex={0}
            onClick={() => !branch.isCurrent && void run(() => checkoutBranch(repo, branch.name))}
            onKeyDown={(event) => { if (!branch.isCurrent && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); void run(() => checkoutBranch(repo, branch.name)); } }}
            className={`group flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-ui transition-colors duration-150 hover:bg-hover ${branch.isCurrent ? "bg-selected text-accent-text" : "text-secondary"}`}
          >
            <GitBranch size={13} strokeWidth={1.8} className={`shrink-0 ${branch.isRemote ? "text-muted" : "text-vcs-added"}`} />
            <span className="truncate">{branch.name}</span>
            {branch.isCurrent && <Badge tone="accent" className="ml-auto">Current</Badge>}
            <div className="ml-auto hidden shrink-0 items-center group-hover:flex group-focus-within:flex">
              {!branch.isCurrent && !branch.isRemote && <>
                <IconButton label={`Merge ${branch.name}`} size="sm" onClick={(event) => { event.stopPropagation(); void run(() => mergeBranch(repo, branch.name)); }}><GitMerge size={13} /></IconButton>
                <IconButton label={`Delete ${branch.name}`} size="sm" className="hover:text-danger" onClick={(event) => { event.stopPropagation(); void (async () => { if (await confirmAction({ title: `Delete branch ${branch.name}?`, confirmLabel: "Delete", danger: true })) await run(() => deleteBranch(repo, branch.name)); })(); }}><Trash2 size={13} /></IconButton>
              </>}
            </div>
          </div>
        ))}
        {!filtered.length && <div className="p-6 text-center text-ui text-muted">No branches match “{filter}”</div>}
      </div>
    </div>
  );
}
