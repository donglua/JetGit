export interface IncrementalChangeSpec {
  from: number;
  to: number;
  insert: string;
}

export interface DiffViewSignature {
  tabId: string;
  path: string;
  mode: "side" | "unified";
  readOnly: boolean;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Computes a minimal UTF-16 change spec replacing `currentDoc` (LF-normalized
 * CodeMirror document text) with `nextContent`, or `null` when both represent
 * the same document lines.
 */
export function computeIncrementalChange(
  currentDoc: string,
  nextContent: string,
): IncrementalChangeSpec | null {
  const next = nextContent.replace(/\r\n?|\n/g, "\n");
  if (currentDoc === next) return null;

  let prefix = 0;
  const maxPrefix = Math.min(currentDoc.length, next.length);
  while (prefix < maxPrefix && currentDoc.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1;
  }
  if (prefix > 0 && isHighSurrogate(currentDoc.charCodeAt(prefix - 1))) {
    prefix -= 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(currentDoc.length - prefix, next.length - prefix);
  while (
    suffix < maxSuffix &&
    currentDoc.charCodeAt(currentDoc.length - 1 - suffix) ===
      next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLowSurrogate(currentDoc.charCodeAt(currentDoc.length - suffix))) {
    suffix -= 1;
  }

  return {
    from: prefix,
    to: currentDoc.length - suffix,
    insert: next.slice(prefix, next.length - suffix),
  };
}

/**
 * Returns whether an existing diff view instance can be updated incrementally
 * instead of being torn down and reconstructed.
 */
export function canReuseDiffView(
  mounted: DiffViewSignature | null,
  next: DiffViewSignature,
): boolean {
  if (!mounted) return false;
  return (
    mounted.tabId === next.tabId &&
    mounted.path === next.path &&
    mounted.mode === next.mode &&
    mounted.readOnly === next.readOnly
  );
}
