import { useEffect, type CSSProperties } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "./api/tauri";
import WorkbenchLayout from "./features/workbench/WorkbenchLayout";
import { isNativeWindow, useWindowFocusSync } from "./hooks/useWindowFocusSync";
import { useSettingsStore } from "./stores/settingsStore";

export default function App() {
  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const editorFontSize = useSettingsStore((state) => state.editorFontSize);
  const theme = useSettingsStore((state) => state.theme);
  const gitExecutable = useSettingsStore((state) => state.gitExecutable);
  useWindowFocusSync();

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const resolved = theme === "system" ? (media.matches ? "light" : "dark") : theme;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    // Keep the native macOS NSWindow appearance (and NSVisualEffectMaterialSidebar)
    // aligned with the app theme so a dark theme on Light-mode macOS never
    // composites over a bright white frosted sidebar.
    if (isNativeWindow()) {
      void getCurrentWindow()
        .setTheme(theme === "system" ? null : theme)
        .then(apply)
        .catch(() => undefined);
    }
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    if (gitExecutable) {
      void api.setGitExecutable(gitExecutable).catch(() => undefined);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fontSizeStyle = {
    "--ui-font-size": `${uiFontSize}px`,
    "--editor-font-size": `${editorFontSize}px`,
    fontSize: `${uiFontSize}px`,
  } as CSSProperties;

  return <div className="h-full" style={fontSizeStyle}><WorkbenchLayout /></div>;
}
