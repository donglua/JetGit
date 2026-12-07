import { Check, ChevronDown, ChevronRight, Copy, Folder, History } from "lucide-react";
import { memo, useMemo, useState } from "react";
import FileIcon from "../../components/FileIcon";
import { Badge, EmptyState, IconButton } from "../../components/ui";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildDirectoryTree, commitFilesToChanges, type ChangeTreeNode } from "../../utils/commitTree";
import { formatDateTime, formatRelativeTime } from "../../utils/time";

const EMPTY_REFS: string[] = [];

const statusColor = (status: string) => status.startsWith("A") ? "text-vcs-added" : status.startsWith("D") ? "text-vcs-deleted" : status.startsWith("R") ? "text-warning" : "text-vcs-modified";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
const avatarColor = (email: string) => `var(--graph-${(Array.from(email).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 6) + 1})`;

function FileNode({ node, depth, hash, collapsed, toggle }: { node: ChangeTreeNode; depth: number; hash: string; collapsed: Set<string>; toggle: (path: string) => void }) {
  const openCommitDiff = useEditorStore((state) => state.openCommitDiff);
  if (node.isDirectory) {
    const isCollapsed = collapsed.has(node.path);
    return <>
      <button type="button" onClick={() => toggle(node.path)} aria-expanded={!isCollapsed} className="flex min-h-7 w-full items-center gap-1.5 py-0.5 pr-3 text-left text-ui leading-snug text-primary transition-colors duration-150 hover:bg-hover" style={{ paddingLeft: 10 + depth * 13 }}>
        {isCollapsed ? <ChevronRight size={12} className="shrink-0 text-muted" /> : <ChevronDown size={12} className="shrink-0 text-muted" />}
        <Folder size={13} strokeWidth={1.7} className="shrink-0 text-muted" /><span className="truncate">{node.name}</span>
      </button>
      {!isCollapsed && node.children.map((child) => <FileNode key={child.path} node={child} depth={depth + 1} hash={hash} collapsed={collapsed} toggle={toggle} />)}
    </>;
  }
  const file = node.file!;
  return <button type="button" onClick={() => openCommitDiff(hash, file.path, file.oldPath)} title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path} className="flex min-h-7 w-full items-center gap-1.5 py-0.5 pr-3 text-left text-ui leading-snug transition-colors duration-150 hover:bg-hover" style={{ paddingLeft: 10 + depth * 13 + 18 }}>
    <FileIcon name={node.name} size={13} />
    <span className={`truncate ${statusColor(file.indexStatus)} ${file.kind === "deleted" ? "line-through" : ""}`}>{node.name}</span>
    <span className={`ml-auto font-mono text-[10px] ${statusColor(file.indexStatus)}`}>{file.indexStatus.charAt(0)}</span>
  </button>;
}

const CommitDetailPane = memo(function CommitDetailPane() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const detail = useGitStore((state) => state.selectedCommit);
  const refs = useGitStore((state) => (detail ? state.logItems.find((item) => item.hash === detail.hash)?.refs : undefined) ?? EMPTY_REFS);
  const selectCommit = useGitStore((state) => state.selectCommit);
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const tree = useMemo(() => detail ? buildDirectoryTree(commitFilesToChanges(detail.files)) : [], [detail]);
  if (!detail) return <EmptyState compact icon={History} title="Select a commit" description="Inspect its message, author, and changed files here." />;
  const [subject, ...bodyLines] = detail.fullMessage.split("\n");
  const body = bodyLines.join("\n").trim();
  const toggle = (path: string) => setCollapsed((current) => { const next = new Set(current); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const copy = async () => { await navigator.clipboard.writeText(detail.hash); setCopied(true); setTimeout(() => setCopied(false), 1200); };
  return <div className="flex h-full min-h-0 flex-col bg-panel">
    <div className="shrink-0 space-y-3 border-b border-line p-4 text-ui">
      <div>
        <div className="font-medium leading-5 text-primary select-text">{subject}</div>
        {body && <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap font-sans text-[13px] leading-5 text-secondary select-text">{body}</pre>}
      </div>
      {refs.length > 0 && <div className="flex flex-wrap gap-1">{refs.map((ref) => <Badge key={ref} tone={ref.includes("HEAD") ? "success" : ref.startsWith("tag:") ? "warning" : "accent"} className="font-normal">{ref}</Badge>)}</div>}
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-editor" style={{ background: avatarColor(detail.authorEmail) }}>{initials(detail.authorName)}</span>
        <div className="min-w-0">
          <div className="truncate text-primary">{detail.authorName} <span className="text-muted">&lt;{detail.authorEmail}&gt;</span></div>
          <div className="text-xs text-muted" title={formatDateTime(detail.timestamp)}>{formatRelativeTime(detail.timestamp)} · {formatDateTime(detail.timestamp)}</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
        <span className="rounded-md border border-line bg-editor px-1.5 py-0.5 text-accent-text" title={detail.hash}>{detail.hash.slice(0, 10)}</span>
        <IconButton size="sm" onClick={() => void copy()} label="Copy full hash" className={copied ? "text-success" : ""}>{copied ? <Check size={13} /> : <Copy size={13} />}</IconButton>
        {detail.parents.length > 0 && <span className="ml-1 text-muted">Parents</span>}
        {detail.parents.map((parent) => <button key={parent} type="button" onClick={() => repo && void selectCommit(repo, parent)} className="rounded px-1 text-accent-text hover:bg-hover hover:underline" title={`Show ${parent}`}>{parent.slice(0, 8)}</button>)}
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-auto py-1.5">
      <div className="flex h-7 items-center px-3 text-xs font-medium text-secondary">Changed Files<span className="ml-2 font-mono text-[10px] text-muted">{detail.files.length}</span></div>
      {tree.map((node) => <FileNode key={node.path} node={node} depth={0} hash={detail.hash} collapsed={collapsed} toggle={toggle} />)}
    </div>
  </div>;
});

export default CommitDetailPane;
