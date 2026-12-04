import { describe, expect, it } from "vitest";
import { fuzzyFilterFiles, scorePathMatch } from "../fuzzyMatch";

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
});
