import { describe, expect, it } from "vitest";
import type { DirEntry } from "../../types/ipc";
import { flattenProjectTree } from "../projectTreeRows";

const entry = (name: string, relPath: string, isDir: boolean): DirEntry => ({
  name,
  relPath,
  isDir,
  isIgnored: false,
  isHidden: false,
});

describe("flattenProjectTree", () => {
  it("flattens only expanded branches with exact depth", () => {
    const children: Record<string, DirEntry[]> = {
      "": [
        entry("src", "src", true),
        entry("README.md", "README.md", false),
      ],
      src: [
        entry("utils", "src/utils", true),
        entry("main.ts", "src/main.ts", false),
      ],
      "src/utils": [
        entry("tree.ts", "src/utils/tree.ts", false),
      ],
    };

    expect(flattenProjectTree(children, new Set()).map((r) => [r.entry.relPath, r.depth, r.expanded])).toEqual([
      ["src", 0, false],
      ["README.md", 0, false],
    ]);

    expect(flattenProjectTree(children, new Set(["src"])).map((r) => [r.entry.relPath, r.depth, r.expanded])).toEqual([
      ["src", 0, true],
      ["src/utils", 1, false],
      ["src/main.ts", 1, false],
      ["README.md", 0, false],
    ]);

    expect(flattenProjectTree(children, new Set(["src", "src/utils"])).map((r) => [r.entry.relPath, r.depth, r.expanded])).toEqual([
      ["src", 0, true],
      ["src/utils", 1, true],
      ["src/utils/tree.ts", 2, false],
      ["src/main.ts", 1, false],
      ["README.md", 0, false],
    ]);
  });

  it("handles unloaded expanded directories and cyclic references safely", () => {
    const unloaded = flattenProjectTree(
      { "": [entry("src", "src", true)] },
      new Set(["src"]),
    );
    expect(unloaded.map((r) => [r.entry.relPath, r.depth, r.expanded])).toEqual([
      ["src", 0, true],
    ]);

    const cyclic: Record<string, DirEntry[]> = {
      "": [entry("a", "a", true)],
      a: [entry("a", "a", true), entry("file.ts", "a/file.ts", false)],
    };
    expect(flattenProjectTree(cyclic, new Set(["a"])).map((r) => [r.entry.relPath, r.depth])).toEqual([
      ["a", 0],
      ["a", 1],
      ["a/file.ts", 1],
    ]);
  });
});
