import { Check, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { computeMenuPosition, nextEnabledIndex } from "../utils/menuPosition";
import { menuClassName, menuItemClassName, menuItemDangerClassName } from "./ui";

export type MenuItem =
  | { type?: "item"; id: string; label: string; icon?: LucideIcon; shortcut?: string; hint?: string; checked?: boolean; danger?: boolean; disabled?: boolean; onSelect: () => void }
  | { type: "separator"; id: string }
  | { type: "header"; id: string; label: string };

export function ContextMenu({ x, y, items, onClose, label = "Context menu", minWidth = 192, triggerRef }: {
  x: number; y: number; items: MenuItem[]; onClose: () => void; label?: string; minWidth?: number; triggerRef?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const [active, setActive] = useState(-1);
  const disabled = items.map((item) => item.type === "separator" || item.type === "header" || !!item.disabled);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setPosition(computeMenuPosition({ x, y }, { width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight }));
    element.focus();
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (ref.current?.contains(target) || triggerRef?.current?.contains(target)) return;
      onClose();
    };
    const onDismiss = () => onClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("resize", onDismiss);
    };
  }, [onClose, triggerRef]);

  const select = (item: MenuItem) => {
    if (item.type === "separator" || item.type === "header" || item.disabled) return;
    onClose();
    item.onSelect();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => setActive(nextEnabledIndex(disabled, active, 1)),
      ArrowUp: () => setActive(nextEnabledIndex(disabled, active, -1)),
      Home: () => setActive(nextEnabledIndex(disabled, -1, 1)),
      End: () => setActive(nextEnabledIndex(disabled, -1, -1)),
      Enter: () => { if (active >= 0) select(items[active]); },
      " ": () => { if (active >= 0) select(items[active]); },
      Escape: onClose,
      Tab: onClose,
    };
    const handler = keys[event.key];
    if (handler) { event.preventDefault(); event.stopPropagation(); handler(); }
  };

  return createPortal(<div
    ref={ref} role="menu" aria-label={label} tabIndex={-1}
    onKeyDown={onKeyDown}
    onContextMenu={(event) => event.preventDefault()}
    className={`fixed z-50 max-w-sm outline-none ${menuClassName}`}
    style={{ left: position.left, top: position.top, minWidth }}
  >
    {items.map((item, index) => {
      if (item.type === "separator") return <div key={item.id} role="separator" className="mx-1 my-1 h-px bg-line" />;
      if (item.type === "header") return <div key={item.id} className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-muted">{item.label}</div>;
      const Icon = item.icon;
      return <button
        key={item.id} role="menuitem" type="button" disabled={item.disabled}
        data-active={index === active}
        onMouseEnter={() => setActive(index)}
        onClick={() => select(item)}
        className={`${item.danger ? menuItemDangerClassName : menuItemClassName} gap-2 data-[active=true]:bg-hover disabled:opacity-40`}
      >
        <span className="flex w-4 shrink-0 justify-center">
          {item.checked ? <Check size={13} className="text-accent-text" /> : Icon ? <Icon size={14} strokeWidth={1.7} className={item.danger ? "" : "text-muted"} /> : null}
        </span>
        <span className="min-w-0 truncate">{item.label}</span>
        {(item.shortcut || item.hint) && <span className="ml-auto max-w-40 truncate pl-4 font-mono text-[11px] text-muted">{item.shortcut ?? item.hint}</span>}
      </button>;
    })}
  </div>, document.body);
}
