import { describe, expect, it } from "vitest";
import { ancestorDirs, baseName, parentHint } from "../paths";

describe("paths", () => {
  it("baseName", () => {
    expect(baseName("/Users/me/proj/app")).toBe("app");
    expect(baseName("/Users/me/proj/app/")).toBe("app");
  });
  it("parentHint", () => {
    expect(parentHint("/Users/me/proj/app")).toBe("…/me/proj");
    expect(parentHint("/a/app")).toBe("/a");
    expect(parentHint("/app")).toBe("/");
  });
  it("ancestorDirs", () => {
    expect(ancestorDirs("src/a/b.ts")).toEqual(["src", "src/a"]);
    expect(ancestorDirs("README.md")).toEqual([]);
  });
});
