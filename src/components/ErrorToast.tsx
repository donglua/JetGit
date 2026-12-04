import { AlertCircle, ChevronDown, ChevronRight, X } from "lucide-react";
import { useState } from "react";
import { IconButton } from "./ui";
import { useGitStore } from "../stores/gitStore";

export default function ErrorToast() {
  const { errorToast, clearError } = useGitStore();
  const [expanded, setExpanded] = useState(false);
  if (!errorToast) return null;
  return (
    <div role="alert" aria-live="assertive" className="absolute bottom-5 right-5 z-50 w-[calc(100%-40px)] max-w-lg overflow-hidden rounded-lg border border-danger/40 border-l-2 border-l-danger bg-overlay shadow-overlay">
      <div className="flex items-start gap-3 p-4">
        <AlertCircle size={18} strokeWidth={1.8} className="mt-0.5 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <div className="text-ui font-medium text-primary">Something went wrong</div>
          <div className="mt-1 break-words text-ui leading-5 text-secondary">{errorToast.message}</div>
          {errorToast.stderr && (
            <button className="mt-2 flex items-center gap-1 rounded text-xs text-muted transition-colors duration-150 hover:text-primary" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Git output
            </button>
          )}
        </div>
        <IconButton size="sm" onClick={clearError} label="Dismiss error"><X size={15} /></IconButton>
      </div>
      {expanded && errorToast.stderr && <pre className="max-h-56 overflow-auto border-t border-line bg-input p-4 font-mono text-xs leading-5 whitespace-pre-wrap text-secondary select-text">{errorToast.stderr}</pre>}
    </div>
  );
}
