import { Cherry, Copy, GitBranchPlus, GitCompareArrows, GitPullRequest, History, LoaderCircle, RefreshCw, RotateCcw, Search, Tag, Undo2, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import SplitPane from "../../components/SplitPane";
import { useContextMenu } from "../../components/useContextMenu";
import { Badge, Button, EmptyState, IconButton, PanelHeader, Select } from "../../components/ui";
import { chooseAction, confirmAction, promptAction } from "../../stores/dialogStore";
import { useEditorStore } from "../../stores/editorStore";
import { buildLogQueryKey, useGitStore } from "../../stores/gitStore";
import { notify } from "../../stores/notificationStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { CommitLogItem, ResetMode } from "../../types/ipc";
import { validateBranchName } from "../../utils/branchGroups";
import { appendGraphLayout, createEmptyGraphLayout, type GraphLayoutState, type GraphRow } from "../../utils/graphLayout";
import { formatDateTime, formatRelativeTime } from "../../utils/time";
import { computeChunkedRange, scrollTopToReveal, shouldLoadMore, type ChunkRange } from "../../utils/virtualList";
import CommitDetailPane from "./CommitDetailPane";
import CommitGraphSvg from "./CommitGraphSvg";

const ROW_HEIGHT = 36;
const CHUNK_SIZE = 10;
const OVERSCAN_CHUNKS = 2;
const refTone = (ref: string) => ref.includes("HEAD") ? "success" : ref.startsWith("tag:") ? "warning" : "accent";

interface CommitLogChunkProps {
  startIndex: number;
  endIndex: number;
  logItems: CommitLogItem[];
  rows: GraphRow[];
  laneStep: number;
  selectedHashInChunk: string | null;
  onSelect: (index: number) => void;
  onOpenMenu: (event: MouseEvent, commit: CommitLogItem, index: number) => void;
}

const CommitLogChunk = memo(function CommitLogChunk({
  startIndex,
  endIndex,
  logItems,
  rows,
  laneStep,
  selectedHashInChunk,
  onSelect,
  onOpenMenu,
}: CommitLogChunkProps) {
  return (
    <div
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: (endIndex - startIndex) * ROW_HEIGHT,
        transform: `translate3d(0, ${startIndex * ROW_HEIGHT}px, 0)`,
        contain: "layout style paint",
      }}
    >
      {logItems.slice(startIndex, endIndex).map((commit, offset) => {
        const index = startIndex + offset;
        const selected = commit.hash === selectedHashInChunk;
        return (
          <div
            key={commit.hash}
            id={`commit-${commit.hash}`}
            role="option"
            aria-selected={selected}
            style={{ height: ROW_HEIGHT }}
            onClick={() => onSelect(index)}
            onContextMenu={(event) => onOpenMenu(event, commit, index)}
            className={`flex cursor-pointer items-center border-b border-line/50 pr-3 text-ui leading-snug hover:bg-hover ${selected ? "bg-selected shadow-[inset_2px_0_0_var(--accent)] hover:bg-selected" : ""}`}
          >
            <CommitGraphSvg row={rows[index]} laneCount={rows[index].laneCount} laneStep={laneStep} />
            <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 pr-2">
              <span className="min-w-0 truncate text-primary" title={commit.subject}>{commit.subject}</span>
              {commit.refs.length > 0 && (
                <div className="flex max-w-[45%] shrink-0 items-center gap-1 overflow-hidden">
                  {commit.refs.slice(0, 3).map((ref) => <Badge key={ref} tone={refTone(ref)} className="font-normal">{ref}</Badge>)}
                </div>
              )}
            </div>
            <span className="w-28 shrink-0 truncate text-xs text-muted">{commit.authorName}</span>
            <span className="w-20 shrink-0 text-right text-[11px] text-muted" title={formatDateTime(commit.timestamp)}>{formatRelativeTime(commit.timestamp)}</span>
          </div>
        );
      })}
    </div>
  );
});

interface CommitLogListProps {
  repo: string | null;
  queryKey: string | null;
  logItems: CommitLogItem[];
  rows: GraphRow[];
  laneStep: number;
  selectedHash: string | null;
  logLoading: boolean;
  logHasMore: boolean;
  logBranch: string | null;
  logSearch: string;
  loadLog: (repoPath: string, reset?: boolean) => Promise<void>;
  selectCommit: (repoPath: string, hash: string) => Promise<void>;
  onOpenMenu: (event: MouseEvent, commit: CommitLogItem) => void;
}

