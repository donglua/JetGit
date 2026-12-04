import { create } from "zustand";
import { isNumber, isRecord, readJson, writeJson } from "../utils/persist";

export const DEFAULT_UI_FONT_SIZE = 14;
export const DEFAULT_EDITOR_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 24;
export type PullMode = "merge" | "rebase";

export interface PersistedSettings { uiFontSize: number; editorFontSize: number; pullMode: PullMode }
const STORAGE_KEY = "jetgit.settings";
const clampFont = (size: number) => Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));

export function loadSettings(): PersistedSettings {
  const raw = readJson<Record<string, unknown>>(STORAGE_KEY, {}, isRecord);
  return {
    uiFontSize: isNumber(raw.uiFontSize) ? clampFont(raw.uiFontSize) : DEFAULT_UI_FONT_SIZE,
    editorFontSize: isNumber(raw.editorFontSize) ? clampFont(raw.editorFontSize) : DEFAULT_EDITOR_FONT_SIZE,
    pullMode: raw.pullMode === "rebase" ? "rebase" : "merge",
  };
}

interface SettingsState extends PersistedSettings {
  setUiFontSize: (fontSize: number) => void;
  setEditorFontSize: (fontSize: number) => void;
  setPullMode: (mode: PullMode) => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  const save = () => { const { uiFontSize, editorFontSize, pullMode } = get(); writeJson(STORAGE_KEY, { uiFontSize, editorFontSize, pullMode }); };
  return {
    ...loadSettings(),
    setUiFontSize: (size) => { set({ uiFontSize: clampFont(size) }); save(); },
    setEditorFontSize: (size) => { set({ editorFontSize: clampFont(size) }); save(); },
    setPullMode: (pullMode) => { set({ pullMode }); save(); },
  };
});
