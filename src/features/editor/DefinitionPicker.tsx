import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2 } from "lucide-react";
import type { SymbolLocation } from "../../types/ipc";
import { symbolKindLabel } from "../../utils/symbolNavigation";
import type { DefinitionPickerRequest } from "./gotoDefinition";

export interface DefinitionPickerProps {
  request: DefinitionPickerRequest | null;
  isActive?: boolean;
  onSelect: (location: SymbolLocation) => void;
  onClose: () => void;
}

const PANEL_WIDTH = 520;
const PANEL_MAX_HEIGHT = 320;
const VIEWPORT_MARGIN = 12;

/**
 * Candidate list for symbols defined in several places.
 *
 * Rendered as a fixed overlay rather than a CodeMirror tooltip because it must
 * outlive the editor of the file the click happened in: the jump may open a
 * different tab, and the tooltip would disappear with the source view.
 */
export function DefinitionPicker({ request, isActive = true, onSelect, onClose }: DefinitionPickerProps) {
  const [index, setIndex] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);

  const visible = Boolean(request && isActive);
  const candidates = request?.candidates ?? [];

  // A new request always starts from the top of the list.
  useEffect(() => {
    setIndex(0);
  }, [request]);

  // Anchored to the pointer: the panel must appear where the click happened,
  // and flips above the pointer when the bottom of the window is too close.
  const style = useMemo<React.CSSProperties | null>(() => {
    if (!visible || !request) return null;
    const width = Math.min(PANEL_WIDTH, Math.max(240, window.innerWidth - VIEWPORT_MARGIN * 2));
    const anchorX = request.anchor?.left ?? 0;
    const anchorY = request.anchor?.top ?? 0;
    const anchorBottom = request.anchor?.bottom ?? anchorY;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(anchorX, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    const below = window.innerHeight - anchorBottom - VIEWPORT_MARGIN;
    const showAbove = below < 200 && anchorY > below;
    return showAbove
      ? { left, bottom: window.innerHeight - anchorY + 6, width }
      : { left, top: anchorBottom + 6, width };
  }, [visible, request]);

  useEffect(() => {
    if (!visible || !request) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (candidates.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setIndex((current) => (current + step + candidates.length) % candidates.length);
      } else if (event.key === "Enter") {
        const target = candidates[index];
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        onSelect(target);
        onClose();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (container.current && !container.current.contains(event.target as Node)) onClose();
    };
    // Capture phase, so the palette wins over the workbench and the editor.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [visible, request, candidates, index, onSelect, onClose]);

  // Keyboard navigation must keep the highlighted row visible.
  useEffect(() => {
    items.current[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!visible || !request || !style) return null;

  return (
    <div
      ref={container}
      role="dialog"
      aria-label={`Declarations of ${request.symbol}`}
      style={style}
      className="fixed z-50 overflow-hidden rounded-lg border border-line-strong bg-overlay text-ui text-primary shadow-overlay select-none"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line bg-chrome px-3 py-1.5 text-xs">
        <span className="truncate">
          Declarations of <code className="font-mono text-primary">{request.symbol}</code>
        </span>
        <span className="shrink-0 text-muted">{candidates.length} found</span>
      </div>
      <div style={{ maxHeight: PANEL_MAX_HEIGHT }} className="overflow-y-auto py-1">
        {candidates.map((candidate, candidateIndex) => {
          const active = candidateIndex === index;
          return (
            <button
              key={`${candidate.filePath}:${candidate.line}:${candidate.colUtf16}`}
              ref={(node) => { items.current[candidateIndex] = node; }}
              type="button"
              onMouseEnter={() => setIndex(candidateIndex)}
              onClick={() => {
                onSelect(candidate);
                onClose();
              }}
              className={`flex w-full flex-col gap-0.5 px-3 py-1.5 text-left transition-colors duration-100 ${
                active ? "bg-selected" : "hover:bg-hover"
              }`}
            >
              <span className="flex items-center gap-2 text-xs">
                <span className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded bg-hover font-mono text-[10px] font-semibold text-accent-text">
                  {symbolKindLabel(candidate.kind)}
                </span>
                <FileCode2 size={12} className="shrink-0 text-muted" />
                <span className="truncate font-mono text-primary">{candidate.filePath}</span>
                <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">:{candidate.line + 1}</span>
              </span>
              {candidate.preview && (
                <span className="truncate pl-9 font-mono text-[11px] text-secondary">{candidate.preview}</span>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-3 border-t border-line bg-chrome px-3 py-1 text-[10px] text-muted">
        <span>↑↓ Select</span>
        <span>↵ Jump</span>
        <span>Esc Close</span>
      </div>
    </div>
  );
}
