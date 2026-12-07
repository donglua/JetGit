import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import {
  getOriginalDoc,
  goToNextChunk,
  goToPreviousChunk,
  MergeView,
  originalDocChangeEffect,
  unifiedMergeView,
} from "@codemirror/merge";
import { searchKeymap } from "@codemirror/search";
import { ChangeSet, Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { ArrowDown, ArrowUp, Columns2, FileCode, RotateCcw, Rows3 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { IconButton } from "../../components/ui";
import { asAppError, type FileDiff } from "../../types/ipc";
import {
  flushLiveBuffer,
  isTabDirty,
  readDirtyBuffer,
  registerLiveBuffer,
  useEditorStore,
  type WorkbenchTab,
} from "../../stores/editorStore";
import { confirmAction } from "../../stores/dialogStore";
import { useGitStore } from "../../stores/gitStore";
import { reconcileSelectionAfterEdit } from "../../utils/diffSelection";
import {
  canReuseDiffView,
  computeIncrementalChange,
  type DiffViewSignature,
} from "../../utils/editorIncremental";
import { evaluateDiffLargeFilePolicy, type LargeFilePolicy } from "../../utils/largeFileMode";
import { createEditorTheme, useResolvedTheme } from "../editor/darculaTheme";
import { loadLanguageExtension } from "../editor/languages";
import BinaryDiffCard from "./BinaryDiffCard";
import { commitCheckboxGutter, refreshCommitGutterEffect } from "./commitCheckboxGutter";

const DIFF_CONFIG = { scanLimit: 1000 } as const;
const COLLAPSE_UNCHANGED = { margin: 3, minSize: 8 } as const;

function largeFileDiffExtensions(lightweight: boolean): Extension {
  return lightweight ? [] : [EditorView.lineWrapping, bracketMatching()];
}

function buildUnifiedMergeExtension(original: string, disableSyntax: boolean): Extension {
  return unifiedMergeView({
    original,
    highlightChanges: true,
    mergeControls: false,
    syntaxHighlightDeletions: !disableSyntax,
    collapseUnchanged: COLLAPSE_UNCHANGED,
    diffConfig: DIFF_CONFIG,
  });
}

export default function DiffViewer({ tab, isActive = true }: { tab: WorkbenchTab; isActive?: boolean }) {
  const repo = tab.repoPath;
  const dirty = useEditorStore((state) => isTabDirty(state, tab.id));
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [mode, setMode] = useState<"side" | "unified">("side");
  const [largeFileReason, setLargeFileReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewVersion, setViewVersion] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const merge = useRef<MergeView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const languageCompartment = useRef(new Compartment());
  const largeFileCompartment = useRef(new Compartment());
  const selectionGutterCompartment = useRef(new Compartment());
  const unifiedMergeCompartment = useRef(new Compartment());
  const mountedViewRef = useRef<DiffViewSignature | null>(null);
  const mountedThemeRef = useRef<"light" | "dark" | null>(null);
  const lastRevealTokenRef = useRef<number | null>(null);
  const policyRef = useRef<LargeFilePolicy>({ lightweight: false, disableSyntax: false, reason: null });
  const languageRef = useRef<{ path: string; ext: Extension } | null>(null);
  const languageAttachedRef = useRef(false);
  const suppressDirtyRef = useRef(false);
  const liveBufferCleanupRef = useRef<(() => void) | null>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const pendingReloadRef = useRef(false);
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
  }, [repo, tab.type, tab.path, tab.oldPath, tab.commitHash, tab.stashRef, tab.baseRef, tab.targetRef, historical]);

  const loadRef = useRef(load);
  loadRef.current = load;

  const destroyViews = useCallback(() => {
    liveBufferCleanupRef.current?.();
    liveBufferCleanupRef.current = null;
    editor.current?.destroy();
    merge.current?.destroy();
    editor.current = null;
    merge.current = null;
    mountedViewRef.current = null;
    mountedThemeRef.current = null;
    languageAttachedRef.current = false;
  }, []);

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
    if (merge.current) {
      merge.current.a.requestMeasure();
      merge.current.b.requestMeasure();
    } else {
      editor.current?.requestMeasure();
    }
    if (pendingReloadRef.current) {
      pendingReloadRef.current = false;
      void load();
    }
  }, [isActive, load]);

  useEffect(() => () => {
    loadRequest.current += 1;
    destroyViews();
  }, [destroyViews]);

  const buildSelectionGutter = useCallback((nextDiff: FileDiff, readOnly: boolean): Extension => {
    if (readOnly) return [];
    return commitCheckboxGutter({
      diff: nextDiff,
      getSelection: () => useGitStore.getState().selectionMap[tab.path] ?? { kind: "full" },
      onToggleLine: (index) => {
        useGitStore.getState().toggleLine(tab.path, nextDiff, index);
        editor.current?.dispatch({ effects: refreshCommitGutterEffect.of(undefined) });
      },
      onToggleHunk: (id) => {
        useGitStore.getState().toggleHunk(tab.path, nextDiff, id);
        editor.current?.dispatch({ effects: refreshCommitGutterEffect.of(undefined) });
      },
      onRollbackHunk: (id) => {
        if (!repo) return;
        void api.rollbackHunk(repo, tab.path, id).then(() => {
          useEditorStore.getState().markTabDirty(tab.id, false);
          void loadRef.current();
          void useGitStore.getState().refreshStatus(repo);
        }).catch((reason) => setError(asAppError(reason).message));
      },
    });
  }, [repo, tab.id, tab.path]);

  useEffect(() => {
    let cancelled = false;
    if (error || !diff || diff.kind !== "text" || !host.current) {
      destroyViews();
      setLargeFileReason(null);
      return () => { cancelled = true; };
    }

    const readOnly = historical || diff.isReadOnly;
    const baseContent = diff.baseContent ?? "";
    const modifiedContent = diff.modifiedContent ?? "";
    const signature: DiffViewSignature = { tabId: tab.id, path: tab.path, mode, readOnly };
    const hasLiveView = mode === "side" ? merge.current !== null : editor.current !== null;

    if (hasLiveView && canReuseDiffView(mountedViewRef.current, signature)) {
      const dirtyNow = !readOnly && isTabDirty(useEditorStore.getState(), tab.id);
      const currentModified = dirtyNow && editor.current ? editor.current.state.doc.toString() : modifiedContent;
      const nextPolicy = evaluateDiffLargeFilePolicy(baseContent, currentModified);
      const prevPolicy = policyRef.current;
      const lightweightChanged = nextPolicy.lightweight !== prevPolicy.lightweight;
      const disableSyntaxChanged = nextPolicy.disableSyntax !== prevPolicy.disableSyntax;
      policyRef.current = nextPolicy;
      setLargeFileReason(nextPolicy.reason);

      const selectionGutter = buildSelectionGutter(diff, readOnly);
      const sharedPolicyEffects: StateEffect<unknown>[] = [];
      if (lightweightChanged) {
        sharedPolicyEffects.push(largeFileCompartment.current.reconfigure(largeFileDiffExtensions(nextPolicy.lightweight)));
      }
      if (nextPolicy.disableSyntax) {
        if (languageAttachedRef.current) {
          sharedPolicyEffects.push(languageCompartment.current.reconfigure([]));
          languageAttachedRef.current = false;
        }
      } else if (!languageAttachedRef.current) {
        if (languageRef.current?.path === tab.path) {
          sharedPolicyEffects.push(languageCompartment.current.reconfigure(languageRef.current.ext));
          languageAttachedRef.current = true;
        } else {
          void loadLanguageExtension(tab.path).then((language) => {
            if (cancelled) return;
            languageRef.current = { path: tab.path, ext: language };
            if (policyRef.current.disableSyntax) return;
            const effect = languageCompartment.current.reconfigure(language);
            if (merge.current) {
              merge.current.a.dispatch({ effects: effect });
              merge.current.b.dispatch({ effects: effect });
              languageAttachedRef.current = true;
            } else if (editor.current) {
              editor.current.dispatch({ effects: effect });
              languageAttachedRef.current = true;
            }
          });
        }
      }

      if (mode === "side" && merge.current) {
        const baseChange = computeIncrementalChange(merge.current.a.state.doc.toString(), baseContent);
        if (baseChange || sharedPolicyEffects.length > 0) {
          merge.current.a.dispatch({
            ...(baseChange ? { changes: baseChange } : {}),
            ...(sharedPolicyEffects.length > 0 ? { effects: sharedPolicyEffects } : {}),
          });
        }
        const bChange = !dirtyNow
          ? computeIncrementalChange(merge.current.b.state.doc.toString(), modifiedContent)
          : null;
        const bEffects = [selectionGutterCompartment.current.reconfigure(selectionGutter), ...sharedPolicyEffects];
        suppressDirtyRef.current = true;
        try {
          merge.current.b.dispatch({
            ...(bChange ? { changes: bChange } : {}),
            effects: bEffects,
          });
        } finally {
          suppressDirtyRef.current = false;
        }
      } else if (mode === "unified" && editor.current) {
        const origDoc = getOriginalDoc(editor.current.state);
        const origChange = computeIncrementalChange(origDoc.toString(), baseContent);
        const bChange = !dirtyNow
          ? computeIncrementalChange(editor.current.state.doc.toString(), modifiedContent)
          : null;
        const uEffects: StateEffect<unknown>[] = [
          selectionGutterCompartment.current.reconfigure(selectionGutter),
          ...sharedPolicyEffects,
        ];
        if (lightweightChanged || disableSyntaxChanged) {
          uEffects.push(
            unifiedMergeCompartment.current.reconfigure(
              buildUnifiedMergeExtension(baseContent, nextPolicy.disableSyntax),
            ),
          );
        } else if (origChange) {
          uEffects.push(originalDocChangeEffect(editor.current.state, ChangeSet.of(origChange, origDoc.length)));
        }
        suppressDirtyRef.current = true;
        try {
          editor.current.dispatch({
            ...(bChange ? { changes: bChange } : {}),
            effects: uEffects,
          });
        } finally {
          suppressDirtyRef.current = false;
        }
      }

      return () => { cancelled = true; };
    }

    destroyViews();
    const initialDoc = (!readOnly ? readDirtyBuffer(tab.id) : undefined) ?? modifiedContent;
    const initialPolicy = evaluateDiffLargeFilePolicy(baseContent, initialDoc);
    policyRef.current = initialPolicy;
    setLargeFileReason(initialPolicy.reason);

    const resolveLanguage = initialPolicy.disableSyntax
      ? Promise.resolve<Extension>([])
      : languageRef.current?.path === tab.path
        ? Promise.resolve(languageRef.current.ext)
        : loadLanguageExtension(tab.path);

    void resolveLanguage.then((language) => {
      if (cancelled || !host.current) return;
      if (!initialPolicy.disableSyntax) {
        languageRef.current = { path: tab.path, ext: language };
      }
      const docAtCreate = (!readOnly ? readDirtyBuffer(tab.id) : undefined) ?? modifiedContent;
      const initialTheme = resolvedThemeRef.current;
      const save = () => { void useEditorStore.getState().saveActiveTab(); return true; };
      const update = EditorView.updateListener.of((event) => {
        if (event.docChanged && !readOnly && !suppressDirtyRef.current) {
          useEditorStore.getState().markTabDirty(tab.id, true);
        }
      });
      const common = [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        themeCompartment.current.of(createEditorTheme(initialTheme === "dark")),
        languageCompartment.current.of(initialPolicy.disableSyntax ? [] : language),
        largeFileCompartment.current.of(largeFileDiffExtensions(initialPolicy.lightweight)),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: save },
          { key: "F7", preventDefault: true, run: () => { if (editor.current) goToNextChunk(editor.current); return true; } },
          { key: "Shift-F7", preventDefault: true, run: () => { if (editor.current) goToPreviousChunk(editor.current); return true; } },
          ...defaultKeymap, ...historyKeymap, ...searchKeymap,
        ]),
      ];
      const selectionGutter = selectionGutterCompartment.current.of(buildSelectionGutter(diff, readOnly));
      host.current.replaceChildren();
      if (mode === "side") {
        merge.current = new MergeView({
          parent: host.current,
          a: { doc: baseContent, extensions: [common, EditorState.readOnly.of(true), EditorView.editable.of(false)] },
          b: {
            doc: docAtCreate,
            extensions: [common, update, selectionGutter],
          },
          highlightChanges: true,
          gutter: true,
          collapseUnchanged: COLLAPSE_UNCHANGED,
          diffConfig: DIFF_CONFIG,
        });
        merge.current.dom.style.height = "100%";
        editor.current = merge.current.b;
      } else {
        editor.current = new EditorView({
          parent: host.current,
          state: EditorState.create({
            doc: docAtCreate,
            extensions: [
              common,
              update,
              selectionGutter,
              unifiedMergeCompartment.current.of(
                buildUnifiedMergeExtension(baseContent, initialPolicy.disableSyntax),
              ),
            ],
          }),
        });
      }
      mountedViewRef.current = signature;
      mountedThemeRef.current = initialTheme;
      languageAttachedRef.current = !initialPolicy.disableSyntax;
      if (!readOnly) {
        const unregister = registerLiveBuffer(tab.id, () => editor.current?.state.doc.toString() ?? "");
        liveBufferCleanupRef.current = () => {
          flushLiveBuffer(tab.id);
          unregister();
        };
      }
      setViewVersion((version) => version + 1);
    });
    return () => { cancelled = true; };
  }, [diff, mode, error, tab.id, tab.path, historical, buildSelectionGutter, destroyViews]);

  useEffect(() => {
    if (mountedThemeRef.current === resolvedTheme) return;
    if (!merge.current && !editor.current) return;
    mountedThemeRef.current = resolvedTheme;
    const effect = themeCompartment.current.reconfigure(createEditorTheme(resolvedTheme === "dark"));
    if (merge.current) {
      merge.current.a.dispatch({ effects: effect });
      merge.current.b.dispatch({ effects: effect });
    } else {
      editor.current?.dispatch({ effects: effect });
    }
  }, [resolvedTheme, viewVersion]);

  // An AI review finding links to a new-file line number, so the scroll targets
  // the modified side in both layouts (`MergeView.b` is also `editor.current`).
  useEffect(() => {
    if (!tab.revealLine || !isActive) return;
    if (lastRevealTokenRef.current === tab.revealLine.token) return;
    const target = mode === "side" ? merge.current?.b ?? null : editor.current;
    if (!target) return;
    lastRevealTokenRef.current = tab.revealLine.token;
    const lineNo = Math.max(1, Math.min(target.state.doc.lines, tab.revealLine.line));
    const lineInfo = target.state.doc.line(lineNo);
    target.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    target.focus();
  }, [tab.revealLine, isActive, mode, viewVersion]);

  const rollbackFile = async () => {
    if (!(await confirmAction({ title: "Rollback file?", message: `All local changes in ${tab.path} will be lost.`, confirmLabel: "Rollback", danger: true }))) return;
    try {
      await api.rollbackFile(repo, tab.path, false);
      useEditorStore.getState().markTabDirty(tab.id, false);
      await loadRef.current();
      await useGitStore.getState().refreshStatus(repo);
    } catch (reason) { setError(asAppError(reason).message); }
  };
  return <div className="flex h-full min-h-0 flex-col bg-editor">
    <div className="flex min-h-10 shrink-0 items-center gap-1 border-b border-line bg-chrome px-2.5 py-1 text-ui">
      <span className="mr-2 min-w-0 truncate text-secondary" title={tab.path}>{tab.path}{dirty ? <span className="ml-2 text-warning" aria-label="Unsaved changes">●</span> : null}</span>
      {largeFileReason && (
        <span
          className="mr-2 shrink-0 rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[11px] leading-none text-warning"
          title={largeFileReason}
        >
          Large file mode
        </span>
      )}
      <div className="flex items-center gap-0.5 rounded-md border border-line bg-editor p-0.5" aria-label="Diff layout">
        <IconButton label="Side-by-Side" size="sm" selected={mode === "side"} onClick={() => setMode("side")} className="h-6 w-7"><Columns2 size={14} /></IconButton>
        <IconButton label="Unified" size="sm" selected={mode === "unified"} onClick={() => setMode("unified")} className="h-6 w-7"><Rows3 size={14} /></IconButton>
      </div>
      <span className="mx-1.5 h-4 w-px bg-line" aria-hidden="true" />
      <IconButton label="Previous Change (Shift+F7)" size="sm" onClick={() => editor.current && goToPreviousChunk(editor.current)}><ArrowUp size={14} /></IconButton>
      <IconButton label="Next Change (F7)" size="sm" onClick={() => editor.current && goToNextChunk(editor.current)}><ArrowDown size={14} /></IconButton>
      <div className="ml-auto flex items-center gap-1">
        {!historical && <IconButton label="Open Source" size="sm" onClick={() => useEditorStore.getState().openSource(tab.path)}><FileCode size={14} /></IconButton>}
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
