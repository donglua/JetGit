import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from "@codemirror/merge";
import { searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { ArrowDown, ArrowUp, Columns2, FileCode, RotateCcw, Rows3 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { asAppError, type FileDiff } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { reconcileSelectionAfterEdit } from "../../utils/diffSelection";
import { darculaTheme } from "../editor/darculaTheme";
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
  const historical = tab.type === "commit-diff";
  const loadRequest = useRef(0);

  const load = useCallback(async () => {
    const request = ++loadRequest.current;
    try {
      const next = historical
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
  }, [repo, tab.id, tab.path, tab.oldPath, tab.commitHash, tab.mtimeMs, historical]);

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
        lineNumbers(), highlightActiveLine(), history(), bracketMatching(), darculaTheme, language,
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

  const rollbackFile = async () => {
    if (!window.confirm(`Rollback all changes in ${tab.path}?`)) return;
    try {
      await api.rollbackFile(repo, tab.path, false);
      setDirtyContent(tab.id);
      await load();
      await useGitStore.getState().refreshStatus(repo);
    } catch (reason) { setError(asAppError(reason).message); }
  };
  return <div className="flex h-full min-h-0 flex-col bg-[#1E1F22]">
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[#393B40] bg-[#2B2D30] px-2 text-[13px]">
      <span className="mr-2 truncate text-[#868A91]" title={tab.path}>{tab.path}{dirty ? " ●" : ""}</span>
      <button title="Side-by-Side" onClick={() => setMode("side")} className={`rounded p-1.5 ${mode === "side" ? "bg-[#2E436E] text-white" : "hover:bg-[#35373B]"}`}><Columns2 size={14} /></button>
      <button title="Unified" onClick={() => setMode("unified")} className={`rounded p-1.5 ${mode === "unified" ? "bg-[#2E436E] text-white" : "hover:bg-[#35373B]"}`}><Rows3 size={14} /></button>
      <span className="mx-1 h-4 w-px bg-[#43454A]" />
      <button title="Previous Change (Shift+F7)" onClick={() => editor.current && goToPreviousChunk(editor.current)} className="rounded p-1.5 hover:bg-[#35373B]"><ArrowUp size={14} /></button>
      <button title="Next Change (F7)" onClick={() => editor.current && goToNextChunk(editor.current)} className="rounded p-1.5 hover:bg-[#35373B]"><ArrowDown size={14} /></button>
      <div className="ml-auto flex items-center gap-1">
        {!historical && <button title="Open Source" onClick={() => openSource(tab.path)} className="rounded p-1.5 hover:bg-[#35373B]"><FileCode size={14} /></button>}
        {!historical && <button title="Rollback File" onClick={() => void rollbackFile()} className="rounded p-1.5 text-[#C77D55] hover:bg-[#35373B]"><RotateCcw size={14} /></button>}
      </div>
    </div>
    {error && <div className="p-4 text-[#F75464]">{error}</div>}
    {!error && diff?.kind !== "text" && diff && <div className="min-h-0 flex-1"><BinaryDiffCard diff={diff} /></div>}
    {!error && diff?.kind === "text" && <div ref={host} className="min-h-0 flex-1 overflow-hidden select-text" />}
    {!error && !diff && <div className="flex flex-1 items-center justify-center text-[#868A91]">Loading diff…</div>}
  </div>;
}
