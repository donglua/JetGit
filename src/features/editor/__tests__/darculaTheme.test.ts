import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { createEditorTheme, resolveEditorThemeMode } from "../darculaTheme";

describe("darculaTheme", () => {
  it("resolves explicit light and dark themes", () => {
    expect(resolveEditorThemeMode("light")).toBe("light");
    expect(resolveEditorThemeMode("dark")).toBe("dark");
    expect(resolveEditorThemeMode("system")).toBe("dark");
  });

  it("sets CodeMirror dark facet according to theme mode", () => {
    const lightState = EditorState.create({ extensions: [createEditorTheme(false)] });
    const darkState = EditorState.create({ extensions: [createEditorTheme(true)] });

    expect(lightState.facet(EditorView.darkTheme)).toBe(false);
    expect(darkState.facet(EditorView.darkTheme)).toBe(true);
  });

  it("returns stable singleton references for dark and light themes", () => {
    expect(createEditorTheme(true)).toBe(createEditorTheme(true));
    expect(createEditorTheme(false)).toBe(createEditorTheme(false));
    expect(createEditorTheme(true)).not.toBe(createEditorTheme(false));
  });
});
