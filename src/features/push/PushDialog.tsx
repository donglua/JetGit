import { AlertTriangle, ArrowRight, LoaderCircle, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { Badge, Button, Checkbox, IconButton, Select } from "../../components/ui";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { asAppError, type PushPreview } from "../../types/ipc";
import { formatRelativeTime } from "../../utils/time";
import { usePanelDrag } from "../../components/usePanelDrag";

export default function PushDialog() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const pushDialogOpen = useWorkspaceStore((state) => state.pushDialogOpen);
  const setPushDialogOpen = useWorkspaceStore((state) => state.setPushDialogOpen);

  if (!pushDialogOpen || !activeRepo) return null;
  return <PushDialogBody repoPath={activeRepo} onClose={() => setPushDialogOpen(false)} />;
}

function PushDialogBody({ repoPath, onClose }: { repoPath: string; onClose: () => void }) {
  const sync = useGitStore((state) => state.sync);
  const busyAction = useGitStore((state) => state.busyAction);
  const dialogRef = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();

  const [remotes, setRemotes] = useState<string[]>([]);
  const [selectedRemote, setSelectedRemote] = useState<string | null>(null);
  const [preview, setPreview] = useState<PushPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [setUpstream, setSetUpstream] = useState(false);
  const [forceWithLease, setForceWithLease] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(() => dialog.querySelector<HTMLElement>("[data-default-focus]")?.focus());
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const [remoteList, nextPreview] = await Promise.all([
          api.listRemotes(repoPath),
          api.getPushPreview(repoPath, selectedRemote),
        ]);
        if (cancelled) return;
        setRemotes(remoteList);
        setPreview(nextPreview);
        setSetUpstream(!nextPreview.hasUpstream);
        if (!selectedRemote) setSelectedRemote(nextPreview.remote);
      } catch (reason) {
        if (!cancelled) setError(asAppError(reason).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [repoPath, selectedRemote]);

  const pushing = busyAction === "push";
  const canPush = !loading && !pushing && !error && Boolean(preview) && remotes.length > 0;

  const submit = async () => {
    if (!canPush || !preview) return;
    const ok = await sync(repoPath, "push", {
      remote: selectedRemote ?? preview.remote,
      setUpstream,
      forceWithLease,
    });
    if (ok) onClose();
  };

  return (
    <dialog
      ref={(node) => { dialogRef.current = node; panelDrag.panelRef.current = node; }}
      style={panelDrag.offsetStyle}
      aria-labelledby="push-dialog-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === dialogRef.current) onClose(); }}
      className="fixed inset-0 m-auto w-[min(560px,calc(100vw-32px))] rounded-xl border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-[2px]"
    >
      <div {...panelDrag.dragProps} className={`flex h-12 items-center gap-2 border-b border-line bg-chrome px-4 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
        <Upload size={15} className="text-accent-text" />
        <h2 id="push-dialog-title" className="text-sm font-semibold text-primary">Push Commits</h2>
        <IconButton label="Close" size="sm" onClick={onClose} className="ml-auto">
          <X size={14} />
        </IconButton>
      </div>

      <div className="space-y-4 p-4">
        {preview && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2.5 text-ui">
            <Badge tone="accent">{preview.branch}</Badge>
            <ArrowRight size={14} className="text-muted" />
            {remotes.length > 1 ? (
              <Select
                aria-label="Target remote"
                value={selectedRemote ?? preview.remote}
                onChange={(event) => setSelectedRemote(event.target.value)}
                className="h-7"
              >
                {remotes.map((remote) => (
                  <option key={remote} value={remote}>{remote}</option>
                ))}
              </Select>
            ) : (
              <span className="font-mono text-xs text-secondary">{preview.remote}</span>
            )}
            <span className="font-mono text-xs text-secondary">/ {preview.remoteBranch}</span>
            <span className="ml-auto flex items-center gap-2 font-mono text-[11px]">
              <span className="text-vcs-added">↑ {preview.ahead}</span>
              {preview.behind > 0 && <span className="text-vcs-untracked">↓ {preview.behind}</span>}
            </span>
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}

        {!error && !loading && remotes.length === 0 && (
          <div className="rounded-md border border-line bg-panel px-3 py-2.5 text-ui text-muted">
            No Git remotes configured for this repository.
          </div>
        )}

        {loading && (
          <div className="flex h-40 items-center justify-center text-ui text-muted">
            <LoaderCircle size={16} className="mr-2 animate-spin" />
            Loading outgoing commits…
          </div>
        )}

        {!loading && !error && preview && (
          <div className="overflow-hidden rounded-lg border border-line bg-editor">
            <div className="flex h-8 items-center border-b border-line bg-chrome px-3 text-[11px] font-medium text-muted">
              Outgoing commits ({preview.commits.length})
            </div>
            <div className="max-h-56 overflow-auto divide-y divide-line">
              {preview.commits.length ? preview.commits.map((commit) => (
                <div key={commit.hash} className="flex items-center gap-2.5 px-3 py-2 text-ui">
                  <span className="shrink-0 font-mono text-[11px] text-accent-text">{commit.shortHash}</span>
                  <span className="min-w-0 flex-1 truncate text-primary" title={commit.subject}>{commit.subject}</span>
                  <span className="shrink-0 text-[11px] text-muted">{commit.authorName}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">{formatRelativeTime(commit.timestamp)}</span>
                </div>
              )) : (
                <div className="px-3 py-6 text-center text-ui text-muted">
                  Everything up to date with {preview.remote}/{preview.remoteBranch}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="space-y-2.5 text-ui text-secondary">
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox checked={setUpstream} onChange={(event) => setSetUpstream(event.target.checked)} />
            Set upstream tracking branch (<code className="font-mono text-xs">-u</code>)
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox checked={forceWithLease} onChange={(event) => setForceWithLease(event.target.checked)} />
            Force push safely (<code className="font-mono text-xs">--force-with-lease</code>)
          </label>
        </div>

        {(forceWithLease || (preview && preview.behind > 0)) && (
          <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              {forceWithLease
                ? "--force-with-lease will overwrite remote history if your local ref is still up to date."
                : `Remote branch has ${preview?.behind} commit(s) not in local HEAD. Pull or rebase first unless you intend to overwrite history with --force-with-lease.`}
            </span>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            type="button"
            variant={forceWithLease ? "danger" : "primary"}
            data-default-focus="true"
            disabled={!canPush}
            onClick={() => void submit()}
          >
            {pushing ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} />}
            {forceWithLease ? "Force Push" : "Push"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
