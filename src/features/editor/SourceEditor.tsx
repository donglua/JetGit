import { history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { AlertTriangle, Columns2, Eye, FileCode2, History, LoaderCircle, Users } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { IconButton, Button } from "../../components/ui";
import { asAppError, type SymbolLocation, type TextFileContent } from "../../types/ipc";
import {
  flushLiveBuffer,
  isTabDirty,
  readDirtyBuffer,
  registerLiveBuffer,
  useEditorStore,
  type WorkbenchTab,
} from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore, type MarkdownViewMode } from "../../stores/settingsStore";
import { useStatusStore } from "../../stores/statusStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { buildBlameMeta } from "../../utils/blameFormat";
import { computeIncrementalChange } from "../../utils/editorIncremental";
import { evaluateLargeFilePolicy, type LargeFilePolicy } from "../../utils/largeFileMode";
import { isMarkdownFile } from "../../utils/markdown";
import { openPathHistory } from "../../utils/openHistory";
import { resolveSymbolTarget } from "../../utils/symbolNavigation";
import { blameGutter } from "./blameGutter";
import { DefinitionPicker } from "./DefinitionPicker";
import { createEditorTheme, useResolvedTheme } from "./darculaTheme";
import { editorDefaultKeymap } from "./editorKeymap";
import { createGotoDefinitionExtension, type DefinitionPickerRequest } from "./gotoDefinition";
import { loadLanguageExtension } from "./languages";
import { definitionCache } from "./symbolIndexCache";
import {
  resolveInitialMarkdownMode,
  resolveModeForBlame,
  resolveModeForRevealLine,
  shouldMountCodeMirror,
  splitSyncDebounceMs,
} from "./markdownMode";

// The whole Markdown render pipeline (react-markdown, rehype, remark) is only
// fetched the first time a Markdown tab renders a preview, so non-Markdown
// files keep paying nothing for it.
const MarkdownPreview = lazy(() => import("./MarkdownPreview"));

const MARKDOWN_VIEW_MODES = [
  { id: "source", label: "Source", icon: FileCode2 },
  { id: "split", label: "Split", icon: Columns2 },
  { id: "preview", label: "Preview", icon: Eye },
] as const;

function largeFileExtensions(lightweight: boolean): Extension {
  return lightweight ? [] : [EditorView.lineWrapping, bracketMatching(), highlightSelectionMatches()];
}

