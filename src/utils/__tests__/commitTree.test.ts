import {
  buildDirectoryTree,
  collectLeafPaths,
  commitFilesToChanges,
  computeCheckStateMap,
  flattenChangeTree,
  getCheckState,
  type ChangeTreeNode,
} from "../commitTree";
import type { FileChange } from "../../types/ipc";
import type { FileSelectionState } from "../diffSelection";

const file = (path: string): FileChange => ({ path, oldPath: null, kind: "modified", indexStatus: ".", worktreeStatus: "M", conflictCode: null });

function collectAllNodes(nodes: ChangeTreeNode[]): ChangeTreeNode[] {
  return nodes.flatMap((node) => [node, ...collectAllNodes(node.children)]);
}

describe("commitTree", () => {
  it("groups files and compacts single-child directory chains", () => {
    const tree = buildDirectoryTree([file("src/main/java/App.kt"), file("src/main/java/ui/View.kt"), file("README.md")]);
    expect(tree[0].name).toBe("src/main/java");
    expect(tree[0].children.map((node) => node.name)).toEqual(["ui", "App.kt"]);
    expect(tree[1].name).toBe("README.md");
  });

  it("computes tri-state selection and collects descendants", () => {
    const root = buildDirectoryTree([file("src/a.txt"), file("src/b.txt")])[0];
    expect(getCheckState(root, {})).toBe("unchecked");
    expect(getCheckState(root, { "src/a.txt": { kind: "full" } })).toBe("indeterminate");
    expect(getCheckState(root, { "src/a.txt": { kind: "partial", selectedLineIndices: [1] }, "src/b.txt": { kind: "full" } })).toBe("indeterminate");
    expect(getCheckState(root, { "src/a.txt": { kind: "full" }, "src/b.txt": { kind: "full" } })).toBe("checked");
    expect(collectLeafPaths(root)).toEqual(["src/a.txt", "src/b.txt"]);
  });

  it("computeCheckStateMap matches getCheckState across multi-level mixed selection states", () => {
    const roots = buildDirectoryTree([
      file("src/main/java/App.kt"),
      file("src/main/java/ui/View.kt"),
      file("src/main/java/ui/Dialog.kt"),
      file("src/main/java/util/Strings.kt"),
      file("docs/guide.md"),
      file("README.md"),
    ]);

    const cases: Record<string, FileSelectionState>[] = [
      {},
      {
        "src/main/java/App.kt": { kind: "full" },
        "src/main/java/ui/View.kt": { kind: "full" },
        "src/main/java/ui/Dialog.kt": { kind: "full" },
        "src/main/java/util/Strings.kt": { kind: "full" },
        "docs/guide.md": { kind: "full" },
        "README.md": { kind: "full" },
      },
      {
        "src/main/java/App.kt": { kind: "none" },
        "src/main/java/ui/View.kt": { kind: "partial", selectedLineIndices: [0] },
        "src/main/java/ui/Dialog.kt": { kind: "none" },
        "src/main/java/util/Strings.kt": { kind: "full" },
        "docs/guide.md": { kind: "partial", selectedLineIndices: [2] },
      },
      {
        "src/main/java/ui/View.kt": { kind: "full" },
        "src/main/java/ui/Dialog.kt": { kind: "full" },
      },
    ];

    for (const selectionMap of cases) {
      const stateMap = computeCheckStateMap(roots, selectionMap);
      for (const node of collectAllNodes(roots)) {
        expect(stateMap.get(node.path)).toBe(getCheckState(node, selectionMap));
      }
    }
  });

  it("flattenChangeTree skips children of collapsed directories and tracks depth", () => {
    const roots = buildDirectoryTree([
      file("src/main/java/App.kt"),
      file("src/main/java/ui/View.kt"),
      file("README.md"),
    ]);

    expect(flattenChangeTree(roots, new Set()).map((r) => [r.node.name, r.depth, r.collapsed])).toEqual([
      ["src/main/java", 0, false],
      ["ui", 1, false],
      ["View.kt", 2, false],
      ["App.kt", 1, false],
      ["README.md", 0, false],
    ]);

    expect(flattenChangeTree(roots, new Set(["src/main/java/ui"])).map((r) => [r.node.name, r.depth, r.collapsed])).toEqual([
      ["src/main/java", 0, false],
      ["ui", 1, true],
      ["App.kt", 1, false],
      ["README.md", 0, false],
    ]);

    expect(flattenChangeTree(roots, new Set(["src/main/java"])).map((r) => [r.node.name, r.depth, r.collapsed])).toEqual([
      ["src/main/java", 0, true],
      ["README.md", 0, false],
    ]);
  });
});

describe("commitFilesToChanges", () => {
  it("maps git status letters to change kinds", () => {
    const changes = commitFilesToChanges([
      { path: "a.ts", oldPath: null, status: "A" },
      { path: "b.ts", oldPath: null, status: "D" },
      { path: "c.ts", oldPath: "old.ts", status: "R100" },
      { path: "d.ts", oldPath: null, status: "M" },
    ]);
    expect(changes.map((change) => change.kind)).toEqual(["added", "deleted", "renamed", "modified"]);
    expect(changes[2]).toMatchObject({ oldPath: "old.ts", indexStatus: "R100", worktreeStatus: "", conflictCode: null });
  });
});
