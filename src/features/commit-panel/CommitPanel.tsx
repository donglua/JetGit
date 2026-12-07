import { AlertTriangle, Archive, CheckCircle2, GitBranchPlus, GitMerge } from "lucide-react";
import { useRef, useState } from "react";
import { Badge, Button, EmptyState, IconButton, PanelHeader } from "../../components/ui";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { FileChange } from "../../types/ipc";
import CreateStashDialog from "../stash/CreateStashDialog";
import ChangeTree from "./ChangeTree";
import CommitComposer from "./CommitComposer";

const EMPTY_FILES: FileChange[] = [];

export default function CommitPanel() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const initRepo = useGitStore((state) => state.initRepo);
  const busyAction = useGitStore((state) => state.busyAction);
  const openMerge = useEditorStore((state) => state.openMerge);
  const [stashing, setStashing] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const changeCount = (status?.changes.length ?? 0) + (status?.untracked.length ?? 0);
  if (status && !status.isGitRepo) return <div className="h-full bg-panel"><EmptyState
    icon={GitBranchPlus}
    title="This directory is not a Git repository"
    description="Initialize Git here to track changes, review history, and create your first commit."
    action={<Button variant="primary" disabled={!!busyAction} onClick={() => repo && void initRepo(repo)}>Initialize Git Repository</Button>}
  /></div>;
  return <section aria-label="Commit panel" className="flex h-full min-h-0 flex-col bg-panel">
    <PanelHeader title="Commit" count={changeCount} actions={<IconButton label="Stash all changes" size="sm" disabled={!changeCount || !!busyAction} onClick={() => setStashing(true)}><Archive size={14} /></IconButton>} />
    <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-auto pb-3">
      {!!status?.conflicts.length && <div className="mb-2 border-b border-danger/30 bg-danger/10 pb-1.5">
        <div className="flex h-8 items-center gap-2 px-3 text-xs font-medium text-danger"><AlertTriangle size={14} />Conflicts<Badge tone="danger">{status.conflicts.length}</Badge></div>
        {status.conflicts.map((file) => <button key={file.path} onClick={() => openMerge(file.path)} className="flex min-h-8 w-full items-center gap-2 px-3 py-1.5 text-left text-ui text-danger transition-colors duration-150 hover:bg-danger/10"><GitMerge size={13} className="shrink-0" /><span className="truncate">{file.path}</span><span className="ml-auto font-mono text-[10px]">{file.conflictCode}</span></button>)}
      </div>}
      {status && !status.changes.length && !status.untracked.length && !status.conflicts.length && <EmptyState compact icon={CheckCircle2} title="Working tree clean" description="New and modified files will appear here, ready to review and commit." />}
      <ChangeTree title="Changes" files={status?.changes ?? EMPTY_FILES} scrollContainerRef={scrollContainerRef} />
      <ChangeTree title="Unversioned Files" files={status?.untracked ?? EMPTY_FILES} untracked scrollContainerRef={scrollContainerRef} />
    </div>
    <CommitComposer />
    <CreateStashDialog open={stashing} onClose={() => setStashing(false)} />
  </section>;
}
