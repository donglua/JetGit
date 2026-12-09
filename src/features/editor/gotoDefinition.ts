import { StateEffect, StateField } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  showTooltip,
  ViewPlugin,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from "@codemirror/view";
import { api } from "../../api/tauri";
import type { SymbolLocation } from "../../types/ipc";
import { DefinitionQueryCache } from "../../utils/definitionCache";
import { isMacPlatform } from "../../utils/platform";
import { wordAtLineOffset } from "../../utils/symbolNavigation";
import { symbolKindLabel } from "../../utils/symbolNavigation";

export interface DefinitionPickerRequest {
  symbol: string;
  candidates: SymbolLocation[];
  /** Viewport rect of the clicked symbol, used to anchor the candidate list. */
  anchor: { left: number; top: number; bottom: number };
}

export interface GotoDefinitionOptions {
  /** Repository that owns the file being edited. */
  repoPath: string;
  /** Returns the repository-relative path of the current editor. */
  getCurrentFile: () => string | null;
  /** Returns whether the owning editor tab is currently active. */
  isActive?: () => boolean;
  /** Jumps to a unique definition, possibly opening another tab. */
  onNavigate: (location: SymbolLocation) => void;
  /** Shows the candidate list when a symbol has several definitions. */
  onShowCandidates: (request: DefinitionPickerRequest) => void;
  /** Called when nothing matched, so the UI can explain the miss. */
  onNotFound?: (symbol: string) => void;
  /** Shared cache, so hover and click never query the backend twice. */
  cache?: DefinitionQueryCache;
}

/** Matches the click the way the platform's primary modifier works elsewhere. */
function hasPrimaryModifier(event: MouseEvent | KeyboardEvent, isMac: boolean): boolean {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

const setHoverLinkEffect = StateEffect.define<{ from: number; to: number } | null>();
const setHoverPreviewEffect = StateEffect.define<Tooltip | null>();

const hoverLinkMark = Decoration.mark({ class: "cm-goto-def-link" });

const hoverLinkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    if (transaction.docChanged) return Decoration.none;
    for (const effect of transaction.effects) {
      if (!effect.is(setHoverLinkEffect)) continue;
      const range = effect.value;
      return range && range.from < range.to
        ? Decoration.set([hoverLinkMark.range(range.from, range.to)])
        : Decoration.none;
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Builds the hover preview with `textContent` throughout: signatures contain
 * generics, arrows and JSX that would be mangled (or injected) as HTML.
 */
function buildPreviewDom(symbol: string, candidates: SymbolLocation[]): HTMLElement {
  const root = document.createElement("div");
  root.className = "cm-goto-def-preview";

  const primary = candidates[0]!;
  const badge = document.createElement("span");
  badge.className = "cm-goto-def-kind";
  badge.textContent = symbolKindLabel(primary.kind);

  const signature = document.createElement("code");
  signature.className = "cm-goto-def-signature";
  signature.textContent = primary.preview || symbol;

  const head = document.createElement("div");
  head.className = "cm-goto-def-preview-head";
  head.append(badge, signature);

  const meta = document.createElement("div");
  meta.className = "cm-goto-def-preview-meta";
  const location = document.createElement("span");
  location.className = "cm-goto-def-preview-path";
  location.textContent = `${primary.filePath}:${primary.line + 1}`;
  meta.append(location);

  if (candidates.length > 1) {
    const more = document.createElement("span");
    more.className = "cm-goto-def-preview-more";
    more.textContent = `+${candidates.length - 1} more — click to choose`;
    meta.append(more);
  }

  root.append(head, meta);
  return root;
}

const hoverPreviewField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, transaction) {
    if (transaction.docChanged) return null;
    for (const effect of transaction.effects) {
      if (effect.is(setHoverPreviewEffect)) return effect.value;
    }
    return tooltip;
  },
  provide: (field) => showTooltip.from(field),
});

