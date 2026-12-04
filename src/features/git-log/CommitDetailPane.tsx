import { Check, Copy, File, History } from "lucide-react";
import { useState } from "react";
import { EmptyState, IconButton } from "../../components/ui";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";

const statusColor = (status: string) => status === "A" ? "text-vcs-added" : status === "D" ? "text-danger" : status === "R" ? "text-warning" : "text-vcs-modified";
export default function CommitDetailPane() {
  const detail = useGitStore((state) => state.selectedCommit);
  const openCommitDiff = useEditorStore((state) => state.openCommitDiff);
  const [copied, setCopied] = useState(false);
  if (!detail) return <EmptyState compact icon={History} title="Select a commit" description="Inspect its message, author, and changed files here." />;
  const copy = async () => { await navigator.clipboard.writeText(detail.hash); setCopied(true); setTimeout(() => setCopied(false), 1200); };
  return <div className="flex h-full min-h-0 flex-col bg-panel">
    <div className="shrink-0 border-b border-line p-4 text-ui">
      <div className="flex items-center gap-1">
        <span className="rounded-md border border-line bg-editor px-2 py-1 font-mono text-xs text-accent-text" title={detail.hash}>{detail.hash.slice(0, 12)}</span>
        <IconButton size="sm" onClick={() => void copy()} label="Copy full hash" className={copied ? "text-success" : ""}>{copied ? <Check size={13} /> : <Copy size={13} />}</IconButton>
      </div>
      <div className="mt-3 break-words text-primary">{detail.authorName} <span className="text-muted">&lt;{detail.authorEmail}&gt;</span></div>
      <div className="mt-1 text-xs text-muted">{new Date(detail.timestamp * 1000).toLocaleString()}</div>
      {detail.parents.length > 0 && <div className="mt-2 truncate font-mono text-[11px] text-muted" title={detail.parents.join(", ")}>Parents · {detail.parents.map((parent) => parent.slice(0, 8)).join(", ")}</div>}
      <pre className="mt-3 max-h-28 overflow-auto whitespace-pre-wrap font-sans leading-5 text-primary select-text">{detail.fullMessage}</pre>
    </div>
    <div className="min-h-0 flex-1 overflow-auto py-1.5">
      <div className="flex h-7 items-center px-3 text-xs font-medium text-secondary">Changed Files<span className="ml-2 font-mono text-[10px] text-muted">{detail.files.length}</span></div>
      {detail.files.map((file) => <button key={`${file.oldPath}:${file.path}`} onClick={() => openCommitDiff(detail.hash, file.path, file.oldPath)} className="flex h-8 w-full items-center gap-2 px-3 text-left text-ui text-secondary transition-colors duration-150 hover:bg-hover hover:text-primary" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
        <span className={`w-3 shrink-0 font-mono text-xs ${statusColor(file.status)}`}>{file.status}</span><File size={13} strokeWidth={1.7} className="shrink-0 text-muted" /><span className="truncate">{file.path}</span>
      </button>)}
    </div>
  </div>;
}
