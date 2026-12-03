import type { CSSProperties } from "react";
import WorkbenchLayout from "./features/workbench/WorkbenchLayout";
import { useSettingsStore } from "./stores/settingsStore";

export default function App() {
  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const editorFontSize = useSettingsStore((state) => state.editorFontSize);
  const fontSizeStyle = {
    "--ui-font-size": `${uiFontSize}px`,
    "--editor-font-size": `${editorFontSize}px`,
    fontSize: `${uiFontSize}px`,
  } as CSSProperties;

  return <div className="h-full" style={fontSizeStyle}><WorkbenchLayout /></div>;
}
