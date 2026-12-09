import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { computeMenuPosition } from "../utils/menuPosition";

/**
 * A single shared tooltip surface for the whole workbench.
 *
 * Native `title` tooltips were used everywhere before this: they appear after a
 * ~1s delay, cannot be styled, ignore the design tokens and never show on
 * keyboard focus. This renders one portal-rendered bubble for the control under
 * the pointer (or keyboard focus), positioned against the anchor rect so it
 * flips when it would leave the viewport.
 */

const SHOW_DELAY_MS = 420;
const GAP_PX = 6;

interface TooltipState {
  text: string;
  anchor: DOMRect;
  /** Shortcut chip rendered after the label, e.g. "⌘K". */
  shortcut?: string;
}

let showTooltip: ((next: TooltipState) => void) | null = null;
let hideTooltip: (() => void) | null = null;

/** Imperative controls used by the host and the trigger hook. */
export function hideTooltipNow() {
  hideTooltip?.();
}

function TooltipBubble({ state }: { state: TooltipState }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: state.anchor.left, top: state.anchor.bottom + GAP_PX });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    // Prefer below the control; flip above when it would overflow the bottom.
    const below = state.anchor.bottom + GAP_PX;
    const above = state.anchor.top - rect.height - GAP_PX;
    const preferred = below + rect.height + 8 > window.innerHeight && above > 8 ? above : below;
    const next = computeMenuPosition(
      { x: state.anchor.left + state.anchor.width / 2 - rect.width / 2, y: preferred },
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPosition({ left: next.left, top: next.top });
  }, [state]);

  return (
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed z-[60] flex max-w-80 items-center gap-2 rounded-md border border-line px-2 py-1 text-xs leading-4 text-primary"
      style={{
        left: position.left,
        top: position.top,
        background: "var(--surface-overlay)",
        boxShadow: "var(--elevation-tooltip)",
        animation: "tooltip-in var(--motion-fast, 120ms) var(--ease-standard, ease-out)",
      }}
    >
      <span className="min-w-0 break-words">{state.text}</span>
      {state.shortcut && <kbd className="kbd shrink-0 !h-[18px] !min-w-0 !text-[10px]">{state.shortcut}</kbd>}
    </div>
  );
}

/** Mount once near the app root; renders whichever tooltip is active. */
export function TooltipHost() {
  const [state, setState] = useState<TooltipState | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clear = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    showTooltip = (next) => {
      clear();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setState(next);
      }, SHOW_DELAY_MS);
    };
    hideTooltip = () => {
      clear();
      setState(null);
    };
    return () => {
      clear();
      showTooltip = null;
      hideTooltip = null;
    };
  }, []);

  // A tooltip anchored to a control that scrolled or resized is stale.
  useEffect(() => {
    if (!state) return;
    const dismiss = () => hideTooltipNow();
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [state]);

  if (!state) return null;
  return createPortal(<TooltipBubble state={state} />, document.body);
}

/**
 * Wires an element to the shared tooltip. Returns props to spread onto the
 * trigger; `text` may be empty, in which case nothing is shown.
 */
export function useTooltip(text: string | undefined, shortcut?: string) {
  const ref = useRef<HTMLElement | null>(null);
  const enabled = Boolean(text && text.trim());

  const show = useCallback(() => {
    if (!enabled) return;
    const element = ref.current;
    if (!element) return;
    showTooltip?.({ text: text!.trim(), anchor: element.getBoundingClientRect(), shortcut });
  }, [enabled, text, shortcut]);

  const hide = useCallback(() => hideTooltipNow(), []);

  useEffect(() => () => hideTooltipNow(), []);

  return {
    ref,
    handlers: enabled
      ? {
          onPointerEnter: show,
          onPointerLeave: hide,
          onPointerDown: hide,
          onFocus: (event: { currentTarget: HTMLElement }) => {
            // Only keyboard focus should reveal a tooltip; pointer focus already
            // has hover feedback and a bubble would just chase the cursor.
            if (event.currentTarget.matches(":focus-visible")) show();
          },
          onBlur: hide,
        }
      : {},
  };
}

/** Convenience wrapper for arbitrary children that need a tooltip. */
export function WithTooltip({ text, shortcut, children, className }: {
  text?: string; shortcut?: string; children: ReactNode; className?: string;
}) {
  const tooltip = useTooltip(text, shortcut);
  return (
    <span ref={(node) => { tooltip.ref.current = node; }} {...tooltip.handlers} className={className}>
      {children}
    </span>
  );
}
