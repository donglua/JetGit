import { FileWarning } from "lucide-react";
import type { FileDiff } from "../../types/ipc";

const size = (bytes: number) => bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes > 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
export default function BinaryDiffCard({ diff }: { diff: FileDiff }) {
  if (diff.kind === "image") return <div className="grid h-full grid-cols-2 gap-px overflow-auto bg-[#393B40]">
    {[["Base", diff.baseImageUrl, diff.baseSize], ["Working Tree", diff.modifiedImageUrl, diff.modifiedSize]].map(([label, url, bytes]) => <div key={String(label)} className="flex min-h-0 flex-col items-center bg-[#1E1F22] p-4">
      <div className="mb-3 self-start text-[13px] text-[#868A91]">{label} · {size(Number(bytes))}</div>
      {url ? <img src={String(url)} alt={`${label} ${diff.path}`} className="max-h-full max-w-full object-contain" /> : <div className="m-auto text-[#868A91]">No image</div>}
    </div>)}
  </div>;
  const title = diff.kind === "tooLarge" ? "File is larger than 5 MB" : diff.kind === "invalidUtf8" ? "File is not valid UTF-8" : "Binary file cannot be displayed as text";
  return <div className="flex h-full items-center justify-center p-8"><div className="max-w-md rounded border border-[#393B40] bg-[#25272A] p-6 text-center"><FileWarning className="mx-auto mb-3 text-[#C77D55]" size={28} /><div>{title}</div><div className="mt-2 text-[13px] text-[#868A91]">{diff.path}<br />{size(diff.baseSize)} → {size(diff.modifiedSize)}</div></div></div>;
}
