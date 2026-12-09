import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** True only inside a real Tauri window, where an NSVisualEffectView is installed. */
export function isNativeWindow(): boolean {
  return "__TAURI_INTERNALS__" in window && !("__JETGIT_DEMO__" in window);
}

/**
 * Mirrors the window focus state onto `<html data-window-focused>`.
 *
 * The CSS layer uses that attribute to demote the frame when the window is not
 * frontmost — Finder and Xcode do the same, and it stops a background window
 * from competing with whatever the user is actually looking at.
 *
 * It also sets `<html data-native-frame>`, which is what lets the stylesheet
 * make the frame translucent over macOS vibrancy. That flag must not appear in
 * a browser tab or in the screenshot harness: those have no effect view behind
 * the webview, so a translucent frame would composite over blank white.
 */
export function useWindowFocusSync() {
  useEffect(() => {
    const root = document.documentElement;
    const setFocused = (focused: boolean) => {
      root.dataset.windowFocused = String(focused);
    };
    const native = isNativeWindow();
    if (native) root.dataset.nativeFrame = "true";

    // Browser tabs and the demo mock have no native focus events, so mirroring
    // the DOM keeps the unfocused styling reachable while developing.
    if (!native) {
      setFocused(document.hasFocus());
      const onFocus = () => setFocused(true);
      const onBlur = () => setFocused(false);
      window.addEventListener("focus", onFocus);
      window.addEventListener("blur", onBlur);
      return () => {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("blur", onBlur);
        delete root.dataset.windowFocused;
      };
    }

    // StrictMode mounts, unmounts and re-mounts effects in development, and both
    // IPC calls below resolve asynchronously. `cancelled` makes a late reply from
    // the first mount drop the listener it no longer owns instead of leaking it.
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const appWindow = getCurrentWindow();

    void appWindow.isFocused()
      .then((focused) => {
        if (!cancelled) setFocused(focused);
      })
      .catch(() => undefined);

    void appWindow.onFocusChanged(({ payload: focused }) => {
      if (!cancelled) setFocused(focused);
    })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlisten?.();
      delete root.dataset.windowFocused;
      delete root.dataset.nativeFrame;
    };
  }, []);
}
