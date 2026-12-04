import { gutter, GutterMarker } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import type { FileDiff } from "../../types/ipc";
import type { FileSelectionState } from "../../utils/diffSelection";

interface GutterOptions {
  diff: FileDiff;
  getSelection: () => FileSelectionState;
  onToggleLine: (lineIndex: number) => void;
  onToggleHunk: (hunkId: number) => void;
  onRollbackHunk: (hunkId: number) => void;
}

function checkbox(checked: boolean, indeterminate: boolean, label: string, onClick: () => void) {
  const input = document.createElement("input");
  input.type = "checkbox"; input.checked = checked; input.indeterminate = indeterminate;
  input.title = label; input.setAttribute("aria-label", label); input.style.margin = "0"; input.style.width = "12px"; input.style.height = "12px"; input.style.accentColor = "var(--accent)";
  input.onclick = (event) => { event.stopPropagation(); onClick(); };
  return input;
}

export function commitCheckboxGutter(options: GutterOptions): Extension {
  const byNewLine = new Map<number, { lineIndex: number; hunkId: number; hunkStart: boolean }>();
  for (const hunk of options.diff.hunks) {
    const first = hunk.lines.find((line) => line.newLine !== null)?.newLine;
    for (const line of hunk.lines) if (line.newLine !== null && line.tag !== "equal") {
      byNewLine.set(line.newLine, { lineIndex: line.lineIndex, hunkId: hunk.id, hunkStart: line.newLine === first });
    }
  }
  class CommitMarker extends GutterMarker {
    constructor(private info: { lineIndex: number; hunkId: number; hunkStart: boolean }) { super(); }
    override toDOM() {
      const container = document.createElement("span");
      container.style.display = "inline-flex"; container.style.alignItems = "center"; container.style.gap = "2px";
      const selection = options.getSelection();
      const selected = selection.kind === "full" || (selection.kind === "partial" && selection.selectedLineIndices.includes(this.info.lineIndex));
      if (this.info.hunkStart) {
        const hunk = options.diff.hunks.find((item) => item.id === this.info.hunkId)!;
        const indices = hunk.lines.filter((line) => line.tag !== "equal").map((line) => line.lineIndex);
        const count = indices.filter((index) => selection.kind === "full" || (selection.kind === "partial" && selection.selectedLineIndices.includes(index))).length;
        container.appendChild(checkbox(count === indices.length, count > 0 && count < indices.length, "Include hunk in commit", () => options.onToggleHunk(this.info.hunkId)));
        const rollback = document.createElement("button");
        rollback.textContent = "↩"; rollback.title = "Rollback hunk"; rollback.setAttribute("aria-label", "Rollback hunk"); rollback.style.color = "var(--text-muted)"; rollback.style.padding = "0 2px"; rollback.style.borderRadius = "3px";
        rollback.onclick = (event) => { event.stopPropagation(); options.onRollbackHunk(this.info.hunkId); };
        container.appendChild(rollback);
      } else {
        container.appendChild(checkbox(selected, false, "Include line in commit", () => options.onToggleLine(this.info.lineIndex)));
      }
      return container;
    }
  }
  return gutter({
    class: "cm-commitCheckboxGutter",
    lineMarker: (_view, line) => {
      const info = byNewLine.get(_view.state.doc.lineAt(line.from).number);
      return info ? new CommitMarker(info) : null;
    },
    lineMarkerChange: () => true,
  });
}
