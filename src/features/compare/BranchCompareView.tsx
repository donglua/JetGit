import { ArrowLeftRight, FileDiff, GitCommitHorizontal, GitCompareArrows, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/tauri";
import FileIcon from "../../components/FileIcon";
import SplitPane from "../../components/SplitPane";
import { Badge, Button, IconButton } from "../../components/ui";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { asAppError, type BranchCompareResult } from "../../types/ipc";
import { formatRelativeTime } from "../../utils/time";

export default function BranchCompareView({ tab }: { tab: WorkbenchTab }) {
  const repo = tab.repoPath;
  const baseRef = tab.baseRef ?? "HEAD";
  const targetRef = tab.targetRef ?? "HEAD";
  const openCompare = useEditorStore((state) => state.openCompare);
  const openRangeDiff = useEditorStore((state) => state.openRangeDiff);
  const selectCommit = useGitStore((state) => state.selectCommit);
  const [result, setResult] = useState<BranchCompareResult | null>(null);
  const [direction, setDirection] = useState<"ahead" | "behind">("ahead");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.compareRefs(repo, baseRef, targetRef);
      setResult(data);
    } catch (reason) {
      setError(asAppError(reason).message);
    } finally {
      setLoading(false);
    }
  }, [repo, baseRef, targetRef]);

  useEffect(() => {
    void load();
  }, [load]);

  const commits = result ? (direction === "ahead" ? result.commitsAhead : result.commitsBehind) : [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-chrome px-3 py-1.5 text-ui">
        <GitCompareArrows size={15} className="shrink-0 text-accent-text" />
        <Badge tone="neutral">{baseRef}</Badge>
        <span className="text-muted">←</span>
        <Badge tone="accent">{targetRef}</Badge>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => openCompare(targetRef, baseRef)}
          title="Swap base and target"
        >
          <ArrowLeftRight size={12} />
          Swap
        </Button>
        {result && (
          <div className="ml-2 flex items-center gap-2 font-mono text-[11px] text-muted">
            <span className="text-vcs-added">+{result.ahead} ahead</span>
            <span className="text-vcs-untracked">-{result.behind} behind</span>
            <span className="hidden sm:inline">· merge-base {result.mergeBase.slice(0, 7)}</span>
          </div>
        )}
        <IconButton label="Refresh Comparison" size="sm" onClick={() => void load()} className="ml-auto">
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
        </IconButton>
      </div>

      {error && (
        <div role="alert" className="shrink-0 border-b border-danger/30 bg-danger/10 px-4 py-3 text-ui text-danger">
          {error}
        </div>
      )}

      {loading && !result && (
        <div className="flex flex-1 items-center justify-center text-ui text-muted">
          <LoaderCircle size={16} className="mr-2 animate-spin" />
          Comparing {baseRef} and {targetRef}…
        </div>
      )}

      {result && (
        <SplitPane
          storageKey="branch-compare"
          initialSize={420}
          minSize={240}
          maxSize={720}
          className="min-h-0 flex-1"
          first={
            <div className="flex h-full min-h-0 flex-col border-r border-line bg-panel">
              <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-line bg-chrome px-2 py-1">
                <Button
                  variant={direction === "ahead" ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setDirection("ahead")}
                >
                  Commits Ahead ({result.ahead})
                </Button>
                <Button
                  variant={direction === "behind" ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setDirection("behind")}
                >
                  Commits Behind ({result.behind})
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto divide-y divide-line">
                {commits.length ? commits.map((commit) => (
                  <button
                    key={commit.hash}
                    type="button"
                    onClick={() => {
                      const workspace = useWorkspaceStore.getState();
                      if (!workspace.logVisible) workspace.toggleLog();
                      void selectCommit(repo, commit.hash);
                    }}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-ui transition-colors duration-150 hover:bg-hover"
                  >
                    <GitCommitHorizontal size={13} className="shrink-0 text-accent-text" />
                    <span className="shrink-0 font-mono text-[11px] text-accent-text">{commit.shortHash}</span>
                    <span className="min-w-0 flex-1 truncate text-primary" title={commit.subject}>{commit.subject}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">{formatRelativeTime(commit.timestamp)}</span>
                  </button>
                )) : (
                  <div className="p-6 text-center text-ui text-muted">
                    No commits {direction}
                  </div>
                )}
              </div>
            </div>
          }
          second={
            <div className="flex h-full min-h-0 flex-col bg-editor">
              <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-chrome px-3 py-1 text-xs font-medium text-secondary">
                <FileDiff size={13} className="text-muted" />
                <span>Changed Files ({result.files.length})</span>
                <span className="ml-auto font-mono text-[11px] text-muted">
                  {result.mergeBase.slice(0, 7)}..{targetRef}
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-auto divide-y divide-line">
                {result.files.length ? result.files.map((file) => (
                  <button
                    key={`${file.status}:${file.path}`}
                    type="button"
                    onClick={() => openRangeDiff(result.mergeBase, result.targetRef, file.path, file.oldPath, true)}
                    onDoubleClick={() => openRangeDiff(result.mergeBase, result.targetRef, file.path, file.oldPath, false)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-ui transition-colors duration-150 hover:bg-hover"
                    title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  >
                    <span className="w-4 shrink-0 text-center font-mono text-[11px] text-muted">{file.status}</span>
                    <FileIcon name={file.path} size={14} />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-primary">{file.path}</span>
                    {file.oldPath && <span className="shrink-0 font-mono text-[11px] text-muted">← {file.oldPath}</span>}
                  </button>
                )) : (
                  <div className="p-6 text-center text-ui text-muted">
                    No file differences between merge base and {targetRef}
                  </div>
                )}
              </div>
            </div>
          }
        />
      )}
    </div>
  );
}
