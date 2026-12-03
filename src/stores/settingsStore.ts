import { create } from "zustand";

export const DEFAULT_UI_FONT_SIZE = 14;
export const DEFAULT_EDITOR_FONT_SIZE = 14;

interface SettingsState {
  uiFontSize: number;
  editorFontSize: number;
  setUiFontSize: (fontSize: number) => void;
  setEditorFontSize: (fontSize: number) => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  uiFontSize: DEFAULT_UI_FONT_SIZE,
  editorFontSize: DEFAULT_EDITOR_FONT_SIZE,
  setUiFontSize: (uiFontSize) => set({ uiFontSize }),
  setEditorFontSize: (editorFontSize) => set({ editorFontSize }),
}));
