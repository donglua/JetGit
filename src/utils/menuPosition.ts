export interface Size { width: number; height: number }

export function computeMenuPosition(anchor: { x: number; y: number }, menu: Size, viewport: Size, margin = 8): { left: number; top: number } {
  let left = anchor.x;
  let top = anchor.y;
  if (left + menu.width + margin > viewport.width) left = anchor.x - menu.width;
  if (top + menu.height + margin > viewport.height) top = anchor.y - menu.height;
  return { left: Math.max(margin, left), top: Math.max(margin, top) };
}

export function nextEnabledIndex(disabled: boolean[], current: number, step: 1 | -1): number {
  const count = disabled.length;
  if (!count) return -1;
  const start = current < 0 ? (step === 1 ? -1 : count) : current;
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (((start + step * offset) % count) + count) % count;
    if (!disabled[index]) return index;
  }
  return -1;
}
