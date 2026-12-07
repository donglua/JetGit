import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { AlertTriangle, History, LoaderCircle, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { IconButton, Button } from "../../components/ui";
import { asAppError, type TextFileContent } from "../../types/ipc";
import {
  flushLiveBuffer,
  isTabDirty,
  readDirtyBuffer,
  registerLiveBuffer,
  useEditorStore,
  type WorkbenchTab,
} from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useStatusStore } from "../../stores/statusStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildBlameMeta } from "../../utils/blameFormat";
import { computeIncrementalChange } from "../../utils/editorIncremental";
import { evaluateLargeFilePolicy, type LargeFilePolicy } from "../../utils/largeFileMode";
import { openPathHistory } from "../../utils/openHistory";
import { blameGutter } from "./blameGutter";
import { createEditorTheme, useResolvedTheme } from "./darculaTheme";
import { loadLanguageExtension } from "./languages";

function largeFileExtensions(lightweight: boolean): Extension {
  return lightweight ? [] : [EditorView.lineWrapping, bracketMatching(), highlightSelectionMatches()];
}

export default function SourceEditor({ tab, isActive = true }: { tab: WorkbenchTab; isActive?: boolean }) {
  const repo = tab.repoPath;
  const dirty = useEditorStore((state) => isTabDirty(state, tab.id));
  const externalConflict = useEditorStore((state) => state.externalConflictMtime[tab.id] !== undefined);
  const isGitRepo = useGitStore((state) => state.status?.isGitRepo ?? false);
  const isUntracked = useGitStore((state) => state.status?.untracked.some((item) => item.path === tab.path) ?? false);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const blameCompartment = useRef(new Compartment());
  const themeCompartment = useRef(new Compartment());
  const languageCompartment = useRef(new Compartment());
  const largeFileCompartment = useRef(new Compartment());
  const mountedThemeRef = useRef<"light" | "dark" | null>(null);
  const policyRef = useRef<LargeFilePolicy>({ lightweight: false, disableSyntax: false, reason: null });
  const suppressDirtyRef = useRef(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const pendingReloadRef = useRef(false);
  const fileRef = useRef<TextFileContent | null>(null);
  const languageRef = useRef<{ path: string; ext: Extension } | null>(null);
  const languageAttachedRef = useRef(false);
  const lastRevealTokenRef = useRef<number | undefined>(undefined);
  const blameAppliedRef = useRef(false);
  const blameKeyRef = useRef<{ repo: string; path: string; mtimeMs: number | undefined; viewVersion: number } | null>(null);
  const resolvedTheme = useResolvedTheme();
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;
  const [hasFile, setHasFile] = useState(false);
  const [largeFileReason, setLargeFileReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blameOn, setBlameOn] = useState(false);
  const [blameLoading, setBlameLoading] = useState(false);
  const [viewVersion, setViewVersion] = useState(0);
  const loadRequest = useRef(0);
  const blameRequest = useRef(0);

  const syncStatus = useCallback(() => {
    if (!isActiveRef.current) return;
    const current = view.current;
    if (!current) return;
    const main = current.state.selection.main;
    const line = current.state.doc.lineAt(main.head);
    useStatusStore.getState().setCursor({
      line: line.number,
      column: main.head - line.from + 1,
      selected: Math.abs(main.to - main.from),
    });
    if (fileRef.current) {
      useStatusStore.getState().setLineEnding(fileRef.current.lineEnding);
    }
  }, []);

  const load = useCallback(async (discardDirty = false) => {
    const request = ++loadRequest.current;
    try {
      const content = await api.readTextFile(repo, tab.path);
      if (request !== loadRequest.current) return;
      const store = useEditorStore.getState();
      if (!discardDirty && isTabDirty(store, tab.id)) {
        if (!fileRef.current) {
          const buffered = readDirtyBuffer(tab.id) ?? content.content;
          fileRef.current = { ...content, content: buffered };
          setHasFile(true);
        }
        setError(null);
        return;
      }
      fileRef.current = content;
      setError(null);
      store.setExternalConflict(tab.id);
      if (discardDirty) store.markTabDirty(tab.id, false);

      const currentView = view.current;
      if (currentView) {
        const nextPolicy = evaluateLargeFilePolicy(content.content);
        const prevPolicy = policyRef.current;
        const effects: StateEffect<unknown>[] = [];
        if (nextPolicy.lightweight !== prevPolicy.lightweight) {
          effects.push(largeFileCompartment.current.reconfigure(largeFileExtensions(nextPolicy.lightweight)));
        }
        if (nextPolicy.disableSyntax) {
          if (languageAttachedRef.current) {
            effects.push(languageCompartment.current.reconfigure([]));
            languageAttachedRef.current = false;
          }
        } else if (!languageAttachedRef.current) {
          if (languageRef.current?.path === tab.path) {
            effects.push(languageCompartment.current.reconfigure(languageRef.current.ext));
            languageAttachedRef.current = true;
          } else {
            void loadLanguageExtension(tab.path).then((language) => {
              if (request !== loadRequest.current) return;
              languageRef.current = { path: tab.path, ext: language };
              if (view.current && !policyRef.current.disableSyntax) {
                view.current.dispatch({ effects: languageCompartment.current.reconfigure(language) });
                languageAttachedRef.current = true;
              }
            });
          }
        }
        policyRef.current = nextPolicy;
        setLargeFileReason(nextPolicy.reason);

        const change = computeIncrementalChange(currentView.state.doc.toString(), content.content);
        if (change || effects.length > 0) {
          suppressDirtyRef.current = true;
          try {
            currentView.dispatch({
              ...(change ? { changes: change } : {}),
              ...(effects.length > 0 ? { effects } : {}),
            });
          } finally {
            suppressDirtyRef.current = false;
          }
        }
        if (isActiveRef.current) syncStatus();
        return;
      }

      setHasFile(true);
    } catch (reason) {
      if (request === loadRequest.current) setError(asAppError(reason).message);
    }
  }, [repo, tab.path, tab.id, syncStatus]);

  useEffect(() => {
    if (!isActiveRef.current) {
      pendingReloadRef.current = true;
      return;
    }
    pendingReloadRef.current = false;
    void load();
    return () => {
      loadRequest.current += 1;
    };
  }, [load, tab.mtimeMs]);

  useEffect(() => {
    if (!isActive) return;
    view.current?.requestMeasure();
    syncStatus();
    if (pendingReloadRef.current) {
      pendingReloadRef.current = false;
      void load();
    }
  }, [isActive, load, syncStatus]);

  useEffect(() => () => { loadRequest.current += 1; }, []);

  useEffect(() => {
    if (!hasFile || !fileRef.current || !host.current) return;
    let disposed = false;
    let unregisterLiveBuffer: (() => void) | undefined;
    const initialDoc = readDirtyBuffer(tab.id) ?? fileRef.current.content;
    const initialPolicy = evaluateLargeFilePolicy(initialDoc);
    policyRef.current = initialPolicy;
    setLargeFileReason(initialPolicy.reason);

    const resolveLanguage = initialPolicy.disableSyntax
      ? Promise.resolve<Extension>([])
      : languageRef.current?.path === tab.path
        ? Promise.resolve(languageRef.current.ext)
        : loadLanguageExtension(tab.path);

    void resolveLanguage.then((language) => {
      if (disposed || !host.current) return;
      if (!initialPolicy.disableSyntax) {
        languageRef.current = { path: tab.path, ext: language };
      }
      const docAtCreate = readDirtyBuffer(tab.id) ?? fileRef.current?.content ?? initialDoc;
      const initialTheme = resolvedThemeRef.current;
      view.current?.destroy();
      view.current = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: docAtCreate,
          extensions: [
            blameCompartment.current.of([]),
            lineNumbers(),
            highlightActiveLine(),
            highlightActiveLineGutter(),
            history(),
            themeCompartment.current.of(createEditorTheme(initialTheme === "dark")),
            languageCompartment.current.of(initialPolicy.disableSyntax ? [] : language),
            largeFileCompartment.current.of(largeFileExtensions(initialPolicy.lightweight)),
            keymap.of([
              { key: "Mod-s", preventDefault: true, run: () => { void useEditorStore.getState().saveActiveTab(); return true; } },
              indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap,
            ]),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !suppressDirtyRef.current) {
                useEditorStore.getState().markTabDirty(tab.id, true);
              }
              if (isActiveRef.current && (update.selectionSet || update.docChanged || update.focusChanged)) {
                const main = update.state.selection.main;
                const line = update.state.doc.lineAt(main.head);
                useStatusStore.getState().setCursor({ line: line.number, column: main.head - line.from + 1, selected: Math.abs(main.to - main.from) });
              }
            }),
          ],
        }),
      });
      mountedThemeRef.current = initialTheme;
      languageAttachedRef.current = !initialPolicy.disableSyntax;
      unregisterLiveBuffer = registerLiveBuffer(tab.id, () => view.current?.state.doc.toString() ?? "");
      if (isActiveRef.current) syncStatus();
      setViewVersion((version) => version + 1);
    });
    return () => {
      disposed = true;
      flushLiveBuffer(tab.id);
      unregisterLiveBuffer?.();
      view.current?.destroy();
      view.current = null;
      mountedThemeRef.current = null;
      languageAttachedRef.current = false;
      blameAppliedRef.current = false;
      blameKeyRef.current = null;
      if (isActiveRef.current) {
        useStatusStore.getState().setCursor(null);
        useStatusStore.getState().setLineEnding(null);
      }
    };
  }, [hasFile, tab.id, tab.path, syncStatus]);

  useEffect(() => {
    const current = view.current;
    if (!current || mountedThemeRef.current === resolvedTheme) return;
    mountedThemeRef.current = resolvedTheme;
    current.dispatch({
      effects: themeCompartment.current.reconfigure(createEditorTheme(resolvedTheme === "dark")),
    });
  }, [resolvedTheme, viewVersion]);

  // Toggle the blame gutter through a Compartment so the editor is never rebuilt
  // and the cursor/undo history survive.
  useEffect(() => {
    const current = view.current;
    if (!blameOn || !current || !hasFile) {
      blameRequest.current += 1;
      setBlameLoading(false);
      blameKeyRef.current = null;
      if (blameAppliedRef.current && current) {
        current.dispatch({ effects: blameCompartment.current.reconfigure([]) });
        blameAppliedRef.current = false;
      }
      return;
    }
    if (!isActive) return;
    const lastKey = blameKeyRef.current;
    if (
      blameAppliedRef.current &&
      lastKey &&
      lastKey.repo === repo &&
      lastKey.path === tab.path &&
      lastKey.mtimeMs === tab.mtimeMs &&
      lastKey.viewVersion === viewVersion
    ) {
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
      blameAppliedRef.current = true;
      blameKeyRef.current = { repo, path: tab.path, mtimeMs: tab.mtimeMs, viewVersion };
      view.current?.dispatch({ effects: blameCompartment.current.reconfigure(blameGutter(meta, jumpToCommit)) });
    }).catch((reason) => {
      if (request !== blameRequest.current) return;
      blameAppliedRef.current = false;
      blameKeyRef.current = null;
      useGitStore.setState({ errorToast: asAppError(reason) });
      setBlameOn(false);
    }).finally(() => {
      if (request === blameRequest.current) setBlameLoading(false);
    });
  }, [blameOn, viewVersion, repo, tab.path, tab.mtimeMs, hasFile, isActive]);

  useEffect(() => {
    const current = view.current;
    if (!current || !tab.revealLine || !isActive) return;
    if (lastRevealTokenRef.current === tab.revealLine.token) return;
    lastRevealTokenRef.current = tab.revealLine.token;
    const lineNo = Math.max(1, Math.min(current.state.doc.lines, tab.revealLine.line));
    const lineInfo = current.state.doc.line(lineNo);
    current.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    current.focus();
  }, [viewVersion, tab.revealLine, isActive]);

  if (error) return <div role="alert" className="flex h-full items-center justify-center gap-2 bg-editor p-8 text-center text-danger"><AlertTriangle size={18} />{error}</div>;
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-editor">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-chrome px-3 text-xs text-secondary">
        <span className="min-w-0 truncate" title={tab.path}>{tab.path}</span>
        {largeFileReason && (
          <span
            className="shrink-0 rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[11px] leading-none text-warning"
            title={largeFileReason}
          >
            Large file mode
          </span>
        )}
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
            <Button size="sm" variant="ghost" onClick={() => useEditorStore.getState().setExternalConflict(tab.id)}>Keep My Changes</Button>
          </div>
        )}
        <div ref={host} className="h-full overflow-hidden select-text" />
        {!hasFile && !error && <div className="absolute inset-0 space-y-3 bg-editor p-5" aria-busy="true" aria-label="Loading file">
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
