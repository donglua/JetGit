import type { Extension } from "@codemirror/state";
import { gutter, GutterMarker } from "@codemirror/view";
import type { BlameRowMeta } from "../../utils/blameFormat";

/** CodeMirror gutter marker for per-line git blame annotations. */
export class BlameMarker extends GutterMarker {
  constructor(
    private meta: BlameRowMeta,
    private onSelectCommit: (hash: string) => void,
  ) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return (
      other instanceof BlameMarker &&
      this.meta.line.hash === other.meta.line.hash &&
      this.meta.line.isUncommitted === other.meta.line.isUncommitted &&
      this.meta.ageBucket === other.meta.ageBucket &&
      this.meta.isGroupStart === other.meta.isGroupStart &&
      this.meta.label === other.meta.label &&
      this.meta.tooltip === other.meta.tooltip
    );
  }

  override toDOM() {
    const el = document.createElement("div");
    el.className = `cm-blame-cell cm-blame-age-${this.meta.ageBucket}${this.meta.line.isUncommitted ? "" : " cm-blame-clickable"}`;
    el.title = this.meta.tooltip;
    el.textContent = this.meta.isGroupStart ? this.meta.label : "";
    if (!this.meta.line.isUncommitted) {
      el.onclick = (event) => {
        event.stopPropagation();
        this.onSelectCommit(this.meta.line.hash);
      };
    }
    return el;
  }
}

export function blameGutter(
  meta: Map<number, BlameRowMeta>,
  onSelectCommit: (hash: string) => void,
): Extension {
  return gutter({
    class: "cm-blameGutter",
    lineMarker: (view, line) => {
      const info = meta.get(view.state.doc.lineAt(line.from).number);
      return info ? new BlameMarker(info, onSelectCommit) : null;
    },
    lineMarkerChange: (update) => update.docChanged,
  });
}
