import type { SymbolLocation } from "../types/ipc";

/**
 * Characters that may appear inside a jumpable identifier. `$` covers
 * JavaScript, and the Unicode classes cover identifiers in any language the
 * index supports, so `Cmd`-clicking `常量` works the same as `count`.
 */
const IDENTIFIER_CHAR = /[\p{L}\p{N}_$]/u;

export interface WordRange {
  /** Absolute document offset of the first character. */
  from: number;
  /** Absolute document offset just past the last character. */
  to: number;
  text: string;
}

/**
 * Extracts the identifier surrounding `offset` in a single line of `text`.
 *
 * When `offset` sits just past an identifier (the common case for a click on
 * the trailing edge of a word) the preceding character is used instead, so the
 * click still resolves rather than silently doing nothing. Pure numeric
 * literals are rejected: they are not jump targets.
 */
export function identifierAt(text: string, offset: number): { start: number; end: number } | null {
  if (!text) return null;
  let index = offset;
  if (index >= text.length || !IDENTIFIER_CHAR.test(text[index]!)) {
    if (index > 0 && IDENTIFIER_CHAR.test(text[index - 1]!)) {
      index -= 1;
    } else {
      return null;
    }
  }

  let start = index;
  while (start > 0 && IDENTIFIER_CHAR.test(text[start - 1]!)) start -= 1;
  let end = index + 1;
  while (end < text.length && IDENTIFIER_CHAR.test(text[end]!)) end += 1;

  const word = text.slice(start, end);
  if (!word || /^\d+$/.test(word)) return null;
  return { start, end };
}

/**
 * Resolves the identifier under `pos` on one line, returning absolute document
 * offsets. Kept separate from CodeMirror so the scan can be unit tested.
 */
export function wordAtLineOffset(line: string, lineOffset: number, lineStart: number): WordRange | null {
  const range = identifierAt(line, lineOffset);
  if (!range) return null;
  return {
    from: lineStart + range.start,
    to: lineStart + range.end,
    text: line.slice(range.start, range.end),
  };
}

export interface ResolvedTarget {
  from: number;
  to: number;
}

/**
 * Maps a backend `SymbolLocation` onto document offsets for a given document.
 *
 * The backend reports 0-based line and 0-based UTF-16 column, which are exactly
 * CodeMirror's units, so a stale index is the only hazard: when the file changed
 * since indexing, the target is clamped into the document instead of throwing.
 * Returns `null` when the line does not exist.
 */
export function resolveSymbolTarget(
  location: Pick<SymbolLocation, "line" | "colUtf16" | "endColUtf16">,
  totalLines: number,
  lineFrom: number,
  lineText: string,
): ResolvedTarget | null {
  if (location.line < 0 || location.line >= totalLines) return null;
  const from = lineFrom + Math.min(Math.max(location.colUtf16, 0), lineText.length);
  const end = lineFrom + Math.min(Math.max(location.endColUtf16, location.colUtf16), lineText.length);
  return { from, to: Math.max(from, end) };
}

/**
 * Human-readable label for a symbol kind, matching the badges shown in the
 * candidate list. Unknown kinds fall back to their first letter so a new
 * grammar can never produce a blank badge.
 */
export function symbolKindLabel(kind: string): string {
  switch (kind) {
    case "function":
    case "method":
      return "fn";
    case "class":
      return "C";
    case "struct":
    case "type":
      return "S";
    case "interface":
    case "trait":
      return "I";
    case "module":
      return "M";
    case "macro":
      return "!";
    default:
      return kind.slice(0, 1).toUpperCase() || "?";
  }
}
