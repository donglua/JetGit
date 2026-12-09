import { describe, expect, it } from "vitest";
import type { SymbolLocation } from "../../types/ipc";
import {
  identifierAt,
  resolveSymbolTarget,
  symbolKindLabel,
  wordAtLineOffset,
} from "../symbolNavigation";

const location = (overrides: Partial<SymbolLocation> = {}): SymbolLocation => ({
  filePath: "src/a.ts",
  name: "target",
  kind: "function",
  isDefinition: true,
  line: 0,
  colUtf16: 0,
  endColUtf16: 6,
  preview: "function target()",
  ...overrides,
});

describe("identifierAt", () => {
  it("extracts the identifier surrounding an offset", () => {
    const line = "const value = compute(1);";
    const start = line.indexOf("compute");
    expect(identifierAt(line, start + 2)).toEqual({ start, end: start + 7 });
  });

  it("resolves a click that lands one character past the identifier", () => {
    const line = "call(thing)";
    const start = line.indexOf("thing");
    // A click on the closing paren still targets the word before it.
    expect(identifierAt(line, start + 5)).toEqual({ start, end: start + 5 });
  });

  it("falls back to the preceding word when the offset is just past it", () => {
    // Clicking the character immediately after a word is the common case.
    expect(identifierAt("a b", 1)).toEqual({ start: 0, end: 1 });
  });

  it("does not reach through runs of whitespace", () => {
    // Only one character of look-behind: a click in open space stays a miss
    // rather than jumping to a distant unrelated word.
    expect(identifierAt("a  b", 2)).toBeNull();
  });

  it("returns null when there is no adjacent identifier", () => {
    expect(identifierAt("()", 0)).toBeNull();
    expect(identifierAt("  value", 0)).toBeNull();
    expect(identifierAt("", 0)).toBeNull();
    expect(identifierAt("a + b", 2)).toBeNull();
  });

  it("rejects numeric literals", () => {
    expect(identifierAt("value 123", 7)).toBeNull();
  });

  it("keeps digits and underscores inside an identifier", () => {
    const line = "let snake_case_2 = 1;";
    const start = line.indexOf("snake");
    expect(identifierAt(line, start + 3)).toEqual({ start, end: start + "snake_case_2".length });
  });

  it("handles non-ASCII identifiers", () => {
    const line = "const 常量 = 1;";
    const start = line.indexOf("常量");
    expect(identifierAt(line, start + 1)).toEqual({ start, end: start + 2 });
  });

  it("accepts dollar signs used by JavaScript identifiers", () => {
    const line = "let $el = null;";
    expect(identifierAt(line, 5)).toEqual({ start: 4, end: 7 });
  });
});

describe("wordAtLineOffset", () => {
  it("returns absolute offsets for the line", () => {
    const word = wordAtLineOffset("const value = 1;", 7, 100);
    expect(word).toEqual({ from: 106, to: 111, text: "value" });
  });

  it("returns null when the offset has no adjacent identifier", () => {
    expect(wordAtLineOffset("a + b", 2, 100)).toBeNull();
    expect(wordAtLineOffset("", 0, 100)).toBeNull();
  });
});

describe("resolveSymbolTarget", () => {
  it("maps a location onto document offsets", () => {
    // Line 2 of the document starts at offset 50 and reads "pub fn target() {".
    expect(resolveSymbolTarget(location({ colUtf16: 7, endColUtf16: 13 }), 3, 50, "pub fn target() {")).toEqual({
      from: 57,
      to: 63,
    });
  });

  it("clamps a stale location into the current line", () => {
    // The file shrank since it was indexed, so the columns no longer fit.
    expect(resolveSymbolTarget(location({ colUtf16: 40, endColUtf16: 80 }), 3, 0, "short")).toEqual({
      from: 5,
      to: 5,
    });
  });

  it("returns null for a line that does not exist", () => {
    expect(resolveSymbolTarget(location({ line: 9 }), 2, 0, "x")).toBeNull();
  });

  it("never returns an inverted range", () => {
    const target = resolveSymbolTarget(location({ colUtf16: 4, endColUtf16: 1 }), 1, 0, "abcdefgh");
    expect(target!.to).toBeGreaterThanOrEqual(target!.from);
  });
});

describe("symbolKindLabel", () => {
  it("maps known kinds to compact badges", () => {
    expect(symbolKindLabel("function")).toBe("fn");
    expect(symbolKindLabel("method")).toBe("fn");
    expect(symbolKindLabel("class")).toBe("C");
    expect(symbolKindLabel("interface")).toBe("I");
    expect(symbolKindLabel("module")).toBe("M");
    expect(symbolKindLabel("macro")).toBe("!");
  });

  it("falls back to the first letter for unknown kinds", () => {
    expect(symbolKindLabel("somethingNew")).toBe("S");
    expect(symbolKindLabel("")).toBe("?");
  });
});
