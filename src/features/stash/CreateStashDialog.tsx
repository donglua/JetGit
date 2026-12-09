import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, fieldClassName } from "../../components/ui";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { usePanelDrag } from "../../components/usePanelDrag";

/** Shared "Stash Changes…" dialog used by both the Stash panel and the Commit panel. */
export default function CreateStashDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const untrackedCount = useGitStore((state) => state.status?.untracked.length ?? 0);
  const busyAction = useGitStore((state) => state.busyAction);
  const createStash = useGitStore((state) => state.createStash);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const ref = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();

  useEffect(() => {
    if (!open) return;
    setMessage("");
    setIncludeUntracked((useGitStore.getState().status?.untracked.length ?? 0) > 0);
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-default-focus]")?.focus();
  }, [open]);

  const close = () => { ref.current?.close(); onClose(); };
  const submit = () => {
    if (!repo || busyAction) return;
    void createStash(repo, message.trim() ? message.trim() : null, includeUntracked);
    close();
  };

  if (!open) return null;
  return <dialog
    ref={(node) => { ref.current = node; panelDrag.panelRef.current = node; }}
    style={panelDrag.offsetStyle}
    aria-labelledby="stash-dialog-title"
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    className="fixed inset-x-0 top-0 mx-auto mt-24 w-[26rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
  >
    <form onSubmit={(event) => { event.preventDefault(); submit(); }} {...panelDrag.dragProps} className={`p-5 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
      <h2 id="stash-dialog-title" className="text-ui font-semibold text-primary">Stash changes</h2>
      <p className="mt-2 text-ui leading-5 text-secondary">Saved changes are removed from the working tree and can be reapplied later.</p>
      <input
        autoFocus data-default-focus="" value={message} onChange={(event) => setMessage(event.target.value)}
        placeholder="Optional stash message" aria-label="Stash message" className={`mt-3 min-h-9 px-3 py-1.5 ${fieldClassName}`}
      />
      <label className="mt-3 flex cursor-pointer items-center gap-2 text-ui text-secondary">
        <Checkbox checked={includeUntracked} onChange={(event) => setIncludeUntracked(event.target.checked)} />
        Include untracked files
        {untrackedCount > 0 && <span className="font-mono text-[10px] text-muted">{untrackedCount}</span>}
      </label>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={!!busyAction}>Stash</Button>
      </div>
    </form>
  </dialog>;
}
