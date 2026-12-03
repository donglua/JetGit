import { buildDirectoryTree, collectLeafPaths, getCheckState } from "../commitTree";
import type { FileChange } from "../../types/ipc";

const file = (path: string): FileChange => ({ path, oldPath: null, kind: "modified", indexStatus: ".", worktreeStatus: "M", conflictCode: null });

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
});
