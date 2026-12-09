import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/**
 * Lets a dialog panel be moved around inside the window by dragging its own
 * background.
 *
 * This is intentionally *not* `data-tauri-drag-region`: that moves the native
 * window, which is the wrong target for a modal panel — the workbench behind it
 * would slide away too. Here only the panel translates, through a CSS transform
 * on the dialog element itself.
 */

export interface PanelDragOffset {
  x: number;
  y: number;
}

/** The panel's untranslated on-screen box, captured once per drag. */
export interface PanelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Keeps at least this much of the panel on screen on every axis. */
export const MIN_VISIBLE_PX = 48;

/**
 * Clamps a drag offset so the panel can never be dragged out of reach.
 *
 * `rest` must be the panel's *untranslated* box. Callers pass the rect measured
 * when the drag began, with any offset that was already applied subtracted back
 * out, so the bounds stay fixed for the whole gesture instead of drifting as the
 * element re-measures while translated.
 */
export function clampPanelOffset(
  offset: PanelDragOffset,
  rest: PanelRect,
  viewport: { width: number; height: number },
): PanelDragOffset {
  const minX = MIN_VISIBLE_PX - rest.right;
  const maxX = viewport.width - rest.left - MIN_VISIBLE_PX;
  const minY = MIN_VISIBLE_PX - rest.bottom;
  const maxY = viewport.height - rest.top - MIN_VISIBLE_PX;

  // A panel wider or taller than the viewport inverts a range; leaving that axis
  // at rest keeps it where the browser placed it instead of snapping to an edge.
  const x = minX > maxX ? 0 : Math.min(maxX, Math.max(minX, offset.x));
  const y = minY > maxY ? 0 : Math.min(maxY, Math.max(minY, offset.y));
  return { x, y };
}

const CLICKABLE_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "A", "SUMMARY"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option", "slider"]);

/**
 * True when the node is something the user means to click rather than somewhere
 * they mean to grab. Mirrors the tag/role rules Tauri uses for native drag
 * regions, so panel dragging feels the same as title-bar dragging.
 */
export function isInteractiveTarget(target: EventTarget | null, stopAt: Element | null = null): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== stopAt) {
    if (CLICKABLE_TAGS.has(node.tagName)) return true;
    if (INTERACTIVE_ROLES.has(node.getAttribute("role") ?? "")) return true;
    if (node.hasAttribute("contenteditable") && node.getAttribute("contenteditable") !== "false") return true;
    const tabIndex = node.getAttribute("tabindex");
    if (tabIndex !== null && tabIndex !== "-1") return true;
    node = node.parentElement;
  }
  return false;
}

/** Recovers the untranslated box from an element that currently carries `offset`. */
export function restingRect(rect: PanelRect, offset: PanelDragOffset): PanelRect {
  return {
    left: rect.left - offset.x,
    top: rect.top - offset.y,
    right: rect.right - offset.x,
    bottom: rect.bottom - offset.y,
  };
}

export function usePanelDrag<T extends HTMLElement = HTMLDivElement>() {
  const panelRef = useRef<T | null>(null);
  const [offset, setOffset] = useState<PanelDragOffset>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: PanelDragOffset;
    rest: PanelRect;
    moved: boolean;
  } | null>(null);

  const reset = useCallback(() => setOffset({ x: 0, y: 0 }), []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // Left button only, and never on top of a control the user meant to click.
    if (event.button !== 0) return;
    const panel = panelRef.current;
    if (!panel) return;
    if (isInteractiveTarget(event.target, panel)) return;

    // The rect is measured *with* the current offset applied, so it is converted
    // back to the resting box once here rather than on every pointer move.
    const rect = panel.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: offset,
      rest: restingRect(rect, offset),
      moved: false,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    // Stops the press from starting a text selection across the panel.
    event.preventDefault();
  }, [offset]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
    setOffset(clampPanelOffset(
      { x: drag.origin.x + dx, y: drag.origin.y + dy },
      drag.rest,
      { width: window.innerWidth, height: window.innerHeight },
    ));
  }, []);

  const endDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) return;
    // Releasing the pointer over the backdrop would otherwise register as a click
    // on the <dialog>, and dialogs close on that. A drag is not a click, so the
    // first click after it is swallowed in the capture phase, before any handler
    // (dialog dismiss, row activation, …) can act on it.
    const swallow = (clickEvent: MouseEvent) => {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    // If the browser delivers no click at all, the one-shot listener would stay
    // behind and eat an unrelated later click, so it is dropped next tick.
    window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
  }, []);

  // A panel dragged towards an edge would be stranded if the window shrank, so
  // the offset is re-clamped against the panel's current resting box.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const onResize = () => {
      setOffset((current) => clampPanelOffset(
        current,
        restingRect(panel.getBoundingClientRect(), current),
        { width: window.innerWidth, height: window.innerHeight },
      ));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return {
    panelRef,
    offset,
    dragging,
    reset,
    dragProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
    },
    /** Style carrying the translation; spread onto the dialog element. */
    offsetStyle: { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` },
  };
}
