import { history, historyKeymap } from "@codemirror/commands";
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
import {
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  type StateEffect,
} from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  FileCode,
  Info,
  RotateCcw,
  Rows3,
  SquareCheck,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { Button, IconButton } from "../../components/ui";
import { asAppError, type DiffHunk, type FileDiff } from "../../types/ipc";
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
import { formatShortcut } from "../../utils/platform";
import { createEditorTheme, useResolvedTheme } from "../editor/darculaTheme";
import { editorDefaultKeymap } from "../editor/editorKeymap";
import { loadLanguageExtension } from "../editor/languages";
import BinaryDiffCard from "./BinaryDiffCard";
import {
  buildChunkSpans,
  commitCheckboxGutter,
  hunkKeymap,
  refreshCommitGutterEffect,
  resolveChunkSpanAtLine,
  type ChunkLineSpan,
} from "./commitCheckboxGutter";

const DIFF_CONFIG = { scanLimit: 1000 } as const;
const COLLAPSE_UNCHANGED = { margin: 3, minSize: 8 } as const;
/** Below this body width, side-by-side columns get too squeezed to edit well. */
const NARROW_DIFF_WIDTH = 720;
/** Ruler marks never shrink below this many pixels, so tiny chunks stay visible and clickable. */
const RULER_MARK_MIN_HEIGHT = 4;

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

/**
 * Ruler tone per chunk, reusing the VCS palette so the overview reads the same
 * way as the change tree: additions green, pure deletions red, edits blue.
 */
function chunkTone(hunk: DiffHunk): string {
  let inserts = 0;
  let deletes = 0;
  for (const line of hunk.lines) {
    if (line.tag === "insert") inserts += 1;
    else if (line.tag === "delete") deletes += 1;
  }
  if (deletes === 0) return "var(--vcs-added)";
  if (inserts === 0) return "var(--vcs-deleted)";
  return "var(--vcs-modified)";
}

/** A chunk's painted footprint on the ruler, as fractions of the scroll height. */
interface RulerMark {
  index: number;
  hunk: DiffHunk;
  top: number;
  height: number;
}

/**
 * Projects each chunk onto the ruler using CodeMirror's own block geometry.
 * A pure ratio over document lines drifts from what is on screen as soon as
 * unchanged regions are collapsed or line wrapping is active. Measuring block
 * tops against `view.contentHeight` instead stays correct regardless of which
 * ancestor element ends up being the scroll container (`MergeView` scrolls its
 * `.cm-mergeViewEditor` wrappers, a plain editor scrolls `.cm-scroller`).
 */
