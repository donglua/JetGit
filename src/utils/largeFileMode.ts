export const LARGE_FILE_BYTES = 300 * 1024;
export const NO_HIGHLIGHT_BYTES = 1024 * 1024;
export const LARGE_FILE_LINES = 10_000;
export const LONG_LINE_CHARS = 2_000;

export interface LargeFilePolicy {
  lightweight: boolean;
  disableSyntax: boolean;
  reason: string | null;
}

/**
 * Evaluates whether editor content should enter lightweight mode or disable
 * syntax highlighting based on byte length, line count, and max line length.
 */
export function evaluateLargeFilePolicy(content: string): LargeFilePolicy {
  const len = content.length;
  if (len >= NO_HIGHLIGHT_BYTES) {
    return { lightweight: true, disableSyntax: true, reason: "Large file (>1 MB)" };
  }
  if (len >= LARGE_FILE_BYTES) {
    return { lightweight: true, disableSyntax: false, reason: "Large file (>300 KB)" };
  }
  let lines = 1;
  let lineStart = 0;
  for (let i = 0; i < len; i += 1) {
    if (content.charCodeAt(i) === 10) {
      if (i - lineStart > LONG_LINE_CHARS) {
        return { lightweight: true, disableSyntax: false, reason: "Long line (>2,000 chars)" };
      }
      lines += 1;
      if (lines > LARGE_FILE_LINES) {
        return { lightweight: true, disableSyntax: false, reason: "Large file (>10,000 lines)" };
      }
      lineStart = i + 1;
    }
  }
  if (len - lineStart > LONG_LINE_CHARS) {
    return { lightweight: true, disableSyntax: false, reason: "Long line (>2,000 chars)" };
  }
  return { lightweight: false, disableSyntax: false, reason: null };
}

/**
 * Combines base and modified file policies for diff views, applying the stricter
 * lightweight/syntax-disabling threshold across both sides.
 */
export function evaluateDiffLargeFilePolicy(
  baseContent: string,
  modifiedContent: string,
): LargeFilePolicy {
  const basePolicy = evaluateLargeFilePolicy(baseContent);
  const modifiedPolicy = evaluateLargeFilePolicy(modifiedContent);
  return {
    lightweight: basePolicy.lightweight || modifiedPolicy.lightweight,
    disableSyntax: basePolicy.disableSyntax || modifiedPolicy.disableSyntax,
    reason: basePolicy.disableSyntax
      ? basePolicy.reason
      : modifiedPolicy.disableSyntax
        ? modifiedPolicy.reason
        : basePolicy.reason ?? modifiedPolicy.reason,
  };
}