const CommitLogList = memo(function CommitLogList({
  repo,
  queryKey,
  logItems,
  rows,
  laneStep,
  selectedHash,
  logLoading,
  logHasMore,
  logBranch,
  logSearch,
  loadLog,
  selectCommit,
  onOpenMenu,
}: CommitLogListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const viewportHeightRef = useRef(400);
  const prevQueryKeyRef = useRef(queryKey);
  const repoRef = useRef(repo);
  repoRef.current = repo;
  const logItemsRef = useRef(logItems);
  logItemsRef.current = logItems;

  const [range, setRange] = useState<ChunkRange>(() => computeChunkedRange(0, 400, ROW_HEIGHT, logItems.length, CHUNK_SIZE, OVERSCAN_CHUNKS));
  const rangeRef = useRef<ChunkRange | null>(range);

  const syncRange = useCallback((count: number, forceReset = false) => {
    const element = listRef.current;
    const scrollTop = element?.scrollTop ?? 0;
    const height = element && element.clientHeight > 0 ? element.clientHeight : viewportHeightRef.current;
    viewportHeightRef.current = height;
    const prev = forceReset ? null : rangeRef.current;
    const next = computeChunkedRange(scrollTop, height, ROW_HEIGHT, count, CHUNK_SIZE, OVERSCAN_CHUNKS, prev);
    if (
      rangeRef.current &&
      next.startChunk === rangeRef.current.startChunk &&
      next.endChunk === rangeRef.current.endChunk &&
      next.start === rangeRef.current.start &&
      next.end === rangeRef.current.end
    ) {
      return;
    }
    rangeRef.current = next;
    setRange(next);
  }, []);

  useLayoutEffect(() => {
    const element = listRef.current;
    let queryChanged = false;
    if (element && prevQueryKeyRef.current !== queryKey) {
      prevQueryKeyRef.current = queryKey;
      element.scrollTop = 0;
      queryChanged = true;
    }
    syncRange(logItems.length, queryChanged);
  }, [queryKey, logItems.length, syncRange]);

  useEffect(() => {
    const element = listRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (element.clientHeight > 0) viewportHeightRef.current = element.clientHeight;
      syncRange(logItemsRef.current.length);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [syncRange]);

  useEffect(() => {
    if (repo && logHasMore && !logLoading && shouldLoadMore(range.end, logItems.length)) {
      void loadLog(repo);
    }
  }, [repo, logHasMore, logLoading, range.end, logItems.length, loadLog]);

  const selectedIndex = useMemo(
    () => (selectedHash ? logItems.findIndex((commit) => commit.hash === selectedHash) : -1),
    [logItems, selectedHash],
  );

  const selectAt = useCallback((index: number) => {
    const currentRepo = repoRef.current;
    const items = logItemsRef.current;
    const commit = items[index];
    if (!currentRepo || !commit) return;
    void selectCommit(currentRepo, commit.hash);
    const element = listRef.current;
    if (element) {
      const nextTop = scrollTopToReveal(index, ROW_HEIGHT, element.scrollTop, element.clientHeight);
      if (nextTop !== element.scrollTop) {
        element.scrollTop = nextTop;
        syncRange(items.length);
      }
    }
  }, [selectCommit, syncRange]);

  const handleOpenRowMenu = useCallback((event: MouseEvent, commit: CommitLogItem, index: number) => {
    selectAt(index);
    onOpenMenu(event, commit);
  }, [selectAt, onOpenMenu]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!logItems.length) return;
    const last = logItems.length - 1;
    const page = Math.max(1, Math.floor(viewportHeightRef.current / ROW_HEIGHT) - 1);
    const targets: Record<string, number> = {
      ArrowDown: Math.min(last, selectedIndex + 1),
      ArrowUp: Math.max(0, selectedIndex - 1),
      Home: 0,
      End: last,
      PageDown: Math.min(last, Math.max(0, selectedIndex) + page),
      PageUp: Math.max(0, selectedIndex - page),
    };
    if (event.key in targets) {
      event.preventDefault();
      selectAt(targets[event.key]);
    }
  };

  const chunks: number[] = [];
  for (let chunkIndex = range.startChunk; chunkIndex < range.endChunk; chunkIndex++) {
    if (chunkIndex * CHUNK_SIZE < logItems.length) chunks.push(chunkIndex);
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="Commits"
      tabIndex={0}
      aria-activedescendant={selectedHash ? `commit-${selectedHash}` : undefined}
      onKeyDown={onKeyDown}
      onScroll={() => syncRange(logItemsRef.current.length)}
      style={{ overflowAnchor: "none", contain: "layout paint" }}
      className="h-full overflow-y-auto overflow-x-hidden outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/50"
    >
      {logItems.length > 0 && (
        <div style={{ height: logItems.length * ROW_HEIGHT, position: "relative", isolation: "isolate" }}>
          {chunks.map((chunkIndex) => {
            const startIndex = chunkIndex * CHUNK_SIZE;
            const endIndex = Math.min(logItems.length, startIndex + CHUNK_SIZE);
            const selectedHashInChunk = selectedIndex >= startIndex && selectedIndex < endIndex ? selectedHash : null;
            return (
              <CommitLogChunk
                key={chunkIndex}
                startIndex={startIndex}
                endIndex={endIndex}
                logItems={logItems}
                rows={rows}
                laneStep={laneStep}
                selectedHashInChunk={selectedHashInChunk}
                onSelect={selectAt}
                onOpenMenu={handleOpenRowMenu}
              />
            );
          })}
        </div>
      )}
      {logLoading && !logItems.length && (
        <div aria-busy="true" aria-label="Loading commits">
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className="flex h-9 items-center gap-4 border-b border-line/50 px-4">
              <div className="h-2 w-2 animate-pulse rounded-full bg-hover" />
              <div className="h-3 animate-pulse rounded bg-hover" style={{ width: `${62 - index * 4}%` }} />
              <div className="ml-auto h-3 w-20 animate-pulse rounded bg-hover opacity-60" />
            </div>
          ))}
        </div>
      )}
      {logLoading && !!logItems.length && (
        <div className="flex items-center justify-center gap-2 p-3 text-ui text-muted">
          <LoaderCircle size={13} className="animate-spin" />
          Loading…
        </div>
      )}
      {!logLoading && !logItems.length && (
        <EmptyState
          compact
          icon={History}
          title="No commits found"
          description={logBranch || logSearch ? "Try another branch or clear the search filter." : "Commits will appear here after you create your first snapshot."}
        />
      )}
    </div>
  );
});

