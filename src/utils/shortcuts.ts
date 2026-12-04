import type { RepoStatus } from "../types/ipc";

export type KShortcutAction = "commit" | "commit-push" | "push";
export type CloseAction = "dialog" | "tab" | "none";

export interface ShortcutKeyEvent {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  key: string;
  code?: string;
}

/**
 * Resolves `Cmd/Ctrl + K` chord variants following IntelliJ IDEA conventions:
 * - `Cmd+K`: Commit
 * - `Cmd+Shift+K`: Open Push dialog
 * - `Cmd+Option+K`: Commit & Push (uses `event.code` fallback because macOS Option+K emits `˚`)
 */
export function resolveKShortcut(event: ShortcutKeyEvent): KShortcutAction | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const isK = event.key.toLowerCase() === "k" || (event.altKey && event.code === "KeyK");
  if (!isK) return null;
  if (event.shiftKey && event.altKey) return null;
  if (event.shiftKey) return "push";
  if (event.altKey) return "commit-push";
  return "commit";
}

/**
 * Returns whether the event represents the `Cmd/Ctrl + W` close shortcut.
 */
export function isCloseShortcut(event: ShortcutKeyEvent): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === "w";
}

/**
 * Picks the target to close on `Cmd/Ctrl + W`, never closing the main application window.
 */
export function resolveCloseAction(state: { hasOpenDialog: boolean; activeTabId: string | null }): CloseAction {
  if (state.hasOpenDialog) return "dialog";
  if (state.activeTabId) return "tab";
  return "none";
}

/**
 * Returns whether the Push dialog can be opened for the current repository status.
 */
export function canOpenPushDialog(status: RepoStatus | null, busyAction: string | null): boolean {
  return Boolean(status?.isGitRepo && !status.isDetached && !status.isUnbornHead && !busyAction);
}
