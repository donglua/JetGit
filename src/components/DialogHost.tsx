import { useEffect, useRef, useState } from "react";
import { useDialogStore, type PendingDialog } from "../stores/dialogStore";
import { Button, fieldClassName } from "./ui";
import { usePanelDrag } from "./usePanelDrag";

export default function DialogHost() {
  const pending = useDialogStore((state) => state.pending);
  if (!pending) return null;
  return <DialogBody key={pending.id} pending={pending} />;
}

function DialogBody({ pending }: { pending: PendingDialog }) {
  const resolve = useDialogStore((state) => state.resolve);
  const ref = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();
  const [value, setValue] = useState(() =>
    pending.kind === "prompt"
      ? pending.initialValue ?? ""
      : pending.kind === "choice"
        ? pending.initialValue ?? pending.options[0]?.value ?? ""
        : "",
  );
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-default-focus]")?.focus();
  }, []);
  const cancel = () => resolve(pending.kind === "confirm" ? false : null);
  const trimmed = value.trim();
  const validation = pending.kind === "prompt" && trimmed ? pending.validate?.(trimmed) ?? null : null;
  const selectedOption = pending.kind === "choice" ? pending.options.find((opt) => opt.value === value) : undefined;
  const canSubmit = pending.kind === "confirm" || (pending.kind === "choice" ? !!selectedOption : trimmed.length > 0 && !validation);
  const submit = () => { if (canSubmit) resolve(pending.kind === "confirm" ? true : pending.kind === "choice" ? value : trimmed); };
  const danger = (pending.kind === "confirm" && !!pending.danger) || !!selectedOption?.danger;
  return <dialog
    ref={(node) => { ref.current = node; panelDrag.panelRef.current = node; }}
    style={panelDrag.offsetStyle}
    aria-labelledby="app-dialog-title"
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onClick={(event) => { if (event.target === event.currentTarget) cancel(); }}
    className="fixed inset-x-0 top-0 mx-auto mt-24 w-[26rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
  >
    <form onSubmit={(event) => { event.preventDefault(); submit(); }} {...panelDrag.dragProps} className={`p-5 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
      <h2 id="app-dialog-title" className="text-ui font-semibold text-primary">{pending.title}</h2>
      {pending.message && <p className="mt-2 whitespace-pre-wrap text-ui leading-5 text-secondary">{pending.message}</p>}
      {pending.kind === "prompt" && <>
        <input
          autoFocus data-default-focus="" value={value} onChange={(event) => setValue(event.target.value)}
          placeholder={pending.placeholder} aria-label={pending.title} aria-invalid={!!validation}
          className={`mt-3 min-h-9 px-3 py-1.5 ${fieldClassName} ${validation ? "border-danger focus:border-danger focus:ring-danger/20" : ""}`}
        />
        <div className="mt-1.5 min-h-4 text-xs text-danger" aria-live="polite">{validation}</div>
      </>}
      {pending.kind === "choice" && <div role="radiogroup" aria-label={pending.title} className="mt-3 space-y-2">
        {pending.options.map((opt) => {
          const checked = value === opt.value;
          return <label key={opt.value} className={`flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors duration-150 ${checked ? (opt.danger ? "border-danger/60 bg-danger/10" : "border-accent bg-selected/50") : "border-line bg-panel hover:bg-hover"}`}>
            <input type="radio" name="dialog-choice" value={opt.value} checked={checked} onChange={() => setValue(opt.value)} className="mt-0.5 accent-accent" data-default-focus={checked ? "" : undefined} />
            <div className="min-w-0">
              <div className={`text-ui font-medium ${opt.danger ? "text-danger" : "text-primary"}`}>{opt.label}</div>
              <div className="mt-0.5 text-xs leading-4 text-secondary">{opt.description}</div>
            </div>
          </label>;
        })}
      </div>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={cancel} autoFocus={pending.kind === "confirm" && danger} data-default-focus={pending.kind === "confirm" && danger ? "" : undefined}>{pending.kind === "confirm" ? pending.cancelLabel ?? "Cancel" : "Cancel"}</Button>
        <Button variant={danger ? "danger" : "primary"} type="submit" disabled={!canSubmit} autoFocus={pending.kind === "confirm" && !danger} data-default-focus={pending.kind === "confirm" && !danger ? "" : undefined}>{pending.confirmLabel ?? "OK"}</Button>
      </div>
    </form>
  </dialog>;
}