export default function GitLogDrawer() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const openTagDialog = useWorkspaceStore((state) => state.openTagDialog);
  const openCompare = useEditorStore((state) => state.openCompare);

  const isGitRepoFlag = useGitStore((state) => state.status?.isGitRepo);
  const repoState = useGitStore((state) => state.status?.state ?? "normal");
  const headOid = useGitStore((state) => state.status?.headOid ?? null);
  const currentBranch = useGitStore((state) => state.status?.branch ?? "HEAD");
  const branches = useGitStore((state) => state.branches);
  const logItems = useGitStore((state) => state.logItems);
  const selectedHash = useGitStore((state) => state.selectedHash);
  const logLoading = useGitStore((state) => state.logLoading);
  const logHasMore = useGitStore((state) => state.logHasMore);
  const logBranch = useGitStore((state) => state.logBranch);
  const logSearch = useGitStore((state) => state.logSearch);
  const logPath = useGitStore((state) => state.logPath);
  const logQueryKey = useGitStore((state) => state.logQueryKey);
  const logStale = useGitStore((state) => state.logStale);
  const setLogPath = useGitStore((state) => state.setLogPath);
  const loadLog = useGitStore((state) => state.loadLog);
  const selectCommit = useGitStore((state) => state.selectCommit);
  const setLogFilter = useGitStore((state) => state.setLogFilter);
  const initRepo = useGitStore((state) => state.initRepo);
  const createBranch = useGitStore((state) => state.createBranch);
  const cherryPick = useGitStore((state) => state.cherryPick);
  const revertCommit = useGitStore((state) => state.revertCommit);
  const rebaseBranch = useGitStore((state) => state.rebaseBranch);
  const resetToCommit = useGitStore((state) => state.resetToCommit);

  const [search, setSearch] = useState(logSearch);
  const [branch, setBranch] = useState(logBranch ?? "");
  const { menu, openAt, close } = useContextMenu<CommitLogItem>();
  const graphCacheRef = useRef<{ items: CommitLogItem[]; state: GraphLayoutState }>({
    items: [],
    state: createEmptyGraphLayout(),
  });
  const graphState = useMemo(() => {
    const prev = graphCacheRef.current;
    if (logItems === prev.items) return prev.state;
    const prevLen = prev.items.length;
    const nextState =
      prevLen > 0 &&
      logItems.length >= prevLen &&
      logItems[0] === prev.items[0] &&
      logItems[prevLen - 1] === prev.items[prevLen - 1]
        ? appendGraphLayout(prev.state, logItems.slice(prevLen))
        : appendGraphLayout(createEmptyGraphLayout(), logItems);
    graphCacheRef.current = { items: logItems, state: nextState };
    return nextState;
  }, [logItems]);
  const rows = graphState.rows;
  const laneStep = graphState.maxLaneCount > 12 ? 9 : 11;
  const expectedQueryKey = repo ? buildLogQueryKey(repo, logBranch, logSearch, logPath) : null;

  useEffect(() => {
    setBranch(logBranch ?? "");
    setSearch(logSearch);
  }, [logBranch, logSearch]);

  useEffect(() => {
    if (!repo || !isGitRepoFlag || !expectedQueryKey) return;
    if (logStale || (!logLoading && logQueryKey !== expectedQueryKey)) {
      void loadLog(repo, true);
    }
  }, [repo, isGitRepoFlag, expectedQueryKey, logQueryKey, logStale, logLoading, loadLog]);

  if (isGitRepoFlag === false) {
    return (
      <div className="h-full border-t border-line bg-panel">
        <EmptyState
          icon={GitBranchPlus}
          title="Git Log needs a repository"
          description="Initialize Git in this directory to start building a commit history."
          action={<Button variant="primary" onClick={() => repo && void initRepo(repo)}>Initialize Git</Button>}
        />
      </div>
    );
  }

  const applyFilter = (nextBranch = branch, nextSearch = search) => {
    if (!repo) return;
    setLogFilter(nextBranch || null, nextSearch.trim());
    void useGitStore.getState().loadLog(repo, true);
  };

  const menuItems = (commit: CommitLogItem): MenuItem[] => [
    { id: "copy-hash", label: "Copy Revision Number", icon: Copy, onSelect: () => void navigator.clipboard.writeText(commit.hash).then(() => notify({ tone: "success", title: "Copied revision number", message: commit.shortHash })) },
    { id: "copy-subject", label: "Copy Commit Subject", onSelect: () => void navigator.clipboard.writeText(commit.subject) },
    { type: "separator", id: "sep" },
    { id: "new-branch", label: "New Branch…", icon: GitBranchPlus, onSelect: () => void (async () => {
      if (!repo) return;
      const name = await promptAction({ title: `New branch from ${commit.shortHash}`, placeholder: "Branch name", confirmLabel: "Create", validate: validateBranchName });
      if (name) await createBranch(repo, name, commit.hash);
    })() },
    { id: "new-tag", label: "New Tag…", icon: Tag, onSelect: () => openTagDialog(commit.hash) },
    { id: "compare-head", label: "Compare with Local HEAD", icon: GitCompareArrows, disabled: commit.hash === headOid, onSelect: () => openCompare(commit.shortHash, currentBranch) },
    { type: "separator", id: "sep-ops" },
    { id: "cherry-pick", label: "Cherry-Pick", icon: Cherry, disabled: isGitRepoFlag === true && repoState !== "normal", onSelect: () => { if (repo) void cherryPick(repo, commit.hash); } },
    { id: "revert", label: "Revert Commit…", icon: Undo2, disabled: isGitRepoFlag === true && repoState !== "normal", onSelect: () => void (async () => {
      if (!repo) return;
      const isMerge = commit.parents.length > 1;
      const ok = await confirmAction({
        title: `Revert ${commit.shortHash}?`,
        message: isMerge ? `Creates a new commit undoing merge "${commit.subject}" (mainline parent 1).` : `Creates a new commit undoing "${commit.subject}".`,
        confirmLabel: "Revert",
      });
      if (ok) await revertCommit(repo, commit.hash, isMerge ? 1 : null);
    })() },
    { id: "rebase", label: "Rebase Current Branch onto Here…", icon: GitPullRequest, disabled: isGitRepoFlag === true && repoState !== "normal", onSelect: () => void (async () => {
      if (!repo) return;
      const ok = await confirmAction({
        title: `Rebase ${currentBranch} onto ${commit.shortHash}?`,
        message: commit.subject,
        confirmLabel: "Rebase",
      });
      if (ok) await rebaseBranch(repo, commit.hash);
    })() },
    { id: "reset", label: "Reset Current Branch to Here…", icon: RotateCcw, danger: true, disabled: isGitRepoFlag === true && repoState !== "normal", onSelect: () => void (async () => {
      if (!repo) return;
      const mode = await chooseAction<ResetMode>({
        title: `Reset ${currentBranch} to ${commit.shortHash}`,
        message: commit.subject,
        confirmLabel: "Reset",
        initialValue: "mixed",
        options: [
          { value: "soft", label: "Soft", description: "Moves HEAD only. Keeps index and working tree unchanged." },
          { value: "mixed", label: "Mixed", description: "Resets index, keeps working tree changes as local modifications." },
          { value: "hard", label: "Hard", description: "Discards all tracked changes in index and working tree. Cannot be undone.", danger: true },
        ],
      });
      if (mode) await resetToCommit(repo, commit.hash, mode);
    })() },
  ];

  return <section aria-label="Git history" className="flex h-full min-h-0 flex-col border-t border-line bg-panel">
    <PanelHeader title="Git Log" count={logItems.length} actions={<div className="flex items-center gap-1.5">
      <Select aria-label="Filter by branch" value={branch} onChange={(event) => { const next = event.target.value; setBranch(next); applyFilter(next, search); }} className="max-w-40">
        <option value="">All Branches</option>
        {branches.filter((item) => !item.isRemote).map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
      </Select>
      <form role="search" onSubmit={(event) => { event.preventDefault(); applyFilter(); }} className="flex h-7 w-44 min-w-32 items-center gap-1.5 rounded-md border border-line bg-input px-2 transition-[border-color,box-shadow] duration-150 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20 sm:w-52">
        <Search size={12} className="shrink-0 text-muted" />
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search commits" aria-label="Search commits" className="min-w-0 flex-1 bg-transparent text-xs text-primary outline-none placeholder:text-muted" />
        {search && <button type="button" aria-label="Clear commit search" onClick={() => { setSearch(""); applyFilter(branch, ""); }} className="text-muted hover:text-primary"><X size={11} /></button>}
      </form>
      <IconButton label="Refresh Git Log" size="sm" disabled={logLoading} onClick={() => repo && void loadLog(repo, true)}><RefreshCw size={13} className={logLoading ? "animate-spin" : ""} /></IconButton>
    </div>} />
    {logPath && <div className="flex h-7 shrink-0 items-center gap-2 border-b border-line bg-chrome/60 px-3 text-xs text-secondary">
      <History size={12} className="shrink-0 text-accent-text" />
      <span className="truncate font-mono text-primary" title={logPath}>History: {logPath}</span>
      <button type="button" aria-label="Clear path filter" onClick={() => { setLogPath(null); if (repo) void loadLog(repo, true); }} className="ml-auto flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-hover hover:text-primary"><X size={12} /></button>
    </div>}
    <SplitPane
      storageKey="log-detail"
      initialSize={620}
      minSize={320}
      maxSize={900}
      className="min-h-0 flex-1"
      first={
        <CommitLogList
          repo={repo}
          queryKey={expectedQueryKey}
          logItems={logItems}
          rows={rows}
          laneStep={laneStep}
          selectedHash={selectedHash}
          logLoading={logLoading}
          logHasMore={logHasMore}
          logBranch={logBranch}
          logSearch={logSearch}
          loadLog={loadLog}
          selectCommit={selectCommit}
          onOpenMenu={openAt}
        />
      }
      second={<CommitDetailPane />}
    />
    {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.payload)} onClose={close} label={`Actions for ${menu.payload.shortHash}`} />}
  </section>;
}
