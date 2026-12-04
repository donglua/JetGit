export type CloseMode = "this" | "others" | "right" | "all";

export function idsToClose(ids: string[], targetId: string, mode: CloseMode): string[] {
  const index = ids.indexOf(targetId);
  if (index < 0) return [];
  switch (mode) {
    case "this": return [targetId];
    case "others": return ids.filter((id) => id !== targetId);
    case "right": return ids.slice(index + 1);
    case "all": return [...ids];
  }
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
