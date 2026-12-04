import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { AlertTriangle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { Button } from "../../components/ui";
import { asAppError, type TextFileContent } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { useStatusStore } from "../../stores/statusStore";
import { darculaTheme } from "./darculaTheme";
import { loadLanguageExtension } from "./languages";

export default function SourceEditor({ tab }: { tab: WorkbenchTab }) {
  const repo = tab.repoPath;
  const dirty = useEditorStore((state) => state.dirtyContent[tab.id] !== undefined);
  const externalConflict = useEditorStore((state) => state.externalConflictMtime[tab.id] !== undefined);
  const { setDirtyContent, setExternalConflict, saveActiveTab } = useEditorStore();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [file, setFile] = useState<TextFileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRequest = useRef(0);

  const load = useCallback(async (discardDirty = false) => {
    const request = ++loadRequest.current;
    try {
      const content = await api.readTextFile(repo, tab.path);
      if (request !== loadRequest.current) return;
      const currentDirty = useEditorStore.getState().dirtyContent[tab.id];
      if (!discardDirty && currentDirty !== undefined) {
        setFile((existing) => existing ?? { ...content, content: currentDirty });
        setError(null);
        return;
      }
      if (!discardDirty && view.current && view.current.state.doc.toString() === content.content) {
        setError(null);
        return;
      }
      setFile(content); setError(null); setExternalConflict(tab.id); setDirtyContent(tab.id);
    } catch (reason) {
      if (request === loadRequest.current) setError(asAppError(reason).message);
    }
  }, [repo, tab.path, tab.id, setDirtyContent, setExternalConflict]);

  useEffect(() => { void load(); return () => { loadRequest.current += 1; }; }, [load, tab.mtimeMs]);
  useEffect(() => () => { view.current?.destroy(); view.current = null; }, []);

  useEffect(() => {
    if (!file || !host.current) return;
    let disposed = false;
    void loadLanguageExtension(tab.path).then((language) => {
      if (disposed || !host.current) return;
      const initialDoc = useEditorStore.getState().dirtyContent[tab.id] ?? file.content;
      view.current?.destroy();
      view.current = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: initialDoc,
          extensions: [
            lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), history(), bracketMatching(),
            highlightSelectionMatches(), darculaTheme, language, EditorView.lineWrapping,
            keymap.of([
              { key: "Mod-s", preventDefault: true, run: () => { void saveActiveTab(); return true; } },
              indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap,
            ]),
            EditorView.updateListener.of((update) => {
              if (update.docChanged) setDirtyContent(tab.id, update.state.doc.toString());
              if (update.selectionSet || update.docChanged || update.focusChanged) {
                const main = update.state.selection.main;
                const line = update.state.doc.lineAt(main.head);
                useStatusStore.getState().setCursor({ line: line.number, column: main.head - line.from + 1, selected: Math.abs(main.to - main.from) });
              }
            }),
          ],
        }),
      });
      useStatusStore.getState().setLineEnding(file.lineEnding);
      useStatusStore.getState().setCursor({ line: 1, column: 1, selected: 0 });
    });
    return () => {
      disposed = true;
      view.current?.destroy();
      view.current = null;
      useStatusStore.getState().setCursor(null);
      useStatusStore.getState().setLineEnding(null);
    };
  }, [file, tab.id, tab.path, saveActiveTab, setDirtyContent]);

  if (error) return <div role="alert" className="flex h-full items-center justify-center gap-2 bg-editor p-8 text-center text-danger"><AlertTriangle size={18} />{error}</div>;
  return (
    <div className="relative h-full min-h-0 bg-editor">
      {externalConflict && dirty && (
        <div className="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center justify-center gap-3 border-b border-warning/30 bg-warning/10 px-3 py-2 text-ui text-warning">
          <span className="font-medium">File changed on disk</span>
          <Button size="sm" variant="secondary" onClick={() => void load(true)}>Reload from Disk</Button>
          <Button size="sm" variant="ghost" onClick={() => setExternalConflict(tab.id)}>Keep My Changes</Button>
        </div>
      )}
      <div ref={host} className="h-full overflow-hidden select-text" />
      {!file && !error && <div className="absolute inset-0 space-y-3 bg-editor p-5" aria-busy="true" aria-label="Loading file">
        <div className="h-4 w-1/3 animate-pulse rounded bg-hover" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-hover opacity-70" />
        <div className="h-4 w-1/2 animate-pulse rounded bg-hover opacity-50" />
        <div className="mt-6 h-4 w-4/5 animate-pulse rounded bg-hover opacity-60" />
        <div className="h-4 w-2/5 animate-pulse rounded bg-hover opacity-40" />
      </div>}
    </div>
  );
}
