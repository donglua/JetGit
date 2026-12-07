import { useEffect, useRef, useState, type ReactNode } from "react";
import { isNumber, readJson, writeJson } from "../utils/persist";

interface SplitPaneProps {
  direction?: "horizontal" | "vertical";
  initialSize?: number;
  minSize?: number;
  maxSize?: number;
  storageKey?: string;
  first: ReactNode;
  second: ReactNode;
  className?: string;
}

export default function SplitPane({ direction = "horizontal", initialSize = 300, minSize = 180, maxSize = 600, storageKey, first, second, className = "" }: SplitPaneProps) {
  const storageId = storageKey ? `jetgit.split.${storageKey}` : null;
  const clamp = (value: number) => Math.max(minSize, Math.min(maxSize, value));
  const [size, setSize] = useState(() => clamp(storageId ? readJson(storageId, initialSize, isNumber) : initialSize));
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const container = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  const horizontal = direction === "horizontal";
  const persist = () => { if (storageId) writeJson(storageId, Math.round(sizeRef.current)); };
  useEffect(() => () => dragCleanup.current?.(), []);
  const startDrag = (event: React.PointerEvent) => {
    event.preventDefault();
    dragCleanup.current?.();
    const start = horizontal ? event.clientX : event.clientY;
    const original = size;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      const current = horizontal ? moveEvent.clientX : moveEvent.clientY;
      const available = horizontal ? container.current?.clientWidth ?? 1000 : container.current?.clientHeight ?? 800;
      setSize(Math.max(minSize, Math.min(maxSize, available - 80, original + current - start)));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      dragCleanup.current = null;
      persist();
    };
    dragCleanup.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
    window.addEventListener("pointercancel", stop, { once: true });
  };
  return (
    <div ref={container} className={`flex min-h-0 min-w-0 ${horizontal ? "flex-row" : "flex-col"} ${className}`}>
      <div
        className={`min-h-0 min-w-0 overflow-hidden ${horizontal ? "h-full" : "w-full"}`}
        style={{
          [horizontal ? "width" : "height"]: size,
          [horizontal ? "maxWidth" : "maxHeight"]: "calc(100% - 80px)",
          flexShrink: 0,
        }}
      >{first}</div>
      <div
        role="separator"
        aria-label={horizontal ? "Resize sidebar" : "Resize Git Log"}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuemin={minSize}
        aria-valuemax={maxSize}
        aria-valuenow={Math.round(size)}
        tabIndex={0}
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
          setSize((current) => event.key === "Home" ? minSize : event.key === "End" ? upper : Math.max(minSize, Math.min(upper, current + (increasing ? 1 : -1) * (event.shiftKey ? 32 : 8))));
          requestAnimationFrame(persist);
        }}
        className={`${horizontal ? "w-px cursor-col-resize after:inset-y-0 after:-inset-x-1" : "h-px cursor-row-resize after:inset-x-0 after:-inset-y-1"} relative z-20 shrink-0 bg-line transition-colors duration-150 after:absolute after:content-[''] hover:bg-accent focus-visible:bg-accent`}
      />
      <div className={`min-h-0 min-w-0 flex-1 overflow-hidden ${horizontal ? "h-full" : "w-full"}`}>{second}</div>
    </div>
  );
}
