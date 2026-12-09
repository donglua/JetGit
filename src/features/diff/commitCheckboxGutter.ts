import { gutter, GutterMarker, keymap, type EditorView } from "@codemirror/view";
import { StateEffect, type Extension } from "@codemirror/state";
import type { DiffHunk, FileDiff } from "../../types/ipc";
import type { FileSelectionState } from "../../utils/diffSelection";

interface GutterOptions {
  diff: FileDiff;
  getSelection: () => FileSelectionState;
  onToggleLine: (lineIndex: number) => void;
  onToggleHunk: (hunkId: number) => void;
  onRollbackHunk: (hunkId: number) => void;
}

export interface CommitGutterLineInfo {
  lineIndex: number;
  hunkId: number;
  hunkStart: boolean;
  hunkChangedIndices: number[];
}

export interface CommitGutterVisualState {
  checked: boolean;
  indeterminate: boolean;
}

export interface CommitMarkerProps {
  lineIndex: number;
  hunkId: number;
  hunkStart: boolean;
  checked: boolean;
  indeterminate: boolean;
  onToggleLine?: (lineIndex: number) => void;
  onToggleHunk?: (hunkId: number) => void;
  onRollbackHunk?: (hunkId: number) => void;
}

/** Dispatched on diff editor views when commit line/hunk selection changes. */
export const refreshCommitGutterEffect = StateEffect.define<void>();

/** A change chunk mapped onto the working-tree document's line numbering. */
export interface ChunkLineSpan {
  hunk: DiffHunk;
  index: number;
  startLine: number;
  lineCount: number;
}

/**
 * Maps every displayed chunk onto the working-tree document so the overview
 * ruler and the hunk shortcuts agree on one span per chunk.
 *
 * The span covers the *changed* lines only, not the three context lines a hunk
 * carries on each side: context lines are unchanged text, and including them
 * would make ruler marks far taller than the code they point at. A hunk whose
 * changes are all deletions has no new-side lines of its own, so it gets a
 * single-line footprint at its insertion point — otherwise it could never be
 * targeted at all.
 */
export function buildChunkSpans(diff: FileDiff, totalLines: number): ChunkLineSpan[] {
  const limit = Math.max(1, totalLines);
  return diff.hunks.map((hunk, index) => {
    const changedNewLines = hunk.lines
      .filter((line) => line.tag !== "equal" && line.newLine !== null)
      .map((line) => line.newLine as number);
    const first = changedNewLines.length > 0 ? Math.min(...changedNewLines) : hunk.newStart;
    const last = changedNewLines.length > 0 ? Math.max(...changedNewLines) : hunk.newStart;
    const startLine = Math.min(limit, Math.max(1, first));
    return {
      hunk,
      index,
      startLine,
      lineCount: Math.max(1, Math.min(last - first + 1, limit - startLine + 1)),
    };
  });
}

/**
 * Resolves the chunk a 1-based working-tree line belongs to, falling back to
 * the next chunk below the line and then to the last chunk, so `Alt+Enter`
 * always has a target even between changes.
 */
export function resolveChunkSpanAtLine(spans: readonly ChunkLineSpan[], lineNumber: number): ChunkLineSpan | null {
  if (spans.length === 0) return null;
  let next: ChunkLineSpan | null = null;
  for (const span of spans) {
    if (lineNumber >= span.startLine && lineNumber < span.startLine + span.lineCount) return span;
    if (!next && span.startLine > lineNumber) next = span;
  }
  return next ?? spans[spans.length - 1];
}

/** Resolves the chunk that owns the editor's cursor (the "current" chunk). */
export function resolveCurrentChunkSpan(
  view: EditorView,
  diff: FileDiff,
  spans?: readonly ChunkLineSpan[],
): ChunkLineSpan | null {
  const doc = view.state.doc;
  const lineNumber = doc.lineAt(view.state.selection.main.head).number;
  return resolveChunkSpanAtLine(spans ?? buildChunkSpans(diff, doc.lines), lineNumber);
}

export interface HunkKeymapOptions {
  diff: FileDiff;
  onToggleHunk: (hunkId: number) => void;
  onRollbackHunk: (hunkId: number) => void;
}

/**
 * Keyboard access to the chunk under the cursor, installed only on the editable
 * working-tree side (read-only diffs never get this extension). Both chords are
 * free in every keymap the diff editor installs: `Alt-Enter` is unbound
 * (`defaultKeymap` only claims `Mod-Enter`), and the macOS group-delete chords
 * claim `Alt-Backspace` / `Alt-Delete` but not their Shift variants.
 */
export function hunkKeymap(options: HunkKeymapOptions): Extension {
  const run = (act: (hunkId: number) => void) => (view: EditorView) => {
    const span = resolveCurrentChunkSpan(view, options.diff);
    if (!span) return false;
    act(span.hunk.id);
    return true;
  };
  return keymap.of([
    { key: "Alt-Enter", preventDefault: true, run: run(options.onToggleHunk) },
    { key: "Shift-Alt-Backspace", preventDefault: true, run: run(options.onRollbackHunk) },
  ]);
}

/** Precomputes an O(1) new-line-number lookup index for diff commit checkboxes. */
export function buildCommitGutterIndex(diff: FileDiff): Map<number, CommitGutterLineInfo> {
  const byNewLine = new Map<number, CommitGutterLineInfo>();
  for (const hunk of diff.hunks) {
    const first = hunk.lines.find((line) => line.newLine !== null && line.tag !== "equal")?.newLine;
    const hunkChangedIndices: number[] = [];
    for (const line of hunk.lines) {
      if (line.tag !== "equal") hunkChangedIndices.push(line.lineIndex);
    }
    for (const line of hunk.lines) {
      if (line.newLine !== null && line.tag !== "equal") {
        byNewLine.set(line.newLine, {
          lineIndex: line.lineIndex,
          hunkId: hunk.id,
          hunkStart: line.newLine === first,
          hunkChangedIndices,
        });
      }
    }
  }
  return byNewLine;
}

