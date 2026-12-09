import { Clock, FileDiff, GitCompareArrows, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import FileIcon from "../../components/FileIcon";
import { fieldClassName, IconButton } from "../../components/ui";
import { usePanelDrag } from "../../components/usePanelDrag";
import { isTabDirty, useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { formatShortcut } from "../../utils/platform";
import {
  cycleRecentSelection,
  filterRecentFiles,
  initialRecentSelection,
  recentEntryMeta,
  type RecentFileEntry,
} from "../../utils/recentFiles";
import { normalizePathKey } from "../../utils/repoSessionStore";
import { isRecentFilesShortcut } from "../../utils/shortcuts";

/**
 * IntelliJ-style `Cmd/Ctrl+E` Recent Files switcher. Mounted only while visible
 * so every opening rebuilds the MRU snapshot and re-runs the default selection.
 */
export default function RecentFilesDialog() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const recentFilesVisible = useWorkspaceStore((state) => state.recentFilesVisible);
  if (!recentFilesVisible || !activeRepo) return null;
  return <RecentFilesBody repo={activeRepo} onClose={() => useWorkspaceStore.getState().setRecentFilesVisible(false)} />;
}

function RecentFilesBody({ repo, onClose }: { repo: string; onClose: () => void }) {
  const recentFiles = useEditorStore((state) => state.recentFiles);
  const tabs = useEditorStore((state) => state.tabs);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const dirtyTabs = useEditorStore((state) => state.dirtyTabs);
  const dirtyContent = useEditorStore((state) => state.dirtyContent);
  const openRecentFile = useEditorStore((state) => state.openRecentFile);
  const removeRecentFile = useEditorStore((state) => state.removeRecentFile);

  const ref = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");

  const repoEntries = useMemo(() => {
    const repoKey = normalizePathKey(repo);
    return recentFiles.filter((entry) => normalizePathKey(entry.repoPath) === repoKey);
  }, [recentFiles, repo]);
  const openTabIds = useMemo(() => new Set(tabs.map((tab) => tab.id)), [tabs]);
  const matches = useMemo(() => filterRecentFiles(repoEntries, query), [repoEntries, query]);
  const [active, setActive] = useState(() => initialRecentSelection(matches, activeTabId, ""));

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Keep the highlight inside the filtered list as entries are removed.
  useEffect(() => {
    if (matches.length === 0) {
      if (active !== -1) setActive(-1);
    } else if (active < 0 || active >= matches.length) {
      setActive(Math.max(0, Math.min(active, matches.length - 1)));
    }
  }, [active, matches.length]);

  useEffect(() => {
    if (active < 0) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onQueryChange = (nextQuery: string) => {
    setQuery(nextQuery);
    setActive(initialRecentSelection(filterRecentFiles(repoEntries, nextQuery), activeTabId, nextQuery));
  };

  const choose = (entry: RecentFileEntry) => {
    onClose();
    openRecentFile(entry);
  };

  const removeAt = (entry: RecentFileEntry, index: number) => {
    removeRecentFile(entry.id);
    const remaining = matches.length - 1;
    setActive(remaining <= 0 ? -1 : Math.min(index, remaining - 1));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // While the dialog is open `Cmd/Ctrl+E` cycles the highlight instead of
    // reopening it, which is the IntelliJ behaviour.
    if (isRecentFilesShortcut(event)) {
      event.preventDefault();
      if (matches.length) setActive((index) => cycleRecentSelection(index, matches.length, 1));
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (matches.length) setActive((index) => cycleRecentSelection(index, matches.length, 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length) setActive((index) => cycleRecentSelection(index, matches.length, -1));
    } else if (event.key === "Enter" && active >= 0 && matches[active]) {
      event.preventDefault();
      choose(matches[active]);
    } else if ((event.key === "Backspace" || event.key === "Delete") && !query && active >= 0 && matches[active]) {
      // Only prune history when the filter is empty, so Backspace still edits
      // the query while typing.
      event.preventDefault();
      removeAt(matches[active], active);
    }
  };

  return (
    <dialog
      ref={(node) => { ref.current = node; panelDrag.panelRef.current = node; }}
      style={panelDrag.offsetStyle}
      aria-label="Recent Files"
      onKeyDown={onKeyDown}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-x-0 top-0 mx-auto mt-16 w-[36rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
    >
      <div>
        <div {...panelDrag.dragProps} data-panel-handle="" className={`flex items-center gap-2 border-b border-line bg-chrome p-2.5 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
          <Clock size={15} className="shrink-0 text-accent-text" />
          <input
            autoFocus
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Recent files — type to filter…"
            aria-label="Filter recent files"
            className={`min-h-8 flex-1 px-2.5 py-1 ${fieldClassName}`}
          />
          <kbd className="kbd shrink-0 font-mono text-[10px]">{formatShortcut("Mod+E")}</kbd>
          <IconButton label="Close Recent Files" size="sm" onClick={onClose}><X size={14} /></IconButton>
        </div>
        <div ref={listRef} role="listbox" aria-label="Recent files" className="max-h-96 overflow-auto p-1.5">
          {matches.map((entry, index) => {
            const selected = index === active;
            const isOpen = openTabIds.has(entry.id);
            const isDirty = isTabDirty({ dirtyTabs, dirtyContent }, entry.id);
            const { badge, location } = recentEntryMeta(entry);
            const DiffIcon = entry.type === "compare" ? GitCompareArrows : FileDiff;
            const diffIconClass = entry.type === "compare" ? "shrink-0 text-accent-text" : "shrink-0 text-vcs-modified";
            return (
              <div
                key={entry.id}
                role="option"
                aria-selected={selected}
                data-index={index}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(entry)}
                className={`group flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-left text-ui leading-snug transition-colors duration-100 ${selected ? "bg-selected text-primary" : "text-secondary hover:bg-hover"}`}
              >
                {entry.type === "source"
                  ? <FileIcon name={entry.title} />
                  : <DiffIcon size={14} strokeWidth={1.7} className={diffIconClass} />}
                <span className={`truncate font-medium ${isOpen ? "text-primary" : "text-secondary"}`}>{entry.title}</span>
                {isDirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-label="Unsaved changes" />}
                {badge && (
                  <span className="shrink-0 rounded bg-active px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    {badge}
                  </span>
                )}
                {location && <span className="ml-auto truncate font-mono text-[11px] text-muted">{location}</span>}
                <button
                  type="button"
                  aria-label={`Remove ${entry.title} from recent files`}
                  onClick={(event) => { event.stopPropagation(); removeAt(entry, index); }}
                  className={`${location ? "" : "ml-auto "}flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted opacity-0 transition-opacity hover:bg-active hover:text-primary group-hover:opacity-100 focus-visible:opacity-100`}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {!matches.length && (
            <div className="p-6 text-center text-ui text-muted">
              {query.trim() ? `No recent files match “${query}”` : "No recently opened files yet"}
            </div>
          )}
        </div>
        {matches.length > 0 && (
          <div className="flex items-center justify-between border-t border-line bg-chrome px-3 py-1.5 text-[11px] text-muted">
            <span>{formatShortcut("Mod+E")} / ↑↓ Navigate · ↵ Open</span>
            <span>⌫ Remove</span>
          </div>
        )}
      </div>
    </dialog>
  );
}
