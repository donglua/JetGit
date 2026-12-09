import { FileSearch, LoaderCircle, X } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../../api/tauri";
import FileIcon from "../../components/FileIcon";
import { fieldClassName, IconButton } from "../../components/ui";
import { usePanelDrag } from "../../components/usePanelDrag";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { fuzzyFilterPrepared, prepareFuzzyFiles } from "../../utils/fuzzyMatch";
import { baseName, parentHint } from "../../utils/paths";

export default function QuickOpenDialog() {
  const activeRepo = useWorkspaceStore((state) => state.activeRepo);
  const quickOpenVisible = useWorkspaceStore((state) => state.quickOpenVisible);
  if (!quickOpenVisible || !activeRepo) return null;
  return <QuickOpenBody repo={activeRepo} onClose={() => useWorkspaceStore.getState().setQuickOpenVisible(false)} />;
}

function QuickOpenBody({ repo, onClose }: { repo: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  // The panel moves on its own; the window behind it stays put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();
  const listRef = useRef<HTMLDivElement>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api.listRepoFiles(repo).then((list) => {
      if (!cancelled) { setFiles(list); setLoading(false); }
    }).catch(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [repo]);

  const deferredQuery = useDeferredValue(query);
  const prepared = useMemo(() => prepareFuzzyFiles(files), [files]);
  const matches = useMemo(() => fuzzyFilterPrepared(prepared, deferredQuery, 60), [prepared, deferredQuery]);
  const activeIndex = matches.length ? Math.min(active, matches.length - 1) : 0;
  useEffect(() => { setActive(0); }, [matches]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const choose = (path: string) => {
    onClose();
    useEditorStore.getState().openSource(path, false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (matches.length) setActive((i) => Math.min(matches.length - 1, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length) setActive((i) => Math.max(0, i - 1));
    } else if (event.key === "Enter" && matches[activeIndex]) {
      event.preventDefault();
      choose(matches[activeIndex]);
    }
  };

  return (
    <dialog
      ref={(node) => { ref.current = node; panelDrag.panelRef.current = node; }}
      style={panelDrag.offsetStyle}
      aria-label="Quick Open File"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-x-0 top-0 mx-auto mt-16 w-[36rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
    >
      <div onKeyDown={onKeyDown}>
        <div {...panelDrag.dragProps} data-panel-handle="" className={`flex items-center gap-2 border-b border-line bg-chrome p-2.5 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
          <FileSearch size={15} className="shrink-0 text-accent-text" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Go to file by name or path…"
            aria-label="File path filter"
            className={`min-h-8 flex-1 px-2.5 py-1 ${fieldClassName}`}
          />
          {loading && <LoaderCircle size={14} className="shrink-0 animate-spin text-muted" />}
          <IconButton label="Close Quick Open" size="sm" onClick={onClose}><X size={14} /></IconButton>
        </div>
        <div ref={listRef} role="listbox" aria-label="Matching files" className="max-h-96 overflow-auto p-1.5">
          {matches.map((path, index) => (
            <button
              key={path}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              data-index={index}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(path)}
              className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-left text-ui leading-snug transition-colors duration-100 ${index === activeIndex ? "bg-selected text-primary" : "text-secondary hover:bg-hover"}`}
            >
              <FileIcon name={baseName(path)} />
              <span className="truncate font-medium text-primary">{baseName(path)}</span>
              {path.includes("/") && <span className="ml-auto truncate font-mono text-[11px] text-muted">{parentHint(path)}</span>}
            </button>
          ))}
          {!loading && !matches.length && (
            <div className="p-6 text-center text-ui text-muted">
              {deferredQuery.trim() ? `No files match “${deferredQuery}”` : "No files in repository"}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