export default function SourceEditor({ tab, isActive = true }: { tab: WorkbenchTab; isActive?: boolean }) {
  const repo = tab.repoPath;
  const isMarkdown = isMarkdownFile(tab.path);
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
  const lastRevealModeTokenRef = useRef<number | undefined>(undefined);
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
  // Each kept-alive tab owns its mode, so switching tabs never rewrites the
  // other tab's view, and the remembered preference only seeds new tabs.
  const [viewMode, setViewMode] = useState<MarkdownViewMode>(() =>
    resolveInitialMarkdownMode(isMarkdownFile(tab.path), useSettingsStore.getState().markdownViewMode));
  // One-way latch: an existing EditorView is only ever hidden, never destroyed,
  // so undo history, cursor and scroll position survive a trip through Preview.
  const [editorMounted, setEditorMounted] = useState(() =>
    !isMarkdownFile(tab.path) || useSettingsStore.getState().markdownViewMode !== "preview");
  const [previewContent, setPreviewContent] = useState("");
  const [loadedMtimeMs, setLoadedMtimeMs] = useState<number | undefined>(tab.mtimeMs);
  const [pickerRequest, setPickerRequest] = useState<DefinitionPickerRequest | null>(null);
  const previewSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showSource = viewMode !== "preview";
  const showPreview = isMarkdown && viewMode !== "source";
  const showSourceRef = useRef(showSource);
  showSourceRef.current = showSource;
  const loadRequest = useRef(0);
  const blameRequest = useRef(0);

  const navigateToSymbol = useCallback((location: SymbolLocation) => {
    useEditorStore.getState().openSourceAtLocation(
      location.filePath,
      location.line + 1,
      location.colUtf16,
      location.endColUtf16,
    );
  }, []);

  useEffect(() => {
    if (!isActive) setPickerRequest(null);
  }, [isActive, tab.id]);

  const syncStatus = useCallback(() => {
    if (!isActiveRef.current) return;
    // In pure Preview the source pane is hidden, so its last coordinates would be stale.
    if (!showSourceRef.current) return;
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

  const schedulePreviewSync = useCallback((nextDoc: string) => {
    if (previewSyncTimer.current !== null) clearTimeout(previewSyncTimer.current);
    previewSyncTimer.current = setTimeout(() => {
      previewSyncTimer.current = null;
      setPreviewContent(nextDoc);
    }, splitSyncDebounceMs(policyRef.current.lightweight));
  }, []);

  /**
   * Feeds freshly read text to the preview. A pending debounced sync is dropped
   * first: it captured pre-reload text and would otherwise land afterwards and
   * resurrect the old document. Nothing in here runs for non-Markdown files, so
   * their render behavior is unchanged. The large-file policy is only evaluated
   * when no EditorView exists yet: a live view reconfigures its own compartments
   * in `load`, and overwriting `policyRef` here would hide that lightweight or
   * syntax change from the comparison it relies on.
   */
  const applyLoadedText = useCallback((text: string, mtimeMs: number) => {
    if (!isMarkdown) return;
    if (previewSyncTimer.current !== null) {
      clearTimeout(previewSyncTimer.current);
      previewSyncTimer.current = null;
    }
    setPreviewContent(text);
    setLoadedMtimeMs(mtimeMs);
    if (view.current) return;
    const policy = evaluateLargeFilePolicy(text);
    policyRef.current = policy;
    setLargeFileReason(policy.reason);
  }, [isMarkdown]);

  const load = useCallback(async (discardDirty = false) => {
    const request = ++loadRequest.current;
    try {
      const content = await api.readTextFile(repo, tab.path);
      if (request !== loadRequest.current) return;
      const store = useEditorStore.getState();
      if (!discardDirty && isTabDirty(store, tab.id)) {
        const buffered = readDirtyBuffer(tab.id) ?? content.content;
        if (!fileRef.current) {
          fileRef.current = { ...content, content: buffered };
          setHasFile(true);
        }
        applyLoadedText(buffered, content.mtimeMs);
        setError(null);
        return;
      }
      fileRef.current = content;
      setError(null);
      store.setExternalConflict(tab.id);
      if (discardDirty) store.markTabDirty(tab.id, false);
      // `markTabDirty(false)` above already dropped the discarded buffer.
      const loadedText = readDirtyBuffer(tab.id) ?? content.content;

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
        applyLoadedText(loadedText, content.mtimeMs);
        if (isActiveRef.current) syncStatus();
        return;
      }

      applyLoadedText(loadedText, content.mtimeMs);
      setHasFile(true);
    } catch (reason) {
      if (request === loadRequest.current) setError(asAppError(reason).message);
    }
  }, [repo, tab.path, tab.id, syncStatus, applyLoadedText]);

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

  // Leaving pure Preview for Source/Split re-shows a host that CodeMirror last
  // laid out at zero height, so ask it to measure the now-visible viewport.
  useEffect(() => {
    if (!showSource || !isActive) return;
    view.current?.requestMeasure();
    syncStatus();
  }, [showSource, isActive, viewVersion, syncStatus]);

  // Pure Preview has no source pane to read coordinates from, and inactive
  // kept-alive tabs must never clear the active tab's status bar cursor.
  useEffect(() => {
    if (!isActive || showSource) return;
    useStatusStore.getState().setCursor(null);
  }, [isActive, showSource]);

  useEffect(() => () => {
    if (previewSyncTimer.current !== null) {
      clearTimeout(previewSyncTimer.current);
      previewSyncTimer.current = null;
    }
  }, []);

  // A tab pointing at a new file re-derives its mode from the remembered
  // preference instead of inheriting the previous file's. Keyed on id/path only:
  // an mtime bump after a save must not reset the mode picked for this tab.
  useEffect(() => {
    const markdown = isMarkdownFile(tab.path);
    const mode = resolveInitialMarkdownMode(markdown, useSettingsStore.getState().markdownViewMode);
    setViewMode(mode);
    setEditorMounted((mounted) => shouldMountCodeMirror(markdown, mode, mounted));
  }, [tab.id, tab.path]);

  useEffect(() => () => { loadRequest.current += 1; }, []);

  useEffect(() => {
    if (!hasFile || !fileRef.current || !host.current || !editorMounted) return;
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
            createGotoDefinitionExtension({
              repoPath: repo,
              getCurrentFile: () => tab.path,
              isActive: () => isActiveRef.current,
              onNavigate: navigateToSymbol,
              onShowCandidates: setPickerRequest,
              cache: definitionCache,
            }),
            keymap.of([
              { key: "Mod-s", preventDefault: true, run: () => { void useEditorStore.getState().saveActiveTab(); return true; } },
              indentWithTab, ...editorDefaultKeymap, ...historyKeymap, ...searchKeymap,
            ]),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !suppressDirtyRef.current) {
                useEditorStore.getState().markTabDirty(tab.id, true);
              }
              // Typing in Source must also keep a later Preview/Split truthful.
              if (update.docChanged && isMarkdown) {
                schedulePreviewSync(update.state.doc.toString());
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
  }, [hasFile, tab.id, tab.path, repo, editorMounted, isMarkdown, schedulePreviewSync, syncStatus, navigateToSymbol]);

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

  // Jumping to a line needs the editor on screen: pure Preview opens Split for
  // this tab only. `viewVersion` bumps once the view exists, which is when the
  // reveal effect below finally has something to scroll. Keyed on the token so
  // re-activating the tab later does not resurrect Split on a Preview tab.
  useEffect(() => {
    if (!isActive || !isMarkdown || !tab.revealLine) return;
    if (lastRevealModeTokenRef.current === tab.revealLine.token) return;
    lastRevealModeTokenRef.current = tab.revealLine.token;
    setViewMode((mode) => resolveModeForRevealLine(true, mode));
    setEditorMounted(true);
  }, [tab.revealLine, isActive, isMarkdown]);

  useEffect(() => {
    const current = view.current;
    if (!current || !tab.revealLine || !isActive) return;
    if (lastRevealTokenRef.current === tab.revealLine.token) return;
    lastRevealTokenRef.current = tab.revealLine.token;
    const lineNo = Math.max(1, Math.min(current.state.doc.lines, tab.revealLine.line));
    const lineInfo = current.state.doc.line(lineNo);
    // A go-to-definition jump carries a column, so the symbol itself is selected
    // instead of only the line being scrolled into view.
    const target = resolveSymbolTarget(
      { line: lineNo - 1, colUtf16: tab.revealLine.col ?? 0, endColUtf16: tab.revealLine.endCol ?? 0 },
      current.state.doc.lines,
      lineInfo.from,
      lineInfo.text,
    );
    const from = tab.revealLine.col === undefined ? lineInfo.from : target?.from ?? lineInfo.from;
    const to = tab.revealLine.col === undefined ? lineInfo.from : target?.to ?? lineInfo.from;
    current.dispatch({
      selection: { anchor: from, head: to },
      effects: EditorView.scrollIntoView(from, { y: "center" }),
    });
    current.focus();
  }, [viewVersion, tab.revealLine, isActive]);

  const selectViewMode = (next: MarkdownViewMode) => {
    setViewMode(next);
    if (next !== "preview") setEditorMounted(true);
    useSettingsStore.getState().setMarkdownViewMode(next);
  };

  // Blame draws into the source gutter, so Preview has to open Split first.
  const toggleBlame = () => {
    if (isMarkdown && !blameOn) {
      setViewMode((mode) => resolveModeForBlame(true, mode));
      setEditorMounted(true);
    }
    setBlameOn((value) => !value);
  };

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
        {isMarkdown && (
          <div role="radiogroup" aria-label="Markdown view mode" className="ml-auto flex shrink-0 items-center rounded-md border border-line bg-input p-0.5">
            {MARKDOWN_VIEW_MODES.map(({ id, label, icon: ModeIcon }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => selectViewMode(id)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-[var(--motion-fast)] ${
                    active ? "bg-selected text-primary" : "text-secondary hover:bg-hover hover:text-primary"
                  }`}
                >
                  <ModeIcon size={12} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )}
        {isGitRepo && <div className={`flex shrink-0 items-center gap-1${isMarkdown ? "" : " ml-auto"}`}>
          <IconButton label="Annotate (Blame)" title={isUntracked ? "Annotate is unavailable for untracked files" : "Annotate (Blame)"} size="sm" selected={blameOn} disabled={blameLoading || isUntracked} onClick={toggleBlame}>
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
        <div className="flex h-full min-h-0">
          {/* Kept mounted and only hidden: destroying it would drop undo history,
              cursor and scroll position on every trip through Preview. */}
          <div
            ref={host}
            className={showSource
              ? showPreview
                ? "min-w-0 flex-1 overflow-hidden border-r border-line select-text"
                : "min-w-0 flex-1 overflow-hidden select-text"
              : "hidden"}
          />
          {isMarkdown && showPreview && hasFile && (
            <div className="min-w-0 flex-1 overflow-hidden">
              <Suspense fallback={<div className="h-full bg-editor p-6 text-xs text-muted">Loading preview...</div>}>
                <MarkdownPreview
                  repoPath={repo}
                  filePath={tab.path}
                  content={previewContent}
                  mtimeMs={loadedMtimeMs}
                  fullWidth={viewMode === "split"}
                />
              </Suspense>
            </div>
          )}
        </div>
        {!hasFile && !error && <div className="absolute inset-0 space-y-3 bg-editor p-5" aria-busy="true" aria-label="Loading file">
          <div className="h-4 w-1/3 animate-pulse rounded bg-hover" />
          <div className="h-4 w-3/4 animate-pulse rounded bg-hover opacity-70" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-hover opacity-50" />
          <div className="mt-6 h-4 w-4/5 animate-pulse rounded bg-hover opacity-60" />
          <div className="h-4 w-2/5 animate-pulse rounded bg-hover opacity-40" />
        </div>}
      </div>
      <DefinitionPicker
        request={pickerRequest}
        isActive={isActive}
        onSelect={navigateToSymbol}
        onClose={() => setPickerRequest(null)}
      />
    </div>
  );
}
