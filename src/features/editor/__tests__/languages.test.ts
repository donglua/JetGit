import { describe, expect, it } from "vitest";
import { loadLanguageExtension } from "../languages";

describe("loadLanguageExtension", () => {
  it("returns the same cached Promise and Extension for matching extensions", async () => {
    const p1 = loadLanguageExtension("src/a.ts");
    const p2 = loadLanguageExtension("other/B.TS");
    expect(p1).toBe(p2);
    expect(await p1).toBe(await p2);
  });

  it("caches gradle.kts separately from plain kts", async () => {
    const gradle1 = loadLanguageExtension("app/build.gradle.kts");
    const gradle2 = loadLanguageExtension("settings.gradle.kts");
    const kts = loadLanguageExtension("script.kts");

    expect(gradle1).toBe(gradle2);
    expect(gradle1).not.toBe(kts);
    expect(await gradle1).toBe(await gradle2);
    expect(await gradle1).not.toBe(await kts);
  });

  it("caches tsx separately from ts", async () => {
    const ts = loadLanguageExtension("a.ts");
    const tsx = loadLanguageExtension("a.tsx");
    expect(ts).not.toBe(tsx);
    expect(await ts).not.toBe(await tsx);
  });
});
