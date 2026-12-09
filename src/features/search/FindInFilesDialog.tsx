import { CaseSensitive, LoaderCircle, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../../api/tauri";
import FileIcon from "../../components/FileIcon";
import VirtualList, { type VirtualScrollRequest } from "../../components/VirtualList";
import { fieldClassName, IconButton } from "../../components/ui";
import { usePanelDrag } from "../../components/usePanelDrag";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { SearchFilesResponse, SearchMatchItem } from "../../types/ipc";
import { baseName } from "../../utils/paths";

const SEARCH_ROW_HEIGHT = 48;

function getMatchKey(item: SearchMatchItem, index: number): string {
  return `${item.path}:${item.lineNumber}:${item.column}:${index}`;
}

export default function FindInFilesDialog() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const findInFilesVisible = useWorkspaceStore((state) => state.findInFilesVisible);
  if (!findInFilesVisible || !activeRepo) return null;
  return <FindInFilesBody repo={activeRepo} onClose={() => useWorkspaceStore.getState().setFindInFilesVisible(false)} />;
}

function HighlightLine({ text, column, length }: { text: string; column: number; length: number }) {
  const start = Math.max(0, column - 1);
  const end = Math.min(text.length, start + Math.max(1, length));
  const before = text.slice(0, start);
  const hit = text.slice(start, end);
  const after = text.slice(end);
  return (
    <span className="w-full truncate font-mono text-xs text-secondary">
      {before}
      <mark className="rounded bg-accent/30 px-0.5 text-primary">{hit}</mark>
      {after}
    </span>
  );
}

function FindInFilesBody({ repo, onClose }: { repo: string; onClose: () => void }) {
  const openSourceAtLine = useEditorStore((state) => state.openSourceAtLine);
  const ref = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();
  const searchId = useRef(0);
  const scrollTokenRef = useRef(0);
  const [query, setQuery] = useState("");
  const [filePattern, setFilePattern] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<SearchFilesResponse | null>(null);
  const [active, setActive] = useState(0);
  const [scrollRequest, setScrollRequest] = useState<VirtualScrollRequest | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      searchId.current += 1;
      setResponse(null);
      setLoading(false);
      return;
    }
    const currentId = ++searchId.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api.searchInFiles(repo, query, caseSensitive, filePattern.trim() || null, 500)
        .then((res) => {
          if (currentId !== searchId.current) return;
          setResponse(res);
          setActive(0);
          scrollTokenRef.current += 1;
          setScrollRequest({ index: 0, token: scrollTokenRef.current });
        })
        .catch(() => {
          if (currentId === searchId.current) setResponse(null);
        })
        .finally(() => {
          if (currentId === searchId.current) setLoading(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [repo, query, caseSensitive, filePattern]);

  const matches = response?.matches ?? [];

  const jump = useCallback((item: SearchMatchItem) => {
    onClose();
    openSourceAtLine(item.path, item.lineNumber, false);
  }, [onClose, openSourceAtLine]);

  const renderRow = useCallback((item: SearchMatchItem, index: number) => (
    <button
      type="button"
      role="option"
      aria-selected={index === active}
      data-index={index}
      onClick={() => jump(item)}
      style={{ height: SEARCH_ROW_HEIGHT }}
      className={`flex w-full flex-col justify-center gap-0.5 rounded-md px-2.5 text-left transition-colors duration-100 ${index === active ? "bg-selected" : "hover:bg-hover"}`}
    >
      <div className="flex w-full items-center gap-2">
        <FileIcon name={baseName(item.path)} size={13} />
        <span className="truncate font-mono text-xs text-primary">{item.path}</span>
        <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">Ln {item.lineNumber}</span>
      </div>
      <HighlightLine
        text={item.lineText.trimStart()}
        column={Math.max(1, item.column - (item.lineText.length - item.lineText.trimStart().length))}
        length={item.matchLength}
      />
    </button>
  ), [active, jump]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!matches.length) return;
      const next = Math.min(matches.length - 1, active + 1);
      setActive(next);
      scrollTokenRef.current += 1;
      setScrollRequest({ index: next, token: scrollTokenRef.current });
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!matches.length) return;
      const next = Math.max(0, active - 1);
      setActive(next);
      scrollTokenRef.current += 1;
      setScrollRequest({ index: next, token: scrollTokenRef.current });
    } else if (event.key === "Enter" && matches[active]) {
      event.preventDefault();
      jump(matches[active]);
    }
  };

  return (
    <dialog
      ref={(node) => { ref.current = node; panelDrag.panelRef.current = node; }}
      style={panelDrag.offsetStyle}
      aria-label="Find in Files"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-x-0 top-0 mx-auto mt-14 w-[46rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
    >
      <div onKeyDown={onKeyDown} className="flex flex-col">
        <div {...panelDrag.dragProps} data-panel-handle="" className={`flex flex-wrap items-center gap-2 border-b border-line bg-chrome p-2.5 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
          <div className="flex min-w-60 flex-1 items-center gap-2">
            <Search size={15} className="shrink-0 text-accent-text" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Find in files…"
              aria-label="Search text in files"
              className={`min-h-8 flex-1 px-2.5 py-1 ${fieldClassName}`}
            />
          </div>
          <IconButton
            label="Match Case"
            size="sm"
            selected={caseSensitive}
            onClick={() => setCaseSensitive((v) => !v)}
            className="h-8 w-8 border-line bg-input"
          >
            <CaseSensitive size={15} />
          </IconButton>
          <input
            value={filePattern}
            onChange={(event) => setFilePattern(event.target.value)}
            placeholder="File mask, e.g. *.ts, !*.test.ts"
            aria-label="File mask filter"
            className={`min-h-8 w-52 px-2.5 py-1 font-mono text-xs ${fieldClassName}`}
          />
          <IconButton label="Close Find in Files" size="sm" onClick={onClose}><X size={14} /></IconButton>
        </div>

        <div className="flex h-7 items-center gap-2 border-b border-line bg-panel px-3 text-[11px] text-muted">
          {loading ? (
            <span className="flex items-center gap-1.5"><LoaderCircle size={11} className="animate-spin" />Searching…</span>
          ) : response ? (
            <span>
              {response.matches.length} match{response.matches.length === 1 ? "" : "es"} across {response.filesSearched} file{response.filesSearched === 1 ? "" : "s"}
              {response.truncated ? ` (showing first ${response.matches.length})` : ""}
            </span>
          ) : (
            <span>Type to search repository text files</span>
          )}
        </div>

        <VirtualList
          items={matches}
          rowHeight={SEARCH_ROW_HEIGHT}
          renderRow={renderRow}
          getKey={getMatchKey}
          scrollToIndex={scrollRequest}
          role="listbox"
          ariaLabel="Search results"
          className="max-h-[56vh] p-1.5"
          emptyState={
            !loading && response ? (
              <div className="p-8 text-center text-ui text-muted">No matches found for “{query}”</div>
            ) : undefined
          }
        />
      </div>
    </dialog>
  );
}
