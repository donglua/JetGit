import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Info, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useGitStore } from "../stores/gitStore";
import { errorTitle, notify, useNotificationStore, type AppNotification } from "../stores/notificationStore";
import { IconButton } from "./ui";

const toneStyles = {
  info: { icon: Info, border: "border-l-accent", iconClass: "text-accent-text" },
  success: { icon: CheckCircle2, border: "border-l-success", iconClass: "text-success" },
  warning: { icon: TriangleAlert, border: "border-l-warning", iconClass: "text-warning" },
  error: { icon: AlertCircle, border: "border-l-danger", iconClass: "text-danger" },
} as const;

function NotificationCard({ item }: { item: AppNotification }) {
  const dismiss = useNotificationStore((state) => state.dismiss);
  const runAction = useNotificationStore((state) => state.runAction);
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    // An offer to undo must not expire under the pointer, so toasts with an
    // action stay put until dismissed or used.
    if (item.timeoutMs === null || item.action || hovered || expanded) return;
    const timer = window.setTimeout(() => dismiss(item.id), item.timeoutMs);
    return () => window.clearTimeout(timer);
  }, [item.id, item.timeoutMs, item.action, hovered, expanded, dismiss]);
  const style = toneStyles[item.tone];
  const Icon = style.icon;
  return <div
    role={item.tone === "error" ? "alert" : "status"}
    onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => setHovered(false)}
    className={`pointer-events-auto w-full overflow-hidden rounded-lg border border-line-strong border-l-2 ${style.border} bg-overlay shadow-overlay motion-safe:animate-[toast-in_160ms_ease-out]`}
  >
    <div className="flex items-start gap-3 p-3.5">
      <Icon size={16} strokeWidth={1.8} className={`mt-0.5 shrink-0 ${style.iconClass}`} />
      <div className="min-w-0 flex-1">
        <div className="text-ui font-medium text-primary">{item.title}</div>
        {item.message && <div className="mt-0.5 break-words text-ui leading-5 text-secondary">{item.message}</div>}
        {(item.action || item.detail) && <div className="mt-2 flex flex-wrap items-center gap-3">
          {/* Runs the action and dismisses the toast, so the offer is never applied twice. */}
          {item.action && <button
            type="button"
            onClick={() => runAction(item.id)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-line-strong bg-chrome px-2 text-xs font-medium text-primary transition-colors duration-150 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >{item.action.label}</button>}
          {item.detail && <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="hit-target flex items-center gap-1 rounded text-xs text-muted transition-colors duration-150 hover:text-primary">
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}Details
          </button>}
        </div>}
      </div>
      <IconButton size="sm" label="Dismiss notification" onClick={() => dismiss(item.id)}><X size={14} /></IconButton>
    </div>
    {expanded && item.detail && <pre className="max-h-56 overflow-auto border-t border-line bg-input p-3.5 font-mono text-xs leading-5 whitespace-pre-wrap text-secondary select-text">{item.detail}</pre>}
  </div>;
}

export default function NotificationHost() {
  const items = useNotificationStore((state) => state.items);
  const errorToast = useGitStore((state) => state.errorToast);
  useEffect(() => {
    if (!errorToast) return;
    notify({ tone: "error", title: errorTitle(errorToast.code), message: errorToast.message, detail: errorToast.stderr });
    useGitStore.getState().clearError();
  }, [errorToast]);
  return <div aria-live="polite" className="pointer-events-none absolute bottom-9 right-4 z-50 flex w-[calc(100%-32px)] max-w-md flex-col gap-2">
    {items.map((item) => <NotificationCard key={item.id} item={item} />)}
  </div>;
}
