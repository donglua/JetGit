import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_EDITOR_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  useSettingsStore,
} from "../settingsStore";

describe("settingsStore font sizes", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      uiFontSize: DEFAULT_UI_FONT_SIZE,
      editorFontSize: DEFAULT_EDITOR_FONT_SIZE,
    });
  });

  it("uses independent default font sizes", () => {
    const state = useSettingsStore.getState();
    expect(state.uiFontSize).toBe(14);
    expect(state.editorFontSize).toBe(14);
  });

  it("updates UI and editor font sizes independently", () => {
    useSettingsStore.getState().setUiFontSize(16);
    expect(useSettingsStore.getState().uiFontSize).toBe(16);
    expect(useSettingsStore.getState().editorFontSize).toBe(14);

    useSettingsStore.getState().setEditorFontSize(18);
    expect(useSettingsStore.getState().uiFontSize).toBe(16);
    expect(useSettingsStore.getState().editorFontSize).toBe(18);
  });
});