/** Computes checkbox checked/indeterminate visual state using Set lookups. */
export function resolveMarkerVisualState(
  info: CommitGutterLineInfo,
  selection: FileSelectionState,
  selectedSet?: Set<number>,
): CommitGutterVisualState {
  if (!info.hunkStart) {
    if (selection.kind === "full") return { checked: true, indeterminate: false };
    if (selection.kind === "none") return { checked: false, indeterminate: false };
    const selected = selectedSet ?? new Set(selection.selectedLineIndices);
    return { checked: selected.has(info.lineIndex), indeterminate: false };
  }
  const total = info.hunkChangedIndices.length;
  if (total === 0) return { checked: false, indeterminate: false };
  if (selection.kind === "full") return { checked: true, indeterminate: false };
  if (selection.kind === "none") return { checked: false, indeterminate: false };
  const selected = selectedSet ?? new Set(selection.selectedLineIndices);
  let count = 0;
  for (const index of info.hunkChangedIndices) {
    if (selected.has(index)) count += 1;
  }
  return { checked: count === total, indeterminate: count > 0 && count < total };
}

function checkbox(checked: boolean, indeterminate: boolean, label: string, onClick: () => void) {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.indeterminate = indeterminate;
  input.title = label;
  input.setAttribute("aria-label", label);
  input.style.margin = "0";
  input.style.width = "12px";
  input.style.height = "12px";
  input.style.accentColor = "var(--accent)";
  input.onclick = (event) => {
    event.stopPropagation();
    onClick();
  };
  return input;
}

/** CodeMirror gutter marker for per-hunk and per-line commit selection checkboxes. */
export class CommitMarker extends GutterMarker {
  readonly lineIndex: number;
  readonly hunkId: number;
  readonly hunkStart: boolean;
  readonly checked: boolean;
  readonly indeterminate: boolean;
  private readonly onToggleLine?: (lineIndex: number) => void;
  private readonly onToggleHunk?: (hunkId: number) => void;
  private readonly onRollbackHunk?: (hunkId: number) => void;

  constructor(props: CommitMarkerProps) {
    super();
    this.lineIndex = props.lineIndex;
    this.hunkId = props.hunkId;
    this.hunkStart = props.hunkStart;
    this.checked = props.checked;
    this.indeterminate = props.indeterminate;
    this.onToggleLine = props.onToggleLine;
    this.onToggleHunk = props.onToggleHunk;
    this.onRollbackHunk = props.onRollbackHunk;
  }

  override eq(other: GutterMarker): boolean {
    return (
      other instanceof CommitMarker &&
      this.lineIndex === other.lineIndex &&
      this.hunkId === other.hunkId &&
      this.hunkStart === other.hunkStart &&
      this.checked === other.checked &&
      this.indeterminate === other.indeterminate
    );
  }

  override toDOM() {
    const container = document.createElement("span");
    container.style.display = "inline-flex";
    container.style.alignItems = "center";
    container.style.gap = "2px";
    if (this.hunkStart) {
      container.appendChild(
        checkbox(this.checked, this.indeterminate, "Include hunk in commit", () =>
          this.onToggleHunk?.(this.hunkId),
        ),
      );
      const rollback = document.createElement("button");
      rollback.textContent = "↩";
      rollback.title = "Rollback hunk";
      rollback.setAttribute("aria-label", "Rollback hunk");
      rollback.style.color = "var(--text-muted)";
      rollback.style.padding = "0 2px";
      rollback.style.borderRadius = "3px";
      rollback.onclick = (event) => {
        event.stopPropagation();
        this.onRollbackHunk?.(this.hunkId);
      };
      container.appendChild(rollback);
    } else {
      container.appendChild(
        checkbox(this.checked, false, "Include line in commit", () =>
          this.onToggleLine?.(this.lineIndex),
        ),
      );
    }
    return container;
  }
}

export function commitCheckboxGutter(options: GutterOptions): Extension {
  const byNewLine = buildCommitGutterIndex(options.diff);
  let cachedSelection: FileSelectionState | undefined;
  let cachedSelectedSet: Set<number> | undefined;
  const getCachedSelectedSet = (selection: FileSelectionState): Set<number> | undefined => {
    if (selection.kind !== "partial") return undefined;
    if (selection !== cachedSelection) {
      cachedSelection = selection;
      cachedSelectedSet = new Set(selection.selectedLineIndices);
    }
    return cachedSelectedSet;
  };

  return gutter({
    class: "cm-commitCheckboxGutter",
    lineMarker: (view, line) => {
      const info = byNewLine.get(view.state.doc.lineAt(line.from).number);
      if (!info) return null;
      const selection = options.getSelection();
      const { checked, indeterminate } = resolveMarkerVisualState(
        info,
        selection,
        getCachedSelectedSet(selection),
      );
      return new CommitMarker({
        lineIndex: info.lineIndex,
        hunkId: info.hunkId,
        hunkStart: info.hunkStart,
        checked,
        indeterminate,
        onToggleLine: options.onToggleLine,
        onToggleHunk: options.onToggleHunk,
        onRollbackHunk: options.onRollbackHunk,
      });
    },
    lineMarkerChange: (update) =>
      update.docChanged ||
      update.transactions.some((tr) => tr.effects.some((effect) => effect.is(refreshCommitGutterEffect))),
  });
}
