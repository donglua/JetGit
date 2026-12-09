import type { MarkdownViewMode } from "../../stores/settingsStore";

/**
 * Markdown opens in the user's remembered mode; every other file type always
 * opens as plain source so non-Markdown tabs never render the mode switch.
 */
export function resolveInitialMarkdownMode(
  isMarkdown: boolean,
  preferredMode: MarkdownViewMode,
): MarkdownViewMode {
  return isMarkdown ? preferredMode : "source";
}

/** Jumping to a line needs the editor visible, so pure preview opens split. */
export function resolveModeForRevealLine(
  isMarkdown: boolean,
  currentMode: MarkdownViewMode,
): MarkdownViewMode {
  if (!isMarkdown) return currentMode;
  return currentMode === "preview" ? "split" : currentMode;
}

/** Blame annotates the source gutter, so pure preview opens split. */
export function resolveModeForBlame(
  isMarkdown: boolean,
  currentMode: MarkdownViewMode,
): MarkdownViewMode {
  if (!isMarkdown) return currentMode;
  return currentMode === "preview" ? "split" : currentMode;
}

/**
 * CodeMirror is created lazily: pure preview reads the text without paying for
 * an `EditorView`. Once mounted it is never torn down, so undo history and the
 * cursor survive a trip back to preview.
 */
export function shouldMountCodeMirror(
  isMarkdown: boolean,
  mode: MarkdownViewMode,
  alreadyMounted: boolean,
): boolean {
  if (!isMarkdown) return true;
  return alreadyMounted || mode !== "preview";
}

/** Large/lightweight files re-render the preview on every keystroke otherwise. */
export function splitSyncDebounceMs(lightweightPolicy: boolean): number {
  return lightweightPolicy ? 400 : 150;
}
