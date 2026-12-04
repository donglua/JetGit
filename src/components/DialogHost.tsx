import { useEffect, useRef, useState } from "react";
import { useDialogStore, type PendingDialog } from "../stores/dialogStore";
import { Button, fieldClassName } from "./ui";

export default function DialogHost() {
  const pending = useDialogStore((state) => state.pending);
  if (!pending) return null;
  return <DialogBody key={pending.id} pending={pending} />;
}

function DialogBody({ pending }: { pending: PendingDialog }) {
  const resolve = useDialogStore((state) => state.resolve);
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(pending.kind === "prompt" ? pending.initialValue ?? "" : "");
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-default-focus]")?.focus();
  }, []);
  const cancel = () => resolve(pending.kind === "confirm" ? false : null);
  const trimmed = value.trim();
  const validation = pending.kind === "prompt" && trimmed ? pending.validate?.(trimmed) ?? null : null;
  const canSubmit = pending.kind === "confirm" || (trimmed.length > 0 && !validation);
  const submit = () => { if (canSubmit) resolve(pending.kind === "confirm" ? true : trimmed); };
  const danger = pending.kind === "confirm" && !!pending.danger;
  return <dialog
    ref={ref}
    aria-labelledby="app-dialog-title"
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onClick={(event) => { if (event.target === event.currentTarget) cancel(); }}
    className="fixed inset-x-0 top-0 mx-auto mt-24 w-[26rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
  >
    <form onSubmit={(event) => { event.preventDefault(); submit(); }} className="p-5">
      <h2 id="app-dialog-title" className="text-ui font-semibold text-primary">{pending.title}</h2>
      {pending.message && <p className="mt-2 whitespace-pre-wrap text-ui leading-5 text-secondary">{pending.message}</p>}
      {pending.kind === "prompt" && <>
        <input
          autoFocus data-default-focus="" value={value} onChange={(event) => setValue(event.target.value)}
          placeholder={pending.placeholder} aria-label={pending.title} aria-invalid={!!validation}
          className={`mt-3 h-9 px-3 ${fieldClassName} ${validation ? "border-danger focus:border-danger focus:ring-danger/20" : ""}`}
        />
        <div className="mt-1.5 min-h-4 text-xs text-danger" aria-live="polite">{validation}</div>
      </>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={cancel} autoFocus={danger} data-default-focus={danger ? "" : undefined}>{pending.kind === "confirm" ? pending.cancelLabel ?? "Cancel" : "Cancel"}</Button>
        <Button variant={danger ? "danger" : "primary"} type="submit" disabled={!canSubmit} autoFocus={pending.kind === "confirm" && !danger} data-default-focus={pending.kind === "confirm" && !danger ? "" : undefined}>{pending.confirmLabel ?? "OK"}</Button>
      </div>
    </form>
  </dialog>;
}
