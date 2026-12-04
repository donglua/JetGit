import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "../../test/memoryStorage";
import {
  DEFAULT_EDITOR_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  loadSettings,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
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

describe("settings persistence", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("loads defaults when nothing is stored", () => {
    expect(loadSettings()).toEqual({ uiFontSize: 14, editorFontSize: 14, pullMode: "merge" });
  });
  it("clamps stored font sizes and validates pull mode", () => {
    localStorage.setItem("jetgit.settings", JSON.stringify({ uiFontSize: 99, editorFontSize: 2, pullMode: "weird" }));
    expect(loadSettings()).toEqual({ uiFontSize: MAX_FONT_SIZE, editorFontSize: MIN_FONT_SIZE, pullMode: "merge" });
  });
  it("persists changes", () => {
    useSettingsStore.getState().setUiFontSize(16);
    useSettingsStore.getState().setPullMode("rebase");
    expect(JSON.parse(localStorage.getItem("jetgit.settings")!)).toMatchObject({ uiFontSize: 16, pullMode: "rebase" });
  });
});
