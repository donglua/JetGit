import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { AlertTriangle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { asAppError, type TextFileContent } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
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
            }),
          ],
        }),
      });
    });
    return () => { disposed = true; view.current?.destroy(); view.current = null; };
  }, [file, tab.id, tab.path, saveActiveTab, setDirtyContent]);

  if (error) return <div className="flex h-full items-center justify-center p-8 text-center text-[#C77D55]"><AlertTriangle className="mr-2" size={18} />{error}</div>;
  return (
    <div className="relative h-full min-h-0 bg-[#1E1F22]">
      {externalConflict && dirty && (
        <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-3 border-b border-[#765F38] bg-[#403826] px-3 py-2 text-[13px] text-[#E3C48D]">
          File changed on disk
          <button className="rounded bg-[#5A513C] px-2 py-1" onClick={() => void load(true)}>Reload from Disk</button>
          <button className="rounded px-2 py-1 hover:bg-[#5A513C]" onClick={() => setExternalConflict(tab.id)}>Keep My Changes</button>
        </div>
      )}
      <div ref={host} className="h-full overflow-hidden select-text" />
      {!file && !error && <div className="absolute inset-0 flex items-center justify-center text-[#868A91]">Loading…</div>}
    </div>
  );
}
