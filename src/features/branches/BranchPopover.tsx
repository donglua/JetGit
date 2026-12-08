import { Copy, GitBranch, GitBranchPlus, GitCompareArrows, GitMerge, GitPullRequest, MoreHorizontal, Tag, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { useContextMenu } from "../../components/useContextMenu";
import { Badge, fieldClassName } from "../../components/ui";
import { confirmAction, promptAction } from "../../stores/dialogStore";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { notify } from "../../stores/notificationStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { BranchInfo, TagInfo } from "../../types/ipc";
import { groupBranches, localNameForRemote, validateBranchName } from "../../utils/branchGroups";

type PopoverContext = { kind: "branch"; branch: BranchInfo } | { kind: "tag"; tag: TagInfo };
type FlatEntry = { kind: "branch"; branch: BranchInfo } | { kind: "tag"; tag: TagInfo };

export default function BranchPopover({ onClose, anchorRef }: { onClose: () => void; anchorRef: RefObject<HTMLElement | null> }) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const branches = useGitStore((state) => state.branches);
  const tags = useGitStore((state) => state.tags);
  const current = useGitStore((state) => state.status?.branch ?? "HEAD");
  const gitState = useGitStore((state) => state.status?.state);
  const isUnbornHead = useGitStore((state) => state.status?.isUnbornHead ?? false);
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const { menu, openAt, close } = useContextMenu<PopoverContext>();
  const groups = useMemo(() => groupBranches(branches, filter), [branches, filter]);
  const filteredTags = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return query ? tags.filter((tag) => tag.name.toLowerCase().includes(query) || tag.message?.toLowerCase().includes(query)) : tags;
  }, [tags, filter]);
  const flat: FlatEntry[] = useMemo(() => [
    ...groups.local.map((branch) => ({ kind: "branch" as const, branch })),
    ...groups.remote.map((branch) => ({ kind: "branch" as const, branch })),
    ...filteredTags.map((tag) => ({ kind: "tag" as const, tag })),
  ], [groups, filteredTags]);

  useEffect(() => { setActive(0); }, [filter]);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      if ((target as Element).closest?.("[role='menu']")) return;
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [onClose, anchorRef]);
  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  if (!repo) return null;

  const checkout = async (branch: BranchInfo) => { if (branch.isCurrent) return; onClose(); await useGitStore.getState().checkoutBranch(repo, branch.name); };
  const newBranch = async (startPoint: string | null, suggested = "") => {
    onClose();
    const name = await promptAction({
      title: startPoint ? `New branch from ${startPoint}` : "New branch",
      placeholder: "Branch name", initialValue: suggested, confirmLabel: "Create", validate: validateBranchName,
    });
    if (name) await useGitStore.getState().createBranch(repo, name, startPoint);
  };
  const remove = async (branch: BranchInfo) => {
    onClose();
    if (!(await confirmAction({ title: `Delete branch ${branch.name}?`, confirmLabel: "Delete", danger: true }))) return;
    const { deleteBranch } = useGitStore.getState();
    const result = await deleteBranch(repo, branch.name);
    if (result === "not-merged" && await confirmAction({
      title: `${branch.name} is not fully merged`,
      message: "Its commits are not reachable from the current branch. Delete it anyway?",
      confirmLabel: "Force Delete", danger: true,
    })) await deleteBranch(repo, branch.name, true);
  };
  const merge = async (branch: BranchInfo) => { onClose(); await useGitStore.getState().mergeBranch(repo, branch.name); };
  const removeTag = async (tag: TagInfo) => {
    onClose();
    if (!(await confirmAction({ title: `Delete tag ${tag.name}?`, confirmLabel: "Delete", danger: true }))) return;
    await useGitStore.getState().deleteTag(repo, tag.name);
  };
  const itemsFor = (branch: BranchInfo): MenuItem[] => [
    { id: "checkout", label: "Checkout", icon: GitBranch, disabled: branch.isCurrent, onSelect: () => void checkout(branch) },
    { id: "new-from", label: `New Branch from '${branch.name}'…`, icon: GitBranchPlus, onSelect: () => void newBranch(branch.name, branch.isRemote ? localNameForRemote(branch.name) : "") },
    { id: "merge", label: `Merge '${branch.name}' into '${current}'`, icon: GitMerge, disabled: branch.isCurrent, onSelect: () => void merge(branch) },
    { id: "rebase", label: `Rebase '${current}' onto '${branch.name}'`, icon: GitPullRequest, disabled: branch.isCurrent || (gitState !== undefined && gitState !== "normal"), onSelect: () => { onClose(); void useGitStore.getState().rebaseBranch(repo, branch.name); } },
    { id: "compare", label: `Compare with '${current}'`, icon: GitCompareArrows, disabled: branch.isCurrent || isUnbornHead, onSelect: () => { onClose(); useEditorStore.getState().openCompare(current, branch.name); } },
    ...(!branch.isRemote && !branch.isCurrent ? [
      { type: "separator", id: "sep" },
      { id: "delete", label: "Delete…", icon: Trash2, danger: true, onSelect: () => void remove(branch) },
    ] as MenuItem[] : []),
  ];
  const tagItemsFor = (tag: TagInfo): MenuItem[] => [
    { id: "tag-checkout", label: "Checkout Tag", icon: GitBranch, onSelect: () => { onClose(); void useGitStore.getState().checkoutBranch(repo, tag.name); } },
    { id: "tag-push", label: "Push Tag to Remote", icon: Upload, onSelect: () => { onClose(); void useGitStore.getState().pushTag(repo, tag.name); } },
    { id: "tag-copy", label: "Copy Tag Name", icon: Copy, onSelect: () => { void navigator.clipboard.writeText(tag.name).then(() => notify({ tone: "success", title: "Copied tag name", message: tag.name })); onClose(); } },
    { type: "separator", id: "tag-sep" },
    { id: "tag-delete", label: "Delete Tag…", icon: Trash2, danger: true, onSelect: () => void removeTag(tag) },
  ];
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") { event.preventDefault(); onClose(); anchorRef.current?.focus(); }
    if (event.key === "ArrowDown" && flat.length) { event.preventDefault(); setActive((index) => Math.min(flat.length - 1, index + 1)); }
    if (event.key === "ArrowUp" && flat.length) { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
    if (event.key === "Enter" && flat[active] && !(event.target as HTMLElement | null)?.closest("button")) {
      event.preventDefault();
      const item = flat[active];
      if (item.kind === "branch") void checkout(item.branch);
      else { onClose(); void useGitStore.getState().checkoutBranch(repo, item.tag.name); }
    }
  };
  const row = (branch: BranchInfo, index: number) => <div
    key={`${branch.isRemote}:${branch.name}`} data-index={index}
    role="option" aria-selected={index === active}
    onMouseEnter={() => setActive(index)}
    onClick={() => void checkout(branch)}
    onContextMenu={(event) => openAt(event, { kind: "branch", branch })}
    className={`group flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-ui transition-colors duration-150 ${index === active ? "bg-hover" : ""}`}
  >
    <GitBranch size={13} strokeWidth={1.8} className={`shrink-0 ${branch.isRemote ? "text-muted" : "text-vcs-added"}`} />
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className={`truncate ${branch.isCurrent ? "font-medium text-accent-text" : "text-primary"}`}>{branch.name}</span>
        {branch.isCurrent && <Badge tone="accent">Current</Badge>}
        {(branch.ahead > 0 || branch.behind > 0) && <span className="shrink-0 font-mono text-[10px] text-muted">↑{branch.ahead} ↓{branch.behind}</span>}
      </div>
      {branch.lastCommitSubject && <div className="truncate text-[11px] text-muted">{branch.lastCommitSubject}</div>}
    </div>
    <button type="button" aria-label={`Actions for ${branch.name}`} onClick={(event) => openAt(event, { kind: "branch", branch })} className="hidden h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:bg-active hover:text-primary group-hover:flex focus-visible:flex"><MoreHorizontal size={14} /></button>
  </div>;
  const tagRow = (tag: TagInfo, index: number) => <div
    key={`tag:${tag.name}`} data-index={index}
    role="option" aria-selected={index === active}
    onMouseEnter={() => setActive(index)}
    onClick={() => { onClose(); void useGitStore.getState().checkoutBranch(repo, tag.name); }}
    onContextMenu={(event) => openAt(event, { kind: "tag", tag })}
    className={`group flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-ui transition-colors duration-150 ${index === active ? "bg-hover" : ""}`}
  >
    <Tag size={13} strokeWidth={1.8} className="shrink-0 text-warning" />
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className="truncate text-primary">{tag.name}</span>
        <span className="ml-auto shrink-0 font-mono text-[10px] text-muted">{tag.targetOid.slice(0, 7)}</span>
      </div>
      {tag.message && <div className="truncate text-[11px] text-muted">{tag.message}</div>}
    </div>
    <button type="button" aria-label={`Actions for ${tag.name}`} onClick={(event) => openAt(event, { kind: "tag", tag })} className="hidden h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:bg-active hover:text-primary group-hover:flex focus-visible:flex"><MoreHorizontal size={14} /></button>
  </div>;
  const header = (label: string, count: number) => <div className="flex items-center px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted"><span>{label}</span><span className="ml-auto font-mono">{count}</span></div>;

  return <div ref={panelRef} role="dialog" aria-label="Branches" data-tauri-drag-region="false" onKeyDown={onKeyDown} className="absolute left-0 top-full z-40 mt-1 w-[min(24rem,calc(100vw-24px))] overflow-hidden rounded-lg border border-line-strong bg-overlay shadow-overlay">
    <div className="border-b border-line bg-chrome p-2.5">
      <input autoFocus value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Search branches and tags" aria-label="Search branches and tags" className={`min-h-8 px-2.5 py-1 ${fieldClassName}`} />
    </div>
    <div className="grid grid-cols-2 divide-x divide-line border-b border-line">
      <button type="button" onClick={() => void newBranch(null)} className="flex min-h-9 min-w-0 items-center gap-2 px-3 py-1.5 text-left text-ui leading-snug text-primary transition-colors duration-150 hover:bg-hover">
        <GitBranchPlus size={14} className="shrink-0 text-accent-text" /><span className="min-w-0 truncate">New Branch…</span>
      </button>
      <button type="button" onClick={() => { onClose(); useWorkspaceStore.getState().openTagDialog(null); }} className="flex min-h-9 min-w-0 items-center gap-2 px-3 py-1.5 text-left text-ui leading-snug text-primary transition-colors duration-150 hover:bg-hover">
        <Tag size={14} className="shrink-0 text-warning" /><span className="min-w-0 truncate">New Tag…</span>
      </button>
    </div>
    <div role="listbox" aria-label="Branches and tags" className="max-h-[26rem] overflow-auto p-1.5">
      {groups.local.length > 0 && header("Local", groups.local.length)}
      {groups.local.map((branch, index) => row(branch, index))}
      {groups.remote.length > 0 && header("Remote", groups.remote.length)}
      {groups.remote.map((branch, index) => row(branch, groups.local.length + index))}
      {filteredTags.length > 0 && header("Tags", filteredTags.length)}
      {filteredTags.map((tag, index) => tagRow(tag, groups.local.length + groups.remote.length + index))}
      {!flat.length && <div className="p-6 text-center text-ui text-muted">No branches or tags match “{filter}”</div>}
    </div>
    {menu && <ContextMenu
      x={menu.x} y={menu.y}
      items={menu.payload.kind === "branch" ? itemsFor(menu.payload.branch) : tagItemsFor(menu.payload.tag)}
      onClose={close}
      label={`Actions for ${menu.payload.kind === "branch" ? menu.payload.branch.name : menu.payload.tag.name}`}
    />}
  </div>;
}
