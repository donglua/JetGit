import { useEffect, useRef, useState, type ReactNode } from "react";
import { isNumber, readJson, writeJson } from "../utils/persist";

interface SplitPaneProps {
  direction?: "horizontal" | "vertical";
  initialSize?: number;
  minSize?: number;
  maxSize?: number;
  storageKey?: string;
  collapseFirst?: boolean;
  collapseSecond?: boolean;
  /**
   * Which side holds the fixed-size pane. `"second"` docks the resizable pane on
   * the right/bottom, which is how the AI Review panel attaches to the workbench.
   */
  anchor?: "first" | "second";
  /** Accessible name for the drag handle, e.g. "Resize AI Review panel". */
  label?: string;
  first: ReactNode;
  second: ReactNode;
  className?: string;
}

export default function SplitPane({
  direction = "horizontal",
  initialSize = 300,
  minSize = 180,
  maxSize = 600,
  storageKey,
  collapseFirst = false,
  collapseSecond = false,
  anchor = "first",
  label,
  first,
  second,
  className = "",
}: SplitPaneProps) {
  const storageId = storageKey ? `jetgit.split.${storageKey}` : null;
  const clamp = (value: number) => Math.max(minSize, Math.min(maxSize, value));
  const [size, setSize] = useState(() => clamp(storageId ? readJson(storageId, initialSize, isNumber) : initialSize));
  const [dragging, setDragging] = useState(false);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const container = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  const horizontal = direction === "horizontal";
  const dockedSecond = anchor === "second";
  const persist = () => { if (storageId) writeJson(storageId, Math.round(sizeRef.current)); };
  useEffect(() => () => dragCleanup.current?.(), []);

  /**
   * The stored size is absolute, so when the container itself gets narrower —
   * opening the AI Review panel, or a smaller window — a fixed pane would keep
   * its width and squeeze the flexible one down to a few pixels (the Git Log
   * detail pane collapsed to ~65px, wrapping text one word per line).
   *
   * The fixed pane therefore yields to a floor on the flexible side. This only
   * affects what is rendered: `size` keeps the user's choice, so the pane grows
   * back to it when there is room again.
   */
  const [available, setAvailable] = useState<number | null>(null);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const read = () => {
      const extent = horizontal ? element.clientWidth : element.clientHeight;
      if (extent > 0) setAvailable(extent);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [horizontal]);
  /** Space the flexible sibling must keep before the fixed pane is shrunk. */
  const FLEXIBLE_FLOOR = 160;
  const fixedSize = available === null ? size : Math.max(minSize, Math.min(size, available - FLEXIBLE_FLOOR));
  const startDrag = (event: React.PointerEvent) => {
    event.preventDefault();
    dragCleanup.current?.();
    const start = horizontal ? event.clientX : event.clientY;
    const original = sizeRef.current;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setDragging(true);
    let rafId: number | null = null;
    let pendingSize: number | null = null;
    const move = (moveEvent: PointerEvent) => {
      const current = horizontal ? moveEvent.clientX : moveEvent.clientY;
      const available = horizontal ? container.current?.clientWidth ?? 1000 : container.current?.clientHeight ?? 800;
      const delta = dockedSecond ? original - (current - start) : original + current - start;
      pendingSize = Math.max(minSize, Math.min(maxSize, available - 80, delta));
      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (pendingSize !== null) {
            setSize(pendingSize);
          }
        });
      }
    };
    const stop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (pendingSize !== null) {
        sizeRef.current = pendingSize;
        setSize(pendingSize);
        pendingSize = null;
      }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      dragCleanup.current = null;
      setDragging(false);
      persist();
    };
    dragCleanup.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
    window.addEventListener("pointercancel", stop, { once: true });
  };
  const separatorHidden = collapseFirst || collapseSecond;
  return (
    <div ref={container} className={`flex min-h-0 min-w-0 ${horizontal ? "flex-row" : "flex-col"} ${className}`}>
      <div
        className={collapseFirst
          ? "hidden"
          : `min-h-0 min-w-0 overflow-hidden ${horizontal ? "h-full" : "w-full"} ${collapseSecond || dockedSecond ? "flex-1" : ""}`}
        style={collapseFirst || collapseSecond || dockedSecond ? undefined : {
          [horizontal ? "width" : "height"]: fixedSize,
          [horizontal ? "maxWidth" : "maxHeight"]: "calc(100% - 80px)",
          flexShrink: 0,
        }}
      >{first}</div>
      <div
        role="separator"
        aria-hidden={separatorHidden || undefined}
        aria-label={label ?? (horizontal ? "Resize sidebar" : "Resize Git Log")}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuemin={minSize}
        aria-valuemax={maxSize}
        aria-valuenow={Math.round(fixedSize)}
        tabIndex={separatorHidden ? -1 : 0}
        title="Drag to resize, double-click to reset"
        onPointerDown={startDrag}
        onDoubleClick={() => { setSize(clamp(initialSize)); requestAnimationFrame(persist); }}
        onKeyDown={(event) => {
          const decreasing = horizontal ? event.key === "ArrowLeft" : event.key === "ArrowUp";
          const increasing = horizontal ? event.key === "ArrowRight" : event.key === "ArrowDown";
          if (!decreasing && !increasing && event.key !== "Home" && event.key !== "End") return;
          event.preventDefault();
          const available = horizontal ? container.current?.clientWidth ?? 1000 : container.current?.clientHeight ?? 800;
          const upper = Math.min(maxSize, available - 80);
          // The handle sits between the panes, so growing the docked pane moves it
          // the other way when it is the second child.
          const step = (increasing ? 1 : -1) * (event.shiftKey ? 32 : 8) * (dockedSecond ? -1 : 1);
          setSize((current) => event.key === "Home" ? minSize : event.key === "End" ? upper : Math.max(minSize, Math.min(upper, current + step)));
          requestAnimationFrame(persist);
        }}
        className={separatorHidden
          ? "hidden"
          : `split-handle ${horizontal ? "is-horizontal" : "is-vertical"}`}
        data-dragging={dragging || undefined}
      />
      <div
        className={collapseSecond
          ? "hidden"
          : `min-h-0 min-w-0 overflow-hidden ${horizontal ? "h-full" : "w-full"} ${dockedSecond ? "" : "flex-1"}`}
        style={collapseSecond || !dockedSecond ? undefined : {
          [horizontal ? "width" : "height"]: fixedSize,
          [horizontal ? "maxWidth" : "maxHeight"]: "calc(100% - 80px)",
          flexShrink: 0,
        }}
      >{second}</div>
    </div>
  );
}
