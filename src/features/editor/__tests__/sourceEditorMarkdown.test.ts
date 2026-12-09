import { describe, expect, it } from "vitest";
import {
  resolveInitialMarkdownMode,
  resolveModeForBlame,
  resolveModeForRevealLine,
  shouldMountCodeMirror,
  splitSyncDebounceMs,
} from "../markdownMode";

describe("markdownMode helpers", () => {
  it("uses preferred mode for markdown files and source mode otherwise", () => {
    expect(resolveInitialMarkdownMode(true, "preview")).toBe("preview");
    expect(resolveInitialMarkdownMode(true, "split")).toBe("split");
    expect(resolveInitialMarkdownMode(false, "preview")).toBe("source");
  });

  it("auto-switches preview mode to split on revealLine and blame", () => {
    expect(resolveModeForRevealLine(true, "preview")).toBe("split");
    expect(resolveModeForRevealLine(true, "split")).toBe("split");
    expect(resolveModeForRevealLine(true, "source")).toBe("source");
    expect(resolveModeForRevealLine(false, "source")).toBe("source");

    expect(resolveModeForBlame(true, "preview")).toBe("split");
    expect(resolveModeForBlame(true, "source")).toBe("source");
  });

  it("defers CodeMirror mounting while in preview until source or split is opened", () => {
    expect(shouldMountCodeMirror(true, "preview", false)).toBe(false);
    expect(shouldMountCodeMirror(true, "split", false)).toBe(true);
    expect(shouldMountCodeMirror(true, "source", false)).toBe(true);
    expect(shouldMountCodeMirror(true, "preview", true)).toBe(true);
    expect(shouldMountCodeMirror(false, "source", false)).toBe(true);
  });

  it("uses a longer debounce when large file lightweight mode is active", () => {
    expect(splitSyncDebounceMs(false)).toBe(150);
    expect(splitSyncDebounceMs(true)).toBe(400);
  });
});
