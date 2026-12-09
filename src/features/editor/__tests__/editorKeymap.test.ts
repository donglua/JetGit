import { defaultKeymap } from "@codemirror/commands";
import { describe, expect, it } from "vitest";
import { editorDefaultKeymap, WORKBENCH_RESERVED_EDITOR_KEYS } from "../editorKeymap";

describe("editorDefaultKeymap", () => {
  it("excludes Shift-Mod-k so Push does not trigger CodeMirror deleteLine", () => {
    expect(defaultKeymap.some((binding) => binding.key === "Shift-Mod-k")).toBe(true);
    expect(editorDefaultKeymap.some((binding) => binding.key && WORKBENCH_RESERVED_EDITOR_KEYS.has(binding.key))).toBe(false);
  });

  it("retains standard editing bindings such as Mod-Enter and selectAll", () => {
    expect(editorDefaultKeymap.some((binding) => binding.key === "Mod-Enter")).toBe(true);
    expect(editorDefaultKeymap.some((binding) => binding.key === "Mod-a")).toBe(true);
  });
});
