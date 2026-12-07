import { gutter, GutterMarker } from "@codemirror/view";
import { StateEffect, type Extension } from "@codemirror/state";
import type { FileDiff } from "../../types/ipc";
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
