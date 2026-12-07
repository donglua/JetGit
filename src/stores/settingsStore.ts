import { create } from "zustand";
import { isNumber, isRecord, readJson, writeJson } from "../utils/persist";

export const DEFAULT_UI_FONT_SIZE = 14;
export const DEFAULT_EDITOR_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 24;
export type PullMode = "merge" | "rebase";
export type ThemeMode = "dark" | "light" | "system";
export type SettingsTab = "appearance" | "git" | "ai" | "shortcuts";

export interface PersistedSettings {
  uiFontSize: number;
  editorFontSize: number;
  pullMode: PullMode;
  theme: ThemeMode;
  gitExecutable: string;
}
const STORAGE_KEY = "jetgit.settings";
const clampFont = (size: number) => Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));

export function loadSettings(): PersistedSettings {
  const raw = readJson<Record<string, unknown>>(STORAGE_KEY, {}, isRecord);
  return {
    uiFontSize: isNumber(raw.uiFontSize) ? clampFont(raw.uiFontSize) : DEFAULT_UI_FONT_SIZE,
    editorFontSize: isNumber(raw.editorFontSize) ? clampFont(raw.editorFontSize) : DEFAULT_EDITOR_FONT_SIZE,
    pullMode: raw.pullMode === "rebase" ? "rebase" : "merge",
    theme: raw.theme === "light" || raw.theme === "system" ? raw.theme : "dark",
    gitExecutable: typeof raw.gitExecutable === "string" ? raw.gitExecutable.trim() : "",
  };
}

interface SettingsState extends PersistedSettings {
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  setUiFontSize: (fontSize: number) => void;
  setEditorFontSize: (fontSize: number) => void;
  setPullMode: (mode: PullMode) => void;
  setTheme: (theme: ThemeMode) => void;
  setGitExecutable: (path: string) => void;
  resetDefaults: () => void;
  setSettingsOpen: (open: boolean) => void;
  /** Opens Settings, optionally on a specific page (e.g. from "Setup AI"). */
  openSettings: (tab?: SettingsTab) => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  const save = () => {
    const { uiFontSize, editorFontSize, pullMode, theme, gitExecutable } = get();
    writeJson(STORAGE_KEY, { uiFontSize, editorFontSize, pullMode, theme, gitExecutable });
  };
  return {
    ...loadSettings(),
    settingsOpen: false,
    settingsTab: "appearance",
    setUiFontSize: (size) => { set({ uiFontSize: clampFont(size) }); save(); },
    setEditorFontSize: (size) => { set({ editorFontSize: clampFont(size) }); save(); },
    setPullMode: (pullMode) => { set({ pullMode }); save(); },
    setTheme: (theme) => { set({ theme }); save(); },
    setGitExecutable: (path) => { set({ gitExecutable: path.trim() }); save(); },
    resetDefaults: () => {
      set({
        uiFontSize: DEFAULT_UI_FONT_SIZE,
        editorFontSize: DEFAULT_EDITOR_FONT_SIZE,
        pullMode: "merge",
        theme: "dark",
        gitExecutable: "",
      });
      save();
    },
    setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
    openSettings: (tab = "appearance") => set({ settingsOpen: true, settingsTab: tab }),
  };
});
