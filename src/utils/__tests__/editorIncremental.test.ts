import { describe, expect, it } from "vitest";
import { canReuseDiffView, computeIncrementalChange } from "../editorIncremental";

describe("computeIncrementalChange", () => {
  it("returns null when content matches or only differs by line endings", () => {
    expect(computeIncrementalChange("a\nb\nc", "a\nb\nc")).toBeNull();
    expect(computeIncrementalChange("a\nb\nc", "a\r\nb\r\nc")).toBeNull();
    expect(computeIncrementalChange("a\nb\nc", "a\rb\rc")).toBeNull();
  });

  it("trims shared prefix and suffix for localized edits", () => {
    expect(
      computeIncrementalChange("const a = 1;\nconst b = 2;\n", "const a = 1;\nconst b = 42;\n"),
    ).toEqual({
      from: 23,
      to: 23,
      insert: "4",
    });
    expect(
      computeIncrementalChange("const a = 1;\nconst b = 12;\n", "const a = 1;\nconst b = 99;\n"),
    ).toEqual({
      from: 23,
      to: 25,
      insert: "99",
    });
  });

  it("handles pure insertions and deletions", () => {
    expect(computeIncrementalChange("ab", "axb")).toEqual({ from: 1, to: 1, insert: "x" });
    expect(computeIncrementalChange("axb", "ab")).toEqual({ from: 1, to: 2, insert: "" });
  });

  it("does not split UTF-16 surrogate pairs across prefix or suffix boundaries", () => {
    // 😀 is \uD83D\uDE00, 😃 is \uD83D\uDE03
    const change = computeIncrementalChange("hi 😀!", "hi 😃!");
    expect(change).toEqual({
      from: 3,
      to: 5,
      insert: "😃",
    });
  });

  it("handles empty document transitions", () => {
    expect(computeIncrementalChange("", "hello")).toEqual({ from: 0, to: 0, insert: "hello" });
    expect(computeIncrementalChange("hello", "")).toEqual({ from: 0, to: 5, insert: "" });
  });
});

describe("canReuseDiffView", () => {
  const base = { tabId: "working-diff:/r::a.ts", path: "a.ts", mode: "side" as const, readOnly: false };

  it("returns false when nothing is mounted yet", () => {
    expect(canReuseDiffView(null, base)).toBe(false);
  });

  it("returns true when tabId, path, mode, and readOnly all match", () => {
    expect(canReuseDiffView(base, { ...base })).toBe(true);
  });

  it("returns false when mode, readOnly, path, or tabId changes", () => {
    expect(canReuseDiffView(base, { ...base, mode: "unified" })).toBe(false);
    expect(canReuseDiffView(base, { ...base, readOnly: true })).toBe(false);
    expect(canReuseDiffView(base, { ...base, path: "b.ts" })).toBe(false);
    expect(canReuseDiffView(base, { ...base, tabId: "other" })).toBe(false);
  });
});
