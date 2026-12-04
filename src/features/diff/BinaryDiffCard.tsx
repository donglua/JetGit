import { FileWarning } from "lucide-react";
import type { FileDiff } from "../../types/ipc";

const size = (bytes: number) => bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes > 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
export default function BinaryDiffCard({ diff }: { diff: FileDiff }) {
  if (diff.kind === "image") return <div className="grid h-full auto-rows-fr grid-cols-1 gap-px overflow-auto bg-line md:grid-cols-2">
    {[["Base", diff.baseImageUrl, diff.baseSize], ["Working Tree", diff.modifiedImageUrl, diff.modifiedSize]].map(([label, url, bytes]) => <div key={String(label)} className="flex min-h-0 flex-col items-center bg-editor p-5">
      <div className="mb-4 flex w-full items-center self-start text-ui text-secondary"><span className="font-medium">{label}</span><span className="ml-auto font-mono text-[11px] text-muted">{size(Number(bytes))}</span></div>
      {url ? <img src={String(url)} alt={`${label} ${diff.path}`} className="max-h-full max-w-full rounded-md border border-line object-contain" /> : <div className="m-auto text-ui text-muted">No image</div>}
    </div>)}
  </div>;
  const title = diff.kind === "tooLarge" ? "File is larger than 5 MB" : diff.kind === "invalidUtf8" ? "File is not valid UTF-8" : "Binary file cannot be displayed as text";
  return <div className="flex h-full items-center justify-center bg-editor p-8"><div className="max-w-md rounded-lg border border-line bg-panel p-6 text-center shadow-overlay"><FileWarning className="mx-auto mb-4 text-warning" size={30} strokeWidth={1.5} /><div className="font-medium text-primary">{title}</div><div className="mt-2 break-all text-ui leading-6 text-muted">{diff.path}<br /><span className="font-mono text-xs">{size(diff.baseSize)} → {size(diff.modifiedSize)}</span></div></div></div>;
}