function measureRulerMarks(view: EditorView, spans: readonly ChunkLineSpan[]): RulerMark[] {
  const { doc } = view.state;
  // `lineBlockAt` is relative to the document top; the padding above and below
  // is part of the scroll port, so fold it in to get the full scrollable extent.
  const padding = view.documentPadding;
  const total = Math.max(1, view.contentHeight + padding.top + padding.bottom);
  return spans.map((span) => {
    const first = doc.line(Math.min(doc.lines, Math.max(1, span.startLine)));
    const last = doc.line(Math.min(doc.lines, Math.max(first.number, span.startLine + span.lineCount - 1)));
    const topBlock = view.lineBlockAt(first.from);
    const bottomBlock = view.lineBlockAt(last.to);
    const top = Math.min(1, Math.max(0, (topBlock.top + padding.top) / total));
    const bottom = Math.min(1, Math.max(top, (bottomBlock.top + bottomBlock.height + padding.top) / total));
    return { index: span.index, hunk: span.hunk, top, height: Math.max(0.004, bottom - top) };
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
  const [narrow, setNarrow] = useState(false);
  const [narrowHintDismissed, setNarrowHintDismissed] = useState(false);
  const [currentChunk, setCurrentChunk] = useState(0);
  const [rulerMarks, setRulerMarks] = useState<RulerMark[]>([]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);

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
  const diffRef = useRef<FileDiff | null>(null);
  diffRef.current = diff;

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

  /** Commit-selection toggle for one hunk; shared by the gutter and the shortcut. */
  const toggleHunk = useCallback((hunkId: number) => {
    const current = diffRef.current;
    if (!current) return;
    useGitStore.getState().toggleHunk(tab.path, current, hunkId);
    editor.current?.dispatch({ effects: refreshCommitGutterEffect.of(undefined) });
  }, [tab.path]);

  /** Working-tree rollback for one hunk; shared by the gutter and the shortcut. */
  const rollbackHunk = useCallback((hunkId: number) => {
    if (!repo) return;
    void api.rollbackHunk(repo, tab.path, hunkId).then(() => {
      useEditorStore.getState().markTabDirty(tab.id, false);
      void loadRef.current();
      void useGitStore.getState().refreshStatus(repo);
    }).catch((reason) => setError(asAppError(reason).message));
  }, [repo, tab.id, tab.path]);

  const buildSelectionGutter = useCallback((nextDiff: FileDiff, readOnly: boolean): Extension => {
    if (readOnly) return [];
    // The keyboard shortcuts reuse the gutter's own store/API paths so staging
    // and rollback behave identically whether triggered by mouse or keyboard.
    return [
      commitCheckboxGutter({
        diff: nextDiff,
        getSelection: () => useGitStore.getState().selectionMap[tab.path] ?? { kind: "full" },
        onToggleLine: (index) => {
          useGitStore.getState().toggleLine(tab.path, nextDiff, index);
          editor.current?.dispatch({ effects: refreshCommitGutterEffect.of(undefined) });
        },
        onToggleHunk: toggleHunk,
        onRollbackHunk: rollbackHunk,
      }),
      hunkKeymap({ diff: nextDiff, onToggleHunk: toggleHunk, onRollbackHunk: rollbackHunk }),
    ];
  }, [repo, tab.id, tab.path, toggleHunk, rollbackHunk]);

  const readOnly = historical || Boolean(diff?.isReadOnly);
  const textualDiff = diff?.kind === "text" ? diff : null;
  const chunkCount = textualDiff?.hunks.length ?? 0;

  /**
   * One span per change chunk, in working-tree line numbers. Recomputed only
   * when the diff changes — never per scroll frame — which keeps the ruler and
   * the hunk shortcuts on the same cheap projection.
   */
  const chunkSpans = useMemo<ChunkLineSpan[]>(
    () => (textualDiff ? buildChunkSpans(textualDiff, textualDiff.modifiedContent?.split("\n").length ?? 1) : []),
    [textualDiff],
  );

  /**
   * Ruler geometry, recomputed when the diff or the mounted view changes and on
   * the editor's own measure signals — a couple of `lineBlockAt` lookups per
   * chunk, not a document scan, and never on a scroll handler.
   */
  const refreshRuler = useCallback(() => {
    const target = mode === "side" ? merge.current?.b ?? null : editor.current;
    if (!target || chunkSpans.length === 0) { setRulerMarks([]); return; }
    // Reading block tops forces layout, so ask CodeMirror to do it in its own
    // measure phase instead of during a React effect.
    target.requestMeasure({
      key: "diff-overview-ruler",
      read: (view) => measureRulerMarks(view, chunkSpans),
      write: (marks) => setRulerMarks(marks),
    });
  }, [chunkSpans, mode]);

  useEffect(() => { refreshRuler(); }, [refreshRuler, viewVersion]);

  /**
   * The ruler is a sibling of the scroll port, not a descendant, so a wheel
   * over it has nowhere to go and the diff silently refuses to scroll there.
   * Forwarding it keeps the rail usable as a place to put the pointer. The
   * listener is attached natively because React's delegated `onWheel` is
   * passive, which would make `preventDefault` a no-op and let the gesture
   * bubble on to the surrounding pane.
   */
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const onWheel = (event: WheelEvent) => {
      const port = mode === "side" ? merge.current?.dom ?? null : editor.current?.scrollDOM ?? null;
      if (!port) return;
      port.scrollTop += event.deltaY;
      event.preventDefault();
    };
    rail.addEventListener("wheel", onWheel, { passive: false });
    return () => rail.removeEventListener("wheel", onWheel);
  }, [mode, chunkCount]);

  /**
   * Jumps the working-tree side to a chunk. Positions come from the already
   * loaded `FileDiff` hunks rather than the merge package's own chunk list,
   * because Rust groups changes within three context lines into one hunk while
   * `@codemirror/merge` keeps them apart — the FileDiff hunks are the ones the
   * commit gutter can stage, so the counter, the ruler and the shortcuts all
   * share that one numbering.
   */
  const goToChunk = useCallback((index: number) => {
    const target = mode === "side" ? merge.current?.b ?? null : editor.current;
    if (!target) return;
    const span = chunkSpans[index];
    if (!span) return;
    const doc = target.state.doc;
    const from = doc.line(Math.min(doc.lines, span.startLine)).from;
    const to = doc.line(Math.min(doc.lines, span.startLine + span.lineCount - 1)).to;
    target.dispatch({
      selection: EditorSelection.range(to, from),
      effects: EditorView.scrollIntoView(from, { y: "center" }),
      userEvent: "select.byChunk",
    });
    target.focus();
    setCurrentChunk(index);
  }, [chunkSpans, mode]);

  /** Keeps the highlighted ruler mark and the `Change X/N` readout in sync with the cursor. */
  const syncCurrentChunk = useCallback(() => {
    if (chunkSpans.length === 0) return;
    const target = mode === "side" ? merge.current?.b ?? null : editor.current;
    if (!target) return;
    const line = target.state.doc.lineAt(target.state.selection.main.head).number;
    const span = resolveChunkSpanAtLine(chunkSpans, line);
    if (span) setCurrentChunk((current) => current === span.index ? current : span.index);
  }, [chunkSpans, mode]);

  useEffect(() => {
    syncCurrentChunk();
  }, [syncCurrentChunk, viewVersion]);

  // Clamp the highlight when the chunk list shrinks under the cursor.
  useEffect(() => {
    if (chunkCount === 0) { setCurrentChunk(0); return; }
    setCurrentChunk((current) => Math.min(current, chunkCount - 1));
  }, [chunkCount]);

  useEffect(() => setNarrowHintDismissed(false), [mode, tab.id]);

  // Width tracking hangs off the component root, which is mounted for every
  // diff kind and every loading state, so the observer never needs re-attaching
  // when the inner body swaps between editor, binary card and skeleton.
  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? element.clientWidth;
      setNarrow(width > 0 && width < NARROW_DIFF_WIDTH);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Re-measure when the pane is resized: line wrapping and the merge view's
  // alignment spacers both change block heights, so the ruler must follow.
  const refreshRulerRef = useRef(refreshRuler);
  refreshRulerRef.current = refreshRuler;
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(() => refreshRulerRef.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewVersion]);

  // Rendered into the hunk action tooltips so the shortcuts are discoverable on
  // both macOS (⌥↩ / ⇧⌥⌫) and Windows/Linux (Alt+Enter / Shift+Alt+Backspace).
  const altEnterLabel = formatShortcut("Alt+Enter");
  const altRollbackLabel = formatShortcut("Shift+Alt+Backspace");

  // The editor's update listener is created once per mounted view, so it reads
  // the latest chunk projection through a ref instead of being re-registered.
  const syncCurrentChunkRef = useRef(syncCurrentChunk);
  syncCurrentChunkRef.current = syncCurrentChunk;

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
        // Cheap: a single line lookup, only on cursor moves and edits, so the
        // ruler highlight tracks the caret without a per-frame scroll handler.
        if (event.selectionSet || event.docChanged) syncCurrentChunkRef.current();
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
          ...editorDefaultKeymap, ...historyKeymap, ...searchKeymap,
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
  return <div ref={bodyRef} className="flex h-full min-h-0 flex-col bg-editor">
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
      <span className="mx-1.5 h-4 divider-v" aria-hidden="true" />
      <IconButton label="Previous Change (Shift+F7)" size="sm" onClick={() => { if (editor.current) goToPreviousChunk(editor.current); syncCurrentChunk(); }}><ArrowUp size={14} /></IconButton>
      <IconButton label="Next Change (F7)" size="sm" onClick={() => { if (editor.current) goToNextChunk(editor.current); syncCurrentChunk(); }}><ArrowDown size={14} /></IconButton>
      {chunkCount > 0 && <span
        className={`tabular ml-1.5 shrink-0 rounded border border-line bg-editor px-1.5 py-0.5 font-mono text-[11px] leading-none ${readOnly ? "text-muted" : "text-secondary"}`}
        title={`Change ${currentChunk + 1} of ${chunkCount}`}
        aria-live="polite"
      >
        Change {currentChunk + 1}/{chunkCount}
      </span>}
      <div className="ml-auto flex items-center gap-1">
        {!historical && chunkCount > 0 && !readOnly && <>
          <IconButton
            label={`Include Change ${currentChunk + 1} in Commit (${altEnterLabel})`}
            size="sm"
            onClick={() => { const span = chunkSpans[currentChunk]; if (span) toggleHunk(span.hunk.id); }}
          >
            <SquareCheck size={14} />
          </IconButton>
          <IconButton
            label={`Rollback Change ${currentChunk + 1} (${altRollbackLabel})`}
            size="sm"
            onClick={() => { const span = chunkSpans[currentChunk]; if (span) rollbackHunk(span.hunk.id); }}
            className="text-warning hover:text-warning"
          >
            <Undo2 size={14} />
          </IconButton>
          <span className="mx-1.5 h-4 divider-v" aria-hidden="true" />
        </>}
        {!historical && <IconButton label="Open Source" size="sm" onClick={() => useEditorStore.getState().openSource(tab.path)}><FileCode size={14} /></IconButton>}
        {!historical && <IconButton label="Rollback File" size="sm" onClick={() => void rollbackFile()} className="text-warning hover:text-warning"><RotateCcw size={14} /></IconButton>}
      </div>
    </div>
    {error && <div role="alert" className="shrink-0 border-b border-danger/30 bg-danger/10 px-4 py-3 text-ui text-danger">{error}</div>}
    {!error && narrow && mode === "side" && textualDiff && !narrowHintDismissed && <div
      className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-1.5 text-xs text-secondary"
      role="status"
    >
      <Info size={13} aria-hidden="true" className="shrink-0 text-accent-text" />
      <span className="min-w-0 flex-1 leading-snug">
        This pane is narrow for two columns. Unified view fits more text per line.
      </span>
      <Button variant="secondary" size="xs" onClick={() => { setMode("unified"); setNarrowHintDismissed(true); }}>
        Switch to Unified
      </Button>
      <button
        type="button"
        aria-label="Dismiss narrow layout hint"
        onClick={() => setNarrowHintDismissed(true)}
        className="hit-target flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-colors duration-[var(--motion-fast)] hover:bg-hover hover:text-primary"
      >
        <X size={12} />
      </button>
    </div>}
    {!error && diff?.kind !== "text" && diff && <div className="min-h-0 flex-1"><BinaryDiffCard diff={diff} /></div>}
    {!error && diff?.kind === "text" && <div className="flex min-h-0 flex-1">
      <div ref={host} className="min-w-0 flex-1 overflow-hidden select-text" />
      {chunkCount > 0 && <div
        ref={railRef}
        className="relative w-3 shrink-0 border-l border-line/40 bg-editor"
        role="group"
        aria-label={`Change overview, ${chunkCount} change${chunkCount === 1 ? "" : "s"}`}
      >
        <div className="absolute inset-y-2 left-1/2 w-[2px] -translate-x-1/2 rounded-full bg-line/50" aria-hidden="true" />
        {/* Marks fill the rail edge-to-edge so their offsets map 1:1 onto the
            scroll height, and stay inside the rail so they never reach into the
            editor: text selection and the scrollbar are untouched, and wheel
            gestures over the rail are forwarded to the diff (see above). */}
        <div className="absolute inset-0">
          {rulerMarks.map((mark) => {
            const active = mark.index === currentChunk;
            return <button
              key={mark.hunk.id}
              type="button"
              aria-label={`Change ${mark.index + 1} of ${chunkCount}, line ${chunkSpans[mark.index]?.startLine ?? 1}`}
              aria-current={active ? "true" : undefined}
              title={`Change ${mark.index + 1}/${chunkCount} · line ${chunkSpans[mark.index]?.startLine ?? 1}`}
              onClick={() => goToChunk(mark.index)}
              className="absolute inset-x-0 cursor-pointer"
              style={{
                top: `${mark.top * 100}%`,
                height: `max(${mark.height * 100}%, ${RULER_MARK_MIN_HEIGHT}px)`,
              }}
            >
              <span
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[width,opacity] duration-[var(--motion-fast)]"
                aria-hidden="true"
                style={{
                  width: active ? 3 : 2,
                  height: "100%",
                  minHeight: RULER_MARK_MIN_HEIGHT,
                  background: active ? "var(--accent)" : chunkTone(mark.hunk),
                  opacity: active ? 1 : 0.75,
                }}
              />
            </button>;
          })}
        </div>
      </div>}
    </div>}
    {!error && !diff && <div className="flex-1 space-y-3 p-5" aria-busy="true" aria-label="Loading diff">
      <div className="h-4 w-2/5 animate-pulse rounded bg-hover" />
      <div className="h-4 w-4/5 animate-pulse rounded bg-hover opacity-70" />
      <div className="h-4 w-3/5 animate-pulse rounded bg-hover opacity-50" />
      <div className="mt-6 h-4 w-3/4 animate-pulse rounded bg-hover opacity-60" />
      <div className="h-4 w-1/2 animate-pulse rounded bg-hover opacity-40" />
    </div>}
  </div>;
}
