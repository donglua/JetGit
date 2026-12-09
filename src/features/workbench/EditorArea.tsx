import { open } from "@tauri-apps/plugin-dialog";
import { Code2, FolderGit2, FolderOpen } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Button, EmptyState } from "../../components/ui";
import { flushLiveBuffer, useEditorStore } from "../../stores/editorStore";
import { useStatusStore } from "../../stores/statusStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { baseName, parentHint } from "../../utils/paths";
import { MAX_KEPT_ALIVE_TABS, reconcileKeptAliveTabs } from "../../utils/tabKeepAlive";
import DiffViewer from "../diff/DiffViewer";
import SourceEditor from "../editor/SourceEditor";
import TabBar from "./TabBar";

const BranchCompareView = lazy(() => import("../compare/BranchCompareView"));
const ThreeWayMergeView = lazy(() => import("../merge/ThreeWayMergeView"));

export default function EditorArea() {
  const tabs = useEditorStore((state) => state.tabs);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const recentRepos = useWorkspaceStore((state) => state.recentRepos);
  // The active project is already named in the toolbar, so repeating it here
  // would only add a row that cannot do anything useful.
  const otherRecentRepos = useMemo(
    () => recentRepos.filter((repo) => repo !== activeRepo).slice(0, 5),
    [recentRepos, activeRepo],
  );
  const [keptIds, setKeptIds] = useState<string[]>(() =>
    activeTabId && tabs.some((item) => item.id === activeTabId) ? [activeTabId] : [],
  );

  const openIds = useMemo(() => tabs.map((item) => item.id), [tabs]);
  const { kept, evicted } = useMemo(
    () => reconcileKeptAliveTabs(keptIds, openIds, activeTabId, MAX_KEPT_ALIVE_TABS),
    [keptIds, openIds, activeTabId],
  );

  useEffect(() => {
    for (const id of evicted) {
      flushLiveBuffer(id);
    }
    if (kept.length !== keptIds.length || kept.some((id, index) => id !== keptIds[index])) {
      setKeptIds(kept);
    }
  }, [kept, evicted, keptIds]);

  const keptSet = useMemo(() => new Set(kept), [kept]);
  // Render in `tabs` order so promoting an already-kept tab never reorders DOM nodes.
  const keptTabs = useMemo(() => tabs.filter((item) => keptSet.has(item.id)), [tabs, keptSet]);
  const activeTab = useMemo(() => tabs.find((item) => item.id === activeTabId), [tabs, activeTabId]);
  const hasActiveTab = Boolean(activeTabId && keptSet.has(activeTabId));

  useEffect(() => {
    if (!activeTab || activeTab.type !== "source") {
      useStatusStore.getState().setCursor(null);
      useStatusStore.getState().setLineEnding(null);
    }
  }, [activeTab?.id, activeTab?.type]);

  const choose = async () => {
    const path = await open({ directory: true });
    if (typeof path === "string") await useWorkspaceStore.getState().openRepo(path);
  };

  return <div className="flex h-full min-h-0 flex-col bg-editor">
    <TabBar />
    <div id="workbench-tabpanel" role="tabpanel" className="min-h-0 flex-1 outline-none">
      {keptTabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        return (
          <div key={tab.id} className={isActive ? "h-full" : "hidden h-full"} aria-hidden={!isActive}>
            {tab.type === "source" && <SourceEditor tab={tab} isActive={isActive} />}
            {(tab.type === "working-diff" || tab.type === "commit-diff" || tab.type === "stash-diff" || tab.type === "range-diff") && (
              <DiffViewer tab={tab} isActive={isActive} />
            )}
            {tab.type === "compare" && (
              <Suspense fallback={null}>
                <BranchCompareView tab={tab} />
              </Suspense>
            )}
            {tab.type === "merge" && (
              <Suspense fallback={null}>
                <ThreeWayMergeView tab={tab} isActive={isActive} />
              </Suspense>
            )}
          </div>
        );
      })}
      {!hasActiveTab && <div className="relative h-full overflow-hidden">
        <div className="pointer-events-none absolute inset-x-0 top-0 mx-auto h-px max-w-2xl bg-gradient-to-r from-transparent via-line to-transparent" />
        {/* Scrolls as a unit so the recent list is never clipped when the log
            drawer squeezes the canvas, while staying vertically centred when
            there is room. */}
        <div className="flex min-h-full flex-col justify-center overflow-y-auto">
        <EmptyState
          icon={Code2}
          title={activeRepo ? "Select a file or change to begin" : "Open a repository to get started"}
          description={activeRepo ? "Choose a source file from Project, or select a local change to review its diff." : "Browse source files, review precise diffs, and create commits in a focused desktop workspace."}
          action={<div className="flex flex-col items-center gap-5">
            <Button variant="primary" onClick={() => void choose()}><FolderOpen size={15} strokeWidth={1.7} />{activeRepo ? "Open Another Repository" : "Open Repository"}</Button>
            {activeRepo && otherRecentRepos.length > 0 && <section aria-labelledby="recent-projects-heading" className="w-full max-w-80 text-left">
              <div className="mb-1 flex items-center gap-2 px-1">
                <h2 id="recent-projects-heading" className="text-[11px] font-medium uppercase tracking-wide text-muted">Recent projects</h2>
                <div className="h-px flex-1 bg-line-hairline" aria-hidden="true" />
              </div>
              <ul className="flex max-h-36 flex-col gap-0.5 overflow-y-auto">
                {otherRecentRepos.map((repo) => (
                  <li key={repo}>
                    <button
                      type="button"
                      onClick={() => void useWorkspaceStore.getState().openRepo(repo)}
                      title={repo}
                      className="group flex w-full items-center gap-2 rounded-md px-2 py-1 text-left transition-colors duration-[var(--motion-fast)] hover:bg-hover focus-visible:bg-hover"
                    >
                      <FolderGit2 size={14} strokeWidth={1.7} className="shrink-0 text-secondary group-hover:text-accent-text" />
                      <span className="min-w-0 truncate text-ui text-secondary group-hover:text-primary">{baseName(repo)}</span>
                      <span className="ml-auto min-w-0 max-w-40 shrink-0 truncate font-mono text-[11px] text-muted tabular">{parentHint(repo)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>}
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-muted" aria-label="Keyboard shortcuts">
              <span className="flex items-center gap-1.5"><kbd className="kbd">⌘ K</kbd>Commit</span>
              <span className="flex items-center gap-1.5"><kbd className="kbd">⌥ ⌘ K</kbd>Commit &amp; Push</span>
              <span className="flex items-center gap-1.5"><kbd className="kbd">⇧ ⌘ K</kbd>Push</span>
              <span className="flex items-center gap-1.5"><kbd className="kbd">⌘ S</kbd>Save</span>
            </div>
          </div>}
        />
        </div>
      </div>}
    </div>
  </div>;
}
