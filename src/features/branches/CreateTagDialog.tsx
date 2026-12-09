import { Tag, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, fieldClassName, IconButton } from "../../components/ui";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { validateBranchName } from "../../utils/branchGroups";
import { usePanelDrag } from "../../components/usePanelDrag";

export default function CreateTagDialog() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const tagDialogOpen = useWorkspaceStore((state) => state.tagDialogOpen);
  const tagDialogTarget = useWorkspaceStore((state) => state.tagDialogTarget);
  const closeTagDialog = useWorkspaceStore((state) => state.closeTagDialog);

  if (!tagDialogOpen || !activeRepo) return null;
  return (
    <CreateTagBody
      key={tagDialogTarget ?? "HEAD"}
      repoPath={activeRepo}
      initialTarget={tagDialogTarget ?? "HEAD"}
      onClose={closeTagDialog}
    />
  );
}

function CreateTagBody({
  repoPath,
  initialTarget,
  onClose,
}: {
  repoPath: string;
  initialTarget: string;
  onClose: () => void;
}) {
  const createTag = useGitStore((state) => state.createTag);
  const busyAction = useGitStore((state) => state.busyAction);
  const dialogRef = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();
  const [name, setName] = useState("");
  const [target, setTarget] = useState(initialTarget);
  const [message, setMessage] = useState("");
  const [pushAfter, setPushAfter] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(() => dialog.querySelector<HTMLElement>("[data-default-focus]")?.focus());
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  const validationError = name.trim() ? validateBranchName(name.trim()) : null;
  const canSubmit = Boolean(name.trim()) && !validationError && !busyAction;

  const submit = async () => {
    if (!canSubmit) return;
    const ok = await createTag(
      repoPath,
      name.trim(),
      target.trim() || null,
      message.trim() || null,
      pushAfter,
    );
    if (ok) onClose();
  };

  return (
    <dialog
      ref={(node) => { dialogRef.current = node; panelDrag.panelRef.current = node; }}
      style={panelDrag.offsetStyle}
      aria-labelledby="create-tag-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === dialogRef.current) onClose(); }}
      className="fixed inset-0 m-auto w-[min(440px,calc(100vw-32px))] rounded-xl border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-[2px]"
    >
      <div {...panelDrag.dragProps} className={`flex h-12 items-center gap-2 border-b border-line bg-chrome px-4 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
        <Tag size={15} className="text-accent-text" />
        <h2 id="create-tag-title" className="text-sm font-semibold text-primary">New Tag</h2>
        <IconButton label="Close" size="sm" onClick={onClose} className="ml-auto">
          <X size={14} />
        </IconButton>
      </div>

      <form
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
        className="space-y-4 p-4"
      >
        <div>
          <label htmlFor="tag-name-input" className="mb-1.5 block text-xs font-medium text-secondary">
            Tag name
          </label>
          <input
            id="tag-name-input"
            data-default-focus="true"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="v1.0.0"
            className={`min-h-9 px-3 py-1.5 font-mono ${fieldClassName}`}
          />
          {validationError && <p className="mt-1 text-xs text-danger">{validationError}</p>}
        </div>

        <div>
          <label htmlFor="tag-target-input" className="mb-1.5 block text-xs font-medium text-secondary">
            Target revision
          </label>
          <input
            id="tag-target-input"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder="HEAD"
            className={`min-h-9 px-3 py-1.5 font-mono ${fieldClassName}`}
          />
        </div>

        <div>
          <label htmlFor="tag-message-input" className="mb-1.5 block text-xs font-medium text-secondary">
            Annotation message <span className="font-normal text-muted">(optional — leave empty for lightweight tag)</span>
          </label>
          <textarea
            id="tag-message-input"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Release notes or tag message"
            className={`h-20 resize-none px-3 py-2 ${fieldClassName}`}
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-ui text-secondary">
          <Checkbox checked={pushAfter} onChange={(event) => setPushAfter(event.target.checked)} />
          Push tag to default remote
        </label>

        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!canSubmit}>Create Tag</Button>
        </div>
      </form>
    </dialog>
  );
}
