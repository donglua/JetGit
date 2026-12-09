export type MarkdownImageTarget =
  | { kind: "repo"; path: string }
  | { kind: "external"; url: string }
  | { kind: "data"; url: string }
  | { kind: "blocked" };

export type MarkdownLinkTarget =
  | { kind: "anchor"; id: string }
  | { kind: "external"; url: string }
  | { kind: "repo-file"; path: string; line?: number }
  | { kind: "blocked" };

const MARKDOWN_EXTENSION = /\.(md|markdown)$/i;
const EXTERNAL_URL_SCHEME = /^(https?:|mailto:)/i;
const SAFE_DATA_IMAGE_URI = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Matches `.md` / `.markdown` case-insensitively, ignoring any `?query` or `#hash`. */
export function isMarkdownFile(path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? "";
  return MARKDOWN_EXTENSION.test(clean);
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Resolves a Markdown-relative target against the directory of `currentFilePath`
 * and returns a normalized repository-relative path. Returns `null` for anything
 * that would escape the repository root, is empty, or points into `.git`.
 */
export function resolveRepoRelativePath(currentFilePath: string, targetPath: string): string | null {
  const stripped = (targetPath.split(/[?#]/)[0] ?? "").trim().replace(/\\/g, "/");
  if (!stripped) return null;

  const isRootRelative = stripped.startsWith("/");
  const baseSegments = isRootRelative
    ? []
    : currentFilePath.replace(/\\/g, "/").split("/").slice(0, -1).filter(Boolean);

  const stack = [...baseSegments];
  for (const rawPart of stripped.split("/")) {
    if (!rawPart || rawPart === ".") continue;
    const part = safeDecode(rawPart);
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    if (part.toLowerCase() === ".git" || part.includes("\0")) return null;
    stack.push(part);
  }

  return stack.length > 0 ? stack.join("/") : null;
}

/** Decides how an `<img src>` should be loaded: inline data URI, network URL, or repo file. */
export function classifyImageSrc(src: string | undefined, currentFilePath: string): MarkdownImageTarget {
  const trimmed = src?.trim() ?? "";
  if (!trimmed) return { kind: "blocked" };
  if (SAFE_DATA_IMAGE_URI.test(trimmed)) return { kind: "data", url: trimmed };
  if (/^https?:\/\//i.test(trimmed)) return { kind: "external", url: trimmed };
  if (ANY_SCHEME.test(trimmed)) return { kind: "blocked" };

  const resolved = resolveRepoRelativePath(currentFilePath, trimmed);
  return resolved ? { kind: "repo", path: resolved } : { kind: "blocked" };
}

/**
 * Routes a Markdown link: in-page anchors scroll, `http(s)`/`mailto` go to the
 * system browser, repository-relative targets open as JetGit source tabs, and
 * every other scheme is blocked instead of being handed to the webview.
 */
export function classifyMarkdownLink(href: string | undefined, currentFilePath: string): MarkdownLinkTarget {
  const trimmed = href?.trim() ?? "";
  if (!trimmed) return { kind: "blocked" };
  if (trimmed.startsWith("#")) {
    const id = safeDecode(trimmed.slice(1)).trim();
    return id ? { kind: "anchor", id } : { kind: "blocked" };
  }
  if (EXTERNAL_URL_SCHEME.test(trimmed)) {
    return { kind: "external", url: trimmed };
  }
  if (ANY_SCHEME.test(trimmed) || trimmed.startsWith("//")) {
    return { kind: "blocked" };
  }

  const hashIndex = trimmed.indexOf("#");
  const fragment = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : "";
  const lineMatch = /^L(\d+)(?:-L?\d+)?$/i.exec(fragment);
  const line = lineMatch ? Number.parseInt(lineMatch[1]!, 10) : undefined;

  const resolved = resolveRepoRelativePath(currentFilePath, trimmed);
  if (!resolved) return { kind: "blocked" };
  return { kind: "repo-file", path: resolved, line };
}