const gotoDefinitionTheme = EditorView.baseTheme({
  ".cm-goto-def-link": {
    textDecoration: "underline",
    textUnderlineOffset: "3px",
    color: "var(--accent-text)",
    cursor: "pointer",
  },
  ".cm-tooltip.cm-tooltip-hover:has(.cm-goto-def-preview)": {
    border: "none",
    backgroundColor: "transparent",
    boxShadow: "none",
  },
  ".cm-goto-def-preview": {
    maxWidth: "520px",
    padding: "6px 10px",
    borderRadius: "6px",
    border: "1px solid var(--border-strong)",
    backgroundColor: "var(--surface-overlay)",
    color: "var(--text-primary)",
    boxShadow: "var(--elevation-overlay)",
    fontSize: "12px",
    lineHeight: "1.45",
    // A pointer-transparent panel never steals the hover it describes.
    pointerEvents: "none",
  },
  ".cm-goto-def-preview-head": {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    overflow: "hidden",
  },
  ".cm-goto-def-kind": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "16px",
    flexShrink: "0",
    borderRadius: "3px",
    backgroundColor: "var(--surface-hover)",
    color: "var(--accent-text)",
    fontFamily: "var(--font-mono)",
    fontSize: "10px",
    fontWeight: "600",
  },
  ".cm-goto-def-signature": {
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    color: "var(--text-primary)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  ".cm-goto-def-preview-meta": {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    marginTop: "4px",
    paddingLeft: "24px",
    fontFamily: "var(--font-mono)",
    fontSize: "11px",
    color: "var(--text-muted)",
  },
  ".cm-goto-def-preview-path": {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ".cm-goto-def-preview-more": { flexShrink: "0", color: "var(--accent-text)" },
});

/**
 * `Cmd`-click (or `Ctrl`-click) navigation backed by the tree-sitter index.
 *
 * The same query feeds both the hover preview and the jump, and the two share
 * one cache entry, so pressing the modifier to peek at a signature and then
 * clicking through it costs a single backend round trip.
 */
