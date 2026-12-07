import { describe, expect, it } from "vitest";
import { fuzzyFilterFiles, fuzzyFilterPrepared, prepareFuzzyFiles, scorePathMatch } from "../fuzzyMatch";

describe("fuzzyMatch", () => {
  const sample = [
    "src/features/workbench/WorkbenchLayout.tsx",
    "src/features/workbench/TabBar.tsx",
    "src/components/ui.tsx",
    "src/utils/tabOps.ts",
    "README.md",
  ];

  it("ranks exact and prefix filename matches ahead of deep path matches", () => {
    const exact = scorePathMatch("README.md", "README.md");
    const prefix = scorePathMatch("src/features/workbench/TabBar.tsx", "tab");
    const pathOnly = scorePathMatch("src/utils/tabOps.ts", "utils/tab");
    expect(exact).not.toBeNull();
    expect(prefix).not.toBeNull();
    expect(pathOnly).not.toBeNull();
    expect(exact!).toBeLessThan(prefix!);
  });

  it("matches subsequence across directory and filename boundaries", () => {
    const filtered = fuzzyFilterFiles(sample, "wbl");
    expect(filtered[0]).toBe("src/features/workbench/WorkbenchLayout.tsx");
  });

  it("filters out non-matching paths and respects limit", () => {
    expect(fuzzyFilterFiles(sample, "zzzzzz")).toEqual([]);
    expect(fuzzyFilterFiles(sample, "", 2)).toEqual(sample.slice(0, 2));
  });

  it("fuzzyFilterPrepared matches fuzzyFilterFiles results without repeated lowercasing", () => {
    const files = ["src/App.tsx", "src/features/editor/SourceEditor.tsx", "README.md"];
    const prepared = prepareFuzzyFiles(files);
    expect(fuzzyFilterPrepared(prepared, "srced", 60)).toEqual(fuzzyFilterFiles(files, "srced", 60));
  });

  it("fuzzyFilterPrepared handles empty queries, whitespace, limits, and tie-breaks", () => {
    const files = [
      "src/b/File.ts",
      "src/a/file.ts",
      "src/A/file.ts",
      "docs/guide.md",
      "root.txt",
    ];
    const prepared = prepareFuzzyFiles(files);
    expect(prepared[0]).toEqual({ path: "src/b/File.ts", lower: "src/b/file.ts", nameStart: 6 });
    expect(prepared[4]).toEqual({ path: "root.txt", lower: "root.txt", nameStart: 0 });
    expect(fuzzyFilterPrepared(prepared, "   ", 3)).toEqual(files.slice(0, 3));
    expect(fuzzyFilterPrepared(prepared, "  FILE.TS ", 60)).toEqual([
      "src/A/file.ts",
      "src/a/file.ts",
      "src/b/File.ts",
    ]);
  });
});
