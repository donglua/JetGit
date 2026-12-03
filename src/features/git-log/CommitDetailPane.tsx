import { Check, Copy, File } from "lucide-react";
import { useState } from "react";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";

const statusColor = (status: string) => status === "A" ? "text-[#57965C]" : status === "D" ? "text-[#C77D55]" : status === "R" ? "text-[#AA6FD3]" : "text-[#548AF7]";
export default function CommitDetailPane() {
  const detail = useGitStore((state) => state.selectedCommit);
  const openCommitDiff = useEditorStore((state) => state.openCommitDiff);
  const [copied, setCopied] = useState(false);
  if (!detail) return <div className="flex h-full items-center justify-center text-[13px] text-[#868A91]">Select a commit to view details</div>;
  const copy = async () => { await navigator.clipboard.writeText(detail.hash); setCopied(true); setTimeout(() => setCopied(false), 1200); };
  return <div className="flex h-full min-h-0 flex-col">
    <div className="border-b border-[#393B40] p-3 text-[13px]">
      <div className="flex items-center gap-2"><span className="font-mono text-[#75A5FF]">{detail.hash.slice(0, 12)}</span><button onClick={() => void copy()} title="Copy full hash" className="text-[#868A91] hover:text-white">{copied ? <Check size={13} /> : <Copy size={13} />}</button></div>
      <div className="mt-2 text-[#BCBEC4]">{detail.authorName} <span className="text-[#868A91]">&lt;{detail.authorEmail}&gt;</span></div>
      <div className="mt-1 text-[#868A91]">{new Date(detail.timestamp * 1000).toLocaleString()}</div>
      {detail.parents.length > 0 && <div className="mt-1 truncate text-[#868A91]">Parents: {detail.parents.map((parent) => parent.slice(0, 8)).join(", ")}</div>}
      <pre className="mt-3 max-h-28 overflow-auto whitespace-pre-wrap font-sans text-[#BCBEC4] select-text">{detail.fullMessage}</pre>
    </div>
    <div className="min-h-0 flex-1 overflow-auto py-1">
      <div className="px-3 py-1 text-xs font-medium text-[#868A91]">Changed Files · {detail.files.length}</div>
      {detail.files.map((file) => <button key={`${file.oldPath}:${file.path}`} onClick={() => openCommitDiff(detail.hash, file.path, file.oldPath)} className="flex h-7 w-full items-center gap-2 px-3 text-left text-[13px] hover:bg-[#35373B]" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
        <span className={`w-3 font-mono ${statusColor(file.status)}`}>{file.status}</span><File size={13} className="text-[#868A91]" /><span className="truncate">{file.path}</span>
      </button>)}
    </div>
  </div>;
}
