export const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

export function parentHint(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  if (!parts.length) return "/";
  const tail = parts.slice(-2).join("/");
  return parts.length > 2 ? `…/${tail}` : `/${tail}`;
}

export function ancestorDirs(relPath: string): string[] {
  const parts = relPath.split("/").filter(Boolean);
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}
