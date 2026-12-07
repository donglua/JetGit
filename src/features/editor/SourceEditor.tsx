import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { AlertTriangle, History, LoaderCircle, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { IconButton, Button } from "../../components/ui";
import { asAppError, type TextFileContent } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useStatusStore } from "../../stores/statusStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildBlameMeta } from "../../utils/blameFormat";
import { openPathHistory } from "../../utils/openHistory";
import { blameGutter } from "./blameGutter";
import { createEditorTheme, useResolvedTheme } from "./darculaTheme";
import { loadLanguageExtension } from "./languages";

export default function SourceEditor({ tab }: { tab: WorkbenchTab }) {
  const repo = tab.repoPath;
  const dirty = useEditorStore((state) => state.dirtyContent[tab.id] !== undefined);
  const externalConflict = useEditorStore((state) => state.externalConflictMtime[tab.id] !== undefined);
  const isGitRepo = useGitStore((state) => state.status?.isGitRepo ?? false);
  const isUntracked = useGitStore((state) => state.status?.untracked.some((item) => item.path === tab.path) ?? false);
  const { setDirtyContent, setExternalConflict, saveActiveTab } = useEditorStore();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const blameCompartment = useRef(new Compartment());
  const themeCompartment = useRef(new Compartment());
  const resolvedTheme = useResolvedTheme();
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;
  const [file, setFile] = useState<TextFileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blameOn, setBlameOn] = useState(false);
  const [blameLoading, setBlameLoading] = useState(false);
  const [viewVersion, setViewVersion] = useState(0);
  const loadRequest = useRef(0);
  const blameRequest = useRef(0);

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
            blameCompartment.current.of([]),
            lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), history(), bracketMatching(),
            highlightSelectionMatches(), themeCompartment.current.of(createEditorTheme(resolvedThemeRef.current === "dark")), language, EditorView.lineWrapping,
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
      setViewVersion((version) => version + 1);
    });
    return () => {
      disposed = true;
      view.current?.destroy();
      view.current = null;
      useStatusStore.getState().setCursor(null);
      useStatusStore.getState().setLineEnding(null);
    };
  }, [file, tab.id, tab.path, saveActiveTab, setDirtyContent]);

  useEffect(() => {
    view.current?.dispatch({
      effects: themeCompartment.current.reconfigure(createEditorTheme(resolvedTheme === "dark")),
    });
  }, [resolvedTheme, viewVersion]);

  // Toggle the blame gutter through a Compartment so the editor is never rebuilt
  // and the cursor/undo history survive.
  useEffect(() => {
    const current = view.current;
    if (!blameOn || !current || !file) {
      current?.dispatch({ effects: blameCompartment.current.reconfigure([]) });
      return;
    }
    const request = ++blameRequest.current;
    setBlameLoading(true);
    const jumpToCommit = (hash: string) => {
      if (!useWorkspaceStore.getState().logVisible) useWorkspaceStore.getState().toggleLog();
      void useGitStore.getState().selectCommit(repo, hash);
    };
    void api.getFileBlame(repo, tab.path).then((lines) => {
      if (request !== blameRequest.current) return;
      const meta = buildBlameMeta(lines);
      view.current?.dispatch({ effects: blameCompartment.current.reconfigure(blameGutter(meta, jumpToCommit)) });
    }).catch((reason) => {
      if (request !== blameRequest.current) return;
      useGitStore.setState({ errorToast: asAppError(reason) });
      setBlameOn(false);
    }).finally(() => {
      if (request === blameRequest.current) setBlameLoading(false);
    });
  }, [blameOn, viewVersion, repo, tab.path, tab.mtimeMs, file]);

  useEffect(() => {
    const current = view.current;
    if (!current || !tab.revealLine) return;
    const lineNo = Math.max(1, Math.min(current.state.doc.lines, tab.revealLine.line));
    const lineInfo = current.state.doc.line(lineNo);
    current.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    current.focus();
  }, [viewVersion, tab.revealLine]);

  if (error) return <div role="alert" className="flex h-full items-center justify-center gap-2 bg-editor p-8 text-center text-danger"><AlertTriangle size={18} />{error}</div>;
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-editor">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-chrome px-3 text-xs text-secondary">
        <span className="min-w-0 truncate" title={tab.path}>{tab.path}</span>
        {dirty && blameOn && <span className="shrink-0 text-muted">(annotations reflect saved file)</span>}
        {isGitRepo && <div className="ml-auto flex shrink-0 items-center gap-1">
          <IconButton label="Annotate (Blame)" title={isUntracked ? "Annotate is unavailable for untracked files" : "Annotate (Blame)"} size="sm" selected={blameOn} disabled={blameLoading || isUntracked} onClick={() => setBlameOn((value) => !value)}>
            {blameLoading ? <LoaderCircle size={13} className="animate-spin" /> : <Users size={13} />}
          </IconButton>
          <IconButton label="Show File History" size="sm" onClick={() => openPathHistory(repo, tab.path)}><History size={13} /></IconButton>
        </div>}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden select-text">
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
    </div>
  );
}
