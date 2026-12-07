import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from "@codemirror/merge";
import { searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { ArrowDown, ArrowUp, Columns2, FileCode, RotateCcw, Rows3 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { IconButton } from "../../components/ui";
import { asAppError, type FileDiff } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { confirmAction } from "../../stores/dialogStore";
import { useGitStore } from "../../stores/gitStore";
import { reconcileSelectionAfterEdit } from "../../utils/diffSelection";
import { createEditorTheme, useResolvedTheme } from "../editor/darculaTheme";
import { loadLanguageExtension } from "../editor/languages";
import BinaryDiffCard from "./BinaryDiffCard";
import { commitCheckboxGutter } from "./commitCheckboxGutter";

export default function DiffViewer({ tab }: { tab: WorkbenchTab }) {
  const repo = tab.repoPath;
  const { setDirtyContent, saveActiveTab, openSource } = useEditorStore();
  const dirty = useEditorStore((state) => state.dirtyContent[tab.id] !== undefined);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [mode, setMode] = useState<"side" | "unified">("side");
  const [error, setError] = useState<string | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const merge = useRef<MergeView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const resolvedTheme = useResolvedTheme();
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;
  const historical = tab.type === "commit-diff" || tab.type === "stash-diff" || tab.type === "range-diff";
  const loadRequest = useRef(0);

  const load = useCallback(async () => {
    const request = ++loadRequest.current;
    try {
      const next = tab.type === "stash-diff"
        ? await api.getStashDiff(repo, tab.stashRef!, tab.path, tab.oldPath ?? null)
        : tab.type === "range-diff"
          ? await api.getRangeDiff(repo, tab.baseRef!, tab.targetRef!, tab.path, tab.oldPath ?? null)
          : tab.type === "commit-diff"
            ? await api.getCommitDiff(repo, tab.commitHash!, tab.path, tab.oldPath)
            : await api.getWorkingDiff(repo, tab.path, tab.oldPath);
      if (request !== loadRequest.current) return;
      setError(null);
      setDiff((previous) => {
        const sameFile = previous?.path === next.path && previous.oldPath === next.oldPath;
        if (previous && sameFile && !historical) {
          const selection = useGitStore.getState().selectionMap[tab.path];
          if (selection) useGitStore.getState().setSelection(tab.path, reconcileSelectionAfterEdit(previous, next, selection));
        }
        if (previous && sameFile && previous.kind === next.kind && previous.baseContent === next.baseContent
          && previous.modifiedContent === next.modifiedContent && previous.isReadOnly === next.isReadOnly) {
          return previous;
        }
        return next;
      });
    } catch (reason) {
      if (request === loadRequest.current) setError(asAppError(reason).message);
    }
  }, [repo, tab.id, tab.type, tab.path, tab.oldPath, tab.commitHash, tab.stashRef, tab.baseRef, tab.targetRef, tab.mtimeMs, historical]);

  useEffect(() => { void load(); return () => { loadRequest.current += 1; editor.current?.destroy(); merge.current?.destroy(); }; }, [load]);
  const wasDirty = useRef(false);
  useEffect(() => {
    if (wasDirty.current && !dirty) void load();
    wasDirty.current = dirty;
  }, [dirty, load]);

  useEffect(() => {
    if (!diff || diff.kind !== "text" || !host.current) return;
    let disposed = false;
    void loadLanguageExtension(tab.path).then((language) => {
      if (disposed || !host.current) return;
      const readOnly = historical || diff.isReadOnly;
      const initialDoc = (!readOnly ? useEditorStore.getState().dirtyContent[tab.id] : undefined) ?? diff.modifiedContent ?? "";
      const save = () => { void saveActiveTab(); return true; };
      const update = EditorView.updateListener.of((event) => {
        if (event.docChanged && !readOnly) setDirtyContent(tab.id, event.state.doc.toString());
      });
      const common = [
        lineNumbers(), highlightActiveLine(), history(), bracketMatching(),
        themeCompartment.current.of(createEditorTheme(resolvedThemeRef.current === "dark")), language,
        EditorView.lineWrapping, EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: save },
          { key: "F7", preventDefault: true, run: () => { if (editor.current) goToNextChunk(editor.current); return true; } },
          { key: "Shift-F7", preventDefault: true, run: () => { if (editor.current) goToPreviousChunk(editor.current); return true; } },
          ...defaultKeymap, ...historyKeymap, ...searchKeymap,
        ]),
      ];
      const selectionGutter = !readOnly ? commitCheckboxGutter({
        diff,
        getSelection: () => useGitStore.getState().selectionMap[tab.path] ?? { kind: "full" },
        onToggleLine: (index) => { useGitStore.getState().toggleLine(tab.path, diff, index); editor.current?.dispatch({}); },
        onToggleHunk: (id) => { useGitStore.getState().toggleHunk(tab.path, diff, id); editor.current?.dispatch({}); },
        onRollbackHunk: (id) => { if (repo) void api.rollbackHunk(repo, tab.path, id).then(() => { setDirtyContent(tab.id); void load(); void useGitStore.getState().refreshStatus(repo); }).catch((reason) => setError(asAppError(reason).message)); },
      }) : [];
      merge.current?.destroy(); editor.current?.destroy(); host.current.replaceChildren();
      if (mode === "side") {
        merge.current = new MergeView({
          parent: host.current,
          a: { doc: diff.baseContent ?? "", extensions: [common, EditorState.readOnly.of(true), EditorView.editable.of(false)] },
          b: {
            doc: initialDoc,
            extensions: [common, update, selectionGutter],
          },
          highlightChanges: true, gutter: true, collapseUnchanged: { margin: 3, minSize: 8 },
        });
        merge.current.dom.style.height = "100%";
        editor.current = merge.current.b;
      } else {
        editor.current = new EditorView({
          parent: host.current,
          state: EditorState.create({
            doc: initialDoc,
            extensions: [common, update, selectionGutter, unifiedMergeView({ original: diff.baseContent ?? "", highlightChanges: true, mergeControls: false, collapseUnchanged: { margin: 3, minSize: 8 } })],
          }),
        });
      }
    });
    return () => { disposed = true; editor.current?.destroy(); merge.current?.destroy(); editor.current = null; merge.current = null; };
  }, [diff, mode, tab.id, tab.path, historical, repo, load, saveActiveTab, setDirtyContent]);

  useEffect(() => {
    const effect = themeCompartment.current.reconfigure(createEditorTheme(resolvedTheme === "dark"));
    if (merge.current) {
      merge.current.a.dispatch({ effects: effect });
      merge.current.b.dispatch({ effects: effect });
    } else {
      editor.current?.dispatch({ effects: effect });
    }
  }, [resolvedTheme]);

  const rollbackFile = async () => {
    if (!(await confirmAction({ title: "Rollback file?", message: `All local changes in ${tab.path} will be lost.`, confirmLabel: "Rollback", danger: true }))) return;
    try {
      await api.rollbackFile(repo, tab.path, false);
      setDirtyContent(tab.id);
      await load();
      await useGitStore.getState().refreshStatus(repo);
    } catch (reason) { setError(asAppError(reason).message); }
  };
  return <div className="flex h-full min-h-0 flex-col bg-editor">
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line bg-chrome px-2.5 text-ui">
      <span className="mr-2 min-w-0 truncate text-secondary" title={tab.path}>{tab.path}{dirty ? <span className="ml-2 text-warning" aria-label="Unsaved changes">●</span> : null}</span>
      <div className="flex items-center gap-0.5 rounded-md border border-line bg-editor p-0.5" aria-label="Diff layout">
        <IconButton label="Side-by-Side" size="sm" selected={mode === "side"} onClick={() => setMode("side")} className="h-6 w-7"><Columns2 size={14} /></IconButton>
        <IconButton label="Unified" size="sm" selected={mode === "unified"} onClick={() => setMode("unified")} className="h-6 w-7"><Rows3 size={14} /></IconButton>
      </div>
      <span className="mx-1.5 h-4 w-px bg-line" aria-hidden="true" />
      <IconButton label="Previous Change (Shift+F7)" size="sm" onClick={() => editor.current && goToPreviousChunk(editor.current)}><ArrowUp size={14} /></IconButton>
      <IconButton label="Next Change (F7)" size="sm" onClick={() => editor.current && goToNextChunk(editor.current)}><ArrowDown size={14} /></IconButton>
      <div className="ml-auto flex items-center gap-1">
        {!historical && <IconButton label="Open Source" size="sm" onClick={() => openSource(tab.path)}><FileCode size={14} /></IconButton>}
        {!historical && <IconButton label="Rollback File" size="sm" onClick={() => void rollbackFile()} className="text-warning hover:text-warning"><RotateCcw size={14} /></IconButton>}
      </div>
    </div>
    {error && <div role="alert" className="shrink-0 border-b border-danger/30 bg-danger/10 px-4 py-3 text-ui text-danger">{error}</div>}
    {!error && diff?.kind !== "text" && diff && <div className="min-h-0 flex-1"><BinaryDiffCard diff={diff} /></div>}
    {!error && diff?.kind === "text" && <div ref={host} className="min-h-0 flex-1 overflow-hidden select-text" />}
    {!error && !diff && <div className="flex-1 space-y-3 p-5" aria-busy="true" aria-label="Loading diff">
      <div className="h-4 w-2/5 animate-pulse rounded bg-hover" />
      <div className="h-4 w-4/5 animate-pulse rounded bg-hover opacity-70" />
      <div className="h-4 w-3/5 animate-pulse rounded bg-hover opacity-50" />
      <div className="mt-6 h-4 w-3/4 animate-pulse rounded bg-hover opacity-60" />
      <div className="h-4 w-1/2 animate-pulse rounded bg-hover opacity-40" />
    </div>}
  </div>;
}
