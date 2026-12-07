const MAC_PLATFORM_HINTS = ["macintel", "macintosh", "mac os x", "darwin", "mac"];

const PRIMARY_TOKENS = new Set(["mod", "cmd", "command", "ctrl", "control", "meta", "super", "⌘", "⌃"]);
const SHIFT_TOKENS = new Set(["shift", "⇧"]);
const ALT_TOKENS = new Set(["alt", "option", "opt", "⌥"]);
const GLYPH_CHORD = /[⌘⇧⌥⌃]/;

/**
 * Detects macOS either from an explicit platform string or, when omitted, from
 * `navigator`. Guarded so a non-browser runtime (Vitest `node` env) still works.
 */
export function isMacPlatform(platform?: string): boolean {
  if (platform !== undefined) return matchesMac(platform);
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  if (!nav) return false;
  if (matchesMac(typeof nav.platform === "string" ? nav.platform : "")) return true;
  return matchesMac(typeof nav.userAgent === "string" ? nav.userAgent : "");
}

function matchesMac(value: string): boolean {
  const normalized = value.toLowerCase();
  return MAC_PLATFORM_HINTS.some((hint) => normalized.includes(hint));
}

/**
 * Formats an accelerator chord such as `"Mod+N"` or `"Shift+Mod+K"` for the
 * current platform: macOS uses `⌘ ⇧ ⌥` glyphs without separators (`⇧⌘K`), while
 * Windows/Linux spells out `Ctrl+Shift+K`. Already-formatted chords (`"⌘N"`) and
 * single keys (`"F7"`) pass through unchanged.
 */
export function formatShortcut(chord: string, isMac: boolean = isMacPlatform()): string {
  const trimmed = chord.trim();
  if (!trimmed) return "";
  // Already-symbolic chords (copied from a menu or docs) need no re-formatting.
  if (!trimmed.includes("+") && GLYPH_CHORD.test(trimmed)) return trimmed;

  let primary = false;
  let shift = false;
  let alt = false;
  let key: string | null = null;
  for (const raw of trimmed.split("+")) {
    const token = raw.trim().toLowerCase();
    if (!token) return "";
    if (PRIMARY_TOKENS.has(token)) primary = true;
    else if (SHIFT_TOKENS.has(token)) shift = true;
    else if (ALT_TOKENS.has(token)) alt = true;
    else if (key === null) key = raw.trim();
    else return "";
  }
  const label = formatKeyLabel(key, isMac);

  if (isMac) return `${shift ? "⇧" : ""}${alt ? "⌥" : ""}${primary ? "⌘" : ""}${label ?? ""}`;
  const parts: string[] = [];
  if (primary) parts.push("Ctrl");
  if (shift) parts.push("Shift");
  if (alt) parts.push("Alt");
  if (label !== null) parts.push(label);
  return parts.join("+");
}

function formatKeyLabel(key: string | null, isMac: boolean): string | null {
  if (key === null) return null;
  const normalized = key.toLowerCase();
  if (normalized === "enter" || normalized === "return") return isMac ? "↩" : "Enter";
  if (normalized === "up" || normalized === "arrowup") return "↑";
  if (normalized === "down" || normalized === "arrowdown") return "↓";
  return /^[a-z]$/i.test(key) ? key.toUpperCase() : key;
}

/**
 * Label for the platform's file manager reveal action.
 */
export function revealInFileManagerLabel(isMac: boolean = isMacPlatform()): string {
  return isMac ? "Reveal in Finder" : "Reveal in File Manager";
}