export function createGotoDefinitionExtension(options: GotoDefinitionOptions): Extension {
  const isMac = isMacPlatform();
  const cache = options.cache ?? new DefinitionQueryCache();
  // Queries already in flight, so a hover that is still resolving can be joined
  // by the click instead of racing it with a duplicate call.
  const inflight = new Map<string, Promise<SymbolLocation[]>>();
  let latestClick = 0;
  let cancelHover: (() => void) | null = null;
  let destroyed = false;

  const query = (symbol: string, currentFile: string | null): Promise<SymbolLocation[]> => {
    const cached = cache.get(symbol, currentFile);
    if (cached) return Promise.resolve(cached);

    const requestEpoch = cache.epoch;
    const key = `${requestEpoch}::${currentFile ?? ""}::${symbol}`;
    const pending = inflight.get(key);
    if (pending) return pending;

    const request = api
      .gotoDefinition(options.repoPath, symbol, currentFile)
      .then((results) => {
        cache.set(symbol, currentFile, results, Date.now(), requestEpoch);
        return results;
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, request);
    return request;
  };

  const hoverPlugin = ViewPlugin.fromClass(
    class {
      private pointer: { x: number; y: number } | null = null;
      private activeWord: { from: number; to: number } | null = null;
      private timer: number | null = null;
      private generation = 0;
      private readonly onKeyDown: (event: KeyboardEvent) => void;
      private readonly onKeyUp: (event: KeyboardEvent) => void;
      private readonly onBlur: () => void;

      constructor(private readonly view: EditorView) {
        cancelHover = () => this.clear();

        // Pressing the modifier while already hovering must reveal the preview
        // without requiring the mouse to move.
        this.onKeyDown = (event) => {
          if (this.pointer && hasPrimaryModifier(event, isMac)) {
            this.reveal(this.pointer.x, this.pointer.y, true);
          }
        };
        this.onKeyUp = (event) => {
          if (event.key === "Meta" || event.key === "Control") this.clear();
        };
        this.onBlur = () => this.clear();

        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
        window.addEventListener("blur", this.onBlur);
      }

      update(update: ViewUpdate) {
        // Dispatching from a plugin's `update` is forbidden, so the bookkeeping
        // is reset locally and the two state fields clear the highlight and
        // preview themselves: both already drop their value on `docChanged`.
        if (update.docChanged) this.forget();
      }

      move(event: MouseEvent) {
        this.pointer = { x: event.clientX, y: event.clientY };
        this.reveal(event.clientX, event.clientY, hasPrimaryModifier(event, isMac));
      }

      leave() {
        this.pointer = null;
        this.clear();
      }

      private reveal(x: number, y: number, modifierPressed: boolean) {
        if (!modifierPressed) {
          this.clear();
          return;
        }
        // Precise lookup ensures hovering empty space past line end never snaps
        // to the trailing identifier on that line.
        const pos = this.view.posAtCoords({ x, y });
        const word = pos === null ? null : this.wordAt(pos);
        if (this.activeWord && word && this.activeWord.from === word.from && this.activeWord.to === word.to) {
          return;
        }

        this.reset();
        this.activeWord = word ? { from: word.from, to: word.to } : null;
        if (!word) {
          this.view.dispatch({
            effects: [setHoverLinkEffect.of(null), setHoverPreviewEffect.of(null)],
          });
          return;
        }

        const generation = this.generation;
        const currentFile = options.getCurrentFile();
        const showMatch = (results: SymbolLocation[]) => {
          if (generation !== this.generation || destroyed) return;
          if (results.length === 0) {
            this.view.dispatch({
              effects: [setHoverLinkEffect.of(null), setHoverPreviewEffect.of(null)],
            });
            return;
          }
          this.view.dispatch({
            effects: [
              setHoverLinkEffect.of({ from: word.from, to: word.to }),
              setHoverPreviewEffect.of({
                pos: word.from,
                end: word.to,
                above: true,
                arrow: false,
                create: () => ({
                  dom: buildPreviewDom(word.text, results),
                  offset: { x: 0, y: 6 },
                }),
              }),
            ],
          });
        };

        const cached = cache.get(word.text, currentFile);
        if (cached) {
          showMatch(cached);
          return;
        }

        this.view.dispatch({
          effects: [setHoverLinkEffect.of(null), setHoverPreviewEffect.of(null)],
        });

        // A short delay keeps fast mouse sweeps from firing a query per token.
        this.timer = window.setTimeout(() => {
          this.timer = null;
          void query(word.text, currentFile)
            .then(showMatch)
            .catch(() => {
              // The preview is an enhancement; a failed lookup stays silent.
            });
        }, 150);
      }

      private wordAt(pos: number) {
        const line = this.view.state.doc.lineAt(pos);
        return wordAtLineOffset(line.text, pos - line.from, line.from);
      }

      private reset() {
        this.generation += 1;
        if (this.timer !== null) {
          window.clearTimeout(this.timer);
          this.timer = null;
        }
      }

      /** Drops local bookkeeping without dispatching, for use inside `update`. */
      private forget() {
        this.reset();
        this.activeWord = null;
      }

      clear() {
        const hadHighlight = this.activeWord !== null;
        const hadPreview = this.view.state.field(hoverPreviewField, false) !== null;
        this.reset();
        this.activeWord = null;
        if (!hadHighlight && !hadPreview) return;
        this.view.dispatch({
          effects: [setHoverLinkEffect.of(null), setHoverPreviewEffect.of(null)],
        });
      }

      destroy() {
        destroyed = true;
        latestClick += 1;
        this.reset();
        cancelHover = null;
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("blur", this.onBlur);
      }
    },
    {
      eventHandlers: {
        mousemove(event) {
          this.move(event);
        },
        mouseleave() {
          this.leave();
        },
      },
    },
  );

  const clickHandler = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || !hasPrimaryModifier(event, isMac)) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return false;
      const line = view.state.doc.lineAt(pos);
      const word = wordAtLineOffset(line.text, pos - line.from, line.from);
      if (!word) return false;

      // Claim the gesture before CodeMirror turns it into a second cursor.
      event.preventDefault();
      event.stopPropagation();
      cancelHover?.();

      const currentFile = options.getCurrentFile();
      const clickedLine = line.number - 1;
      const request = ++latestClick;
      const fallbackAnchor = {
        left: event.clientX,
        top: event.clientY,
        bottom: event.clientY + 18,
      };

      void query(word.text, currentFile)
        .then((results) => {
          if (destroyed || request !== latestClick) return;
          if (options.isActive && !options.isActive()) return;
          if (results.length === 0) {
            options.onNotFound?.(word.text);
            return;
          }
          // Clicking the single definition you are already on is a no-op.
          if (
            results.length === 1 &&
            results[0]!.filePath === currentFile &&
            results[0]!.line === clickedLine
          ) {
            return;
          }
          if (results.length === 1) options.onNavigate(results[0]!);
          else {
            const coords = view.dom.isConnected && word.from <= view.state.doc.length
              ? view.coordsAtPos(word.from)
              : null;
            options.onShowCandidates({
              symbol: word.text,
              candidates: results,
              anchor: coords
                ? { left: coords.left, top: coords.top, bottom: coords.bottom }
                : fallbackAnchor,
            });
          }
        })
        .catch((error) => {
          console.error("goto_definition failed", error);
        });

      return true;
    },
  });

  return [hoverLinkField, hoverPreviewField, hoverPlugin, clickHandler, gotoDefinitionTheme];
}
