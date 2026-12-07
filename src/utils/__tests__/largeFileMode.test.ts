import { describe, expect, it } from "vitest";
import {
  evaluateDiffLargeFilePolicy,
  evaluateLargeFilePolicy,
  LARGE_FILE_BYTES,
  LARGE_FILE_LINES,
  LONG_LINE_CHARS,
  NO_HIGHLIGHT_BYTES,
} from "../largeFileMode";

describe("evaluateLargeFilePolicy", () => {
  it("keeps full features for normal files", () => {
    expect(evaluateLargeFilePolicy("const a = 1;\nconst b = 2;\n")).toEqual({
      lightweight: false,
      disableSyntax: false,
      reason: null,
    });
  });

  it("enables lightweight mode on long single line (minified)", () => {
    const policy = evaluateLargeFilePolicy("a".repeat(2500));
    expect(policy.lightweight).toBe(true);
    expect(policy.disableSyntax).toBe(false);
    expect(policy.reason).toBe("Long line (>2,000 chars)");
  });

  it("enables lightweight mode when an intermediate line exceeds LONG_LINE_CHARS", () => {
    const policy = evaluateLargeFilePolicy(`short\n${"a".repeat(LONG_LINE_CHARS + 1)}\nshort`);
    expect(policy).toEqual({
      lightweight: true,
      disableSyntax: false,
      reason: "Long line (>2,000 chars)",
    });
  });

  it("enables lightweight mode above LARGE_FILE_LINES", () => {
    const content = "x\n".repeat(LARGE_FILE_LINES);
    const policy = evaluateLargeFilePolicy(content);
    expect(policy).toEqual({
      lightweight: true,
      disableSyntax: false,
      reason: "Large file (>10,000 lines)",
    });
  });

  it("enables lightweight mode above LARGE_FILE_BYTES", () => {
    const content = `${"a".repeat(100)}\n`.repeat(Math.ceil(LARGE_FILE_BYTES / 101));
    const policy = evaluateLargeFilePolicy(content);
    expect(policy).toEqual({
      lightweight: true,
      disableSyntax: false,
      reason: "Large file (>300 KB)",
    });
  });

  it("disables syntax highlighting above 1 MB", () => {
    const policy = evaluateLargeFilePolicy("x".repeat(NO_HIGHLIGHT_BYTES + 10));
    expect(policy.lightweight).toBe(true);
    expect(policy.disableSyntax).toBe(true);
    expect(policy.reason).toBe("Large file (>1 MB)");
  });
});

describe("evaluateDiffLargeFilePolicy", () => {
  it("picks the stricter policy when either diff side is over 1 MB", () => {
    const policy = evaluateDiffLargeFilePolicy("a".repeat(2500), "x".repeat(NO_HIGHLIGHT_BYTES + 1));
    expect(policy).toEqual({
      lightweight: true,
      disableSyntax: true,
      reason: "Large file (>1 MB)",
    });
  });

  it("keeps full features when both diff sides are small", () => {
    expect(evaluateDiffLargeFilePolicy("old\n", "new\n")).toEqual({
      lightweight: false,
      disableSyntax: false,
      reason: null,
    });
  });
});
