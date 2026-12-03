import { AlertTriangle, GitBranchPlus, GitMerge } from "lucide-react";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import ChangeTree from "./ChangeTree";
import CommitComposer from "./CommitComposer";

export default function CommitPanel() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const initRepo = useGitStore((state) => state.initRepo);
  const busyAction = useGitStore((state) => state.busyAction);
  const openMerge = useEditorStore((state) => state.openMerge);
  if (status && !status.isGitRepo) return <div className="flex h-full flex-col items-center justify-center gap-3 p-5 text-center">
    <GitBranchPlus size={28} className="text-[#868A91]" />
    <div className="text-[13px] leading-5 text-[#868A91]">This directory is not a Git repository.</div>
    <button disabled={!!busyAction} onClick={() => repo && void initRepo(repo)} className="rounded bg-[#3574F0] px-3 py-1.5 text-[13px] text-white">Initialize Git Repository</button>
  </div>;
  return <div className="flex h-full min-h-0 flex-col bg-[#25272A]">
    <div className="flex h-9 shrink-0 items-center border-b border-[#393B40] px-3 text-[13px] font-medium">Commit<span className="ml-2 text-[#868A91]">{(status?.changes.length ?? 0) + (status?.untracked.length ?? 0)}</span></div>
    <div className="min-h-0 flex-1 overflow-auto pb-2">
      {!!status?.conflicts.length && <div className="mb-2 border-b border-[#5E383D] bg-[#38292C] py-1">
        <div className="flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-[#F7A3AC]"><AlertTriangle size={13} />Conflicts<span>{status.conflicts.length}</span></div>
        {status.conflicts.map((file) => <button key={file.path} onClick={() => openMerge(file.path)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-[#F7A3AC] hover:bg-[#493035]"><GitMerge size={13} /><span className="truncate">{file.path}</span><span className="ml-auto text-[11px]">{file.conflictCode}</span></button>)}
      </div>}
      {status && !status.changes.length && !status.untracked.length && !status.conflicts.length && <div className="px-3 py-8 text-center text-[13px] text-[#868A91]">No local changes</div>}
      <ChangeTree title="Changes" files={status?.changes ?? []} />
      <ChangeTree title="Unversioned Files" files={status?.untracked ?? []} untracked />
    </div>
    <CommitComposer />
  </div>;
}
