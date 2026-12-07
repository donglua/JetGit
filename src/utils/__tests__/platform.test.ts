import { afterEach, describe, expect, it, vi } from "vitest";
import { formatShortcut, isMacPlatform, revealInFileManagerLabel } from "../platform";

describe("isMacPlatform", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("accepts macOS-ish platform strings case-insensitively", () => {
    for (const platform of ["MacIntel", "Macintosh", "Mac OS X", "darwin", "mac", "MACINTEL"]) {
      expect(isMacPlatform(platform)).toBe(true);
    }
  });

  it("rejects other platforms", () => {
    for (const platform of ["Win32", "Win64", "Linux x86_64", "freebsd", ""]) {
      expect(isMacPlatform(platform)).toBe(false);
    }
  });

  it("falls back to navigator and never throws when navigator is missing", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "" });
    expect(isMacPlatform()).toBe(true);
    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
    expect(isMacPlatform()).toBe(false);
    vi.stubGlobal("navigator", undefined);
    expect(isMacPlatform()).toBe(false);
  });
});

describe("formatShortcut", () => {
  it("formats chords with a primary modifier", () => {
    expect(formatShortcut("Mod+N", true)).toBe("⌘N");
    expect(formatShortcut("Mod+N", false)).toBe("Ctrl+N");
    expect(formatShortcut("Mod+,", true)).toBe("⌘,");
    expect(formatShortcut("Mod+,", false)).toBe("Ctrl+,");
  });

  it("formats Shift and Alt chords in platform order", () => {
    expect(formatShortcut("Shift+Mod+K", true)).toBe("⇧⌘K");
    expect(formatShortcut("Shift+Mod+K", false)).toBe("Ctrl+Shift+K");
    expect(formatShortcut("Alt+Mod+K", true)).toBe("⌥⌘K");
    expect(formatShortcut("Alt+Mod+K", false)).toBe("Ctrl+Alt+K");
    expect(formatShortcut("Shift+F7", true)).toBe("⇧F7");
    expect(formatShortcut("Shift+F7", false)).toBe("Shift+F7");
  });

  it("passes keys through, uppercases single letters, and formats Enter and arrow keys", () => {
    expect(formatShortcut("F7", true)).toBe("F7");
    expect(formatShortcut("F7", false)).toBe("F7");
    expect(formatShortcut("Mod+n", true)).toBe("⌘N");
    expect(formatShortcut("mod+n", false)).toBe("Ctrl+N");
    expect(formatShortcut("Mod+Enter", true)).toBe("⌘↩");
    expect(formatShortcut("Mod+Enter", false)).toBe("Ctrl+Enter");
    expect(formatShortcut("Shift+Mod+Enter", true)).toBe("⇧⌘↩");
    expect(formatShortcut("Shift+Mod+Enter", false)).toBe("Ctrl+Shift+Enter");
    expect(formatShortcut("Alt+Mod+Enter", true)).toBe("⌥⌘↩");
    expect(formatShortcut("Alt+Mod+Enter", false)).toBe("Ctrl+Alt+Enter");
    expect(formatShortcut("Alt+Up", true)).toBe("⌥↑");
    expect(formatShortcut("Alt+Up", false)).toBe("Alt+↑");
    expect(formatShortcut("Alt+Down", true)).toBe("⌥↓");
    expect(formatShortcut("Alt+Down", false)).toBe("Alt+↓");
  });

  it("passes already-symbolic chords through unchanged", () => {
    expect(formatShortcut("⌘N", false)).toBe("⌘N");
    expect(formatShortcut("⇧⌘K", false)).toBe("⇧⌘K");
  });

  it("returns an empty string for empty or malformed chords", () => {
    expect(formatShortcut("", true)).toBe("");
    expect(formatShortcut("   ", false)).toBe("");
    expect(formatShortcut("Mod+A+B", true)).toBe("");
  });
});

describe("revealInFileManagerLabel", () => {
  it("uses Finder copy on macOS and a generic label elsewhere", () => {
    expect(revealInFileManagerLabel(true)).toBe("Reveal in Finder");
    expect(revealInFileManagerLabel(false)).toBe("Reveal in File Manager");
    expect(revealInFileManagerLabel()).toBeTypeOf("string");
  });
});
