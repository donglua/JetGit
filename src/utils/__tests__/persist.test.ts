import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "../../test/memoryStorage";
import { isBoolean, isNumber, isRecord, readJson, writeJson } from "../persist";

describe("persist", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("returns fallback when key is missing", () => {
    expect(readJson("missing", 5, isNumber)).toBe(5);
  });
  it("round-trips valid values", () => {
    writeJson("n", 42);
    expect(readJson("n", 0, isNumber)).toBe(42);
  });
  it("returns fallback for invalid JSON", () => {
    localStorage.setItem("bad", "{oops");
    expect(readJson("bad", true, isBoolean)).toBe(true);
  });
  it("returns fallback when validator rejects", () => {
    writeJson("s", "text");
    expect(readJson("s", 1, isNumber)).toBe(1);
  });
  it("rejects NaN and non-records", () => {
    expect(isNumber(Number.NaN)).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord({ a: 1 })).toBe(true);
  });
  it("is a no-op without localStorage", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("localStorage", undefined);
    expect(() => writeJson("x", 1)).not.toThrow();
    expect(readJson("x", 7, isNumber)).toBe(7);
  });
});
