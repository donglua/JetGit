import { useCallback, useState, type MouseEvent } from "react";

export function useContextMenu<T>() {
  const [menu, setMenu] = useState<{ x: number; y: number; payload: T } | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const openAt = useCallback((event: MouseEvent, payload: T) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      setMenu({ x: rect.left, y: rect.bottom + 4, payload });
    } else {
      setMenu({ x: event.clientX, y: event.clientY, payload });
    }
  }, []);
  return { menu, openAt, close };
}
