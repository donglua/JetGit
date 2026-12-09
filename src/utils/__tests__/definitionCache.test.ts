import { describe, expect, it } from "vitest";
import type { SymbolLocation } from "../../types/ipc";
import { DefinitionQueryCache } from "../definitionCache";

const hit = (name: string): SymbolLocation => ({
  filePath: "src/a.ts",
  name,
  kind: "function",
  isDefinition: true,
  line: 0,
  colUtf16: 0,
  endColUtf16: 1,
  preview: `function ${name}()`,
});

describe("DefinitionQueryCache", () => {
  it("serves a repeated query from the cache", () => {
    const cache = new DefinitionQueryCache();
    const results = [hit("a")];
    cache.set("a", "src/a.ts", results);
    expect(cache.get("a", "src/a.ts")).toBe(results);
  });

  it("misses once the entry expires", () => {
    const cache = new DefinitionQueryCache(8, 1_000);
    cache.set("a", null, [hit("a")], 1_000);
    expect(cache.get("a", null, 1_500)).not.toBeNull();
    // Exactly at the deadline the entry is already stale.
    expect(cache.get("a", null, 2_000)).toBeNull();
    expect(cache.size).toBe(0);
  });

  it("separates entries by the current file, since ranking depends on it", () => {
    const cache = new DefinitionQueryCache();
    cache.set("a", "src/one.ts", [hit("one")]);
    expect(cache.get("a", "src/two.ts")).toBeNull();
    expect(cache.get("a", "src/one.ts")).not.toBeNull();
  });

  it("evicts the least recently used entry past capacity", () => {
    const cache = new DefinitionQueryCache(2);
    cache.set("first", null, [hit("first")]);
    cache.set("second", null, [hit("second")]);
    // Touch the first entry so the second becomes the oldest.
    expect(cache.get("first", null)).not.toBeNull();
    cache.set("third", null, [hit("third")]);

    expect(cache.get("second", null)).toBeNull();
    expect(cache.get("first", null)).not.toBeNull();
    expect(cache.get("third", null)).not.toBeNull();
  });

  it("clears everything when the index changes", () => {
    const cache = new DefinitionQueryCache();
    cache.set("a", null, [hit("a")]);
    cache.set("b", null, [hit("b")]);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("a", null)).toBeNull();
  });

  it("caches an empty result so a miss is not re-queried", () => {
    const cache = new DefinitionQueryCache();
    cache.set("nothing", null, []);
    expect(cache.get("nothing", null)).toEqual([]);
  });

  it("ignores writes from an epoch that predates clear()", () => {
    const cache = new DefinitionQueryCache();
    const epochBefore = cache.epoch;
    cache.clear();
    expect(cache.epoch).toBeGreaterThan(epochBefore);
    cache.set("stale", null, [hit("stale")], Date.now(), epochBefore);
    expect(cache.get("stale", null)).toBeNull();
  });
});