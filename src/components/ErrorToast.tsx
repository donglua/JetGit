import { AlertCircle, ChevronDown, ChevronRight, X } from "lucide-react";
import { useState } from "react";
import { useGitStore } from "../stores/gitStore";

export default function ErrorToast() {
  const { errorToast, clearError } = useGitStore();
  const [expanded, setExpanded] = useState(false);
  if (!errorToast) return null;
  return (
    <div className="absolute bottom-4 right-4 z-50 max-w-xl rounded border border-[#6E353A] bg-[#35272A] shadow-2xl">
      <div className="flex items-start gap-2 p-3">
        <AlertCircle size={17} className="mt-0.5 shrink-0 text-[#F75464]" />
        <div className="min-w-0 flex-1">
          <div className="text-[#F2B8BE] break-words">{errorToast.message}</div>
          {errorToast.stderr && (
            <button className="mt-2 flex items-center gap-1 text-[13px] text-[#BCBEC4]" onClick={() => setExpanded(!expanded)}>
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Git output
            </button>
          )}
        </div>
        <button onClick={clearError} aria-label="Dismiss error" className="text-[#868A91] hover:text-white"><X size={15} /></button>
      </div>
      {expanded && errorToast.stderr && <pre className="max-h-56 overflow-auto border-t border-[#6E353A] p-3 text-[13px] whitespace-pre-wrap text-[#BCBEC4] select-text">{errorToast.stderr}</pre>}
    </div>
  );
}
