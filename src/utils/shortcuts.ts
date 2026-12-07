import type { ConfirmOptions } from "../stores/dialogStore";
import type { RepoStatus } from "../types/ipc";
import { describeBusyAction } from "./busyLabel";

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
 * Returns whether the event represents the `Cmd/Ctrl + N` new-window shortcut.
 */
export function isNewWindowShortcut(event: ShortcutKeyEvent): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === "n";
}

/**
 * Returns whether the event represents the `Cmd/Ctrl + E` recent-files shortcut.
 */
export function isRecentFilesShortcut(event: ShortcutKeyEvent): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === "e";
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

/**
 * Returns confirmation options before closing the main application window (or a
 * single window, when `scope` is `"window"`) when there are unsaved edits or an
 * active Git operation; returns `null` when closing is safe.
 */
export function resolveExitConfirmation(state: {
  dirtyPaths: string[];
  busyAction: string | null;
  scope?: "window" | "quit";
}): ConfirmOptions | null {
  const { dirtyPaths, busyAction, scope = "quit" } = state;
  const isWindow = scope === "window";
  const busyDescription = describeBusyAction(busyAction);
  if (!dirtyPaths.length && !busyDescription) return null;
  if (dirtyPaths.length && busyDescription) {
    return {
      title: isWindow ? "Close window?" : "Quit JetGit?",
      message: `${dirtyPaths.length} file${dirtyPaths.length === 1 ? "" : "s"} ha${dirtyPaths.length === 1 ? "s" : "ve"} unsaved changes, and ${busyDescription.toLowerCase()}`,
      confirmLabel: isWindow ? "Close Anyway" : "Quit Anyway",
      danger: true,
    };
  }
  if (dirtyPaths.length) {
    return {
      title: isWindow ? "Close window?" : "Discard unsaved changes and quit?",
      message: dirtyPaths.length === 1
        ? `${dirtyPaths[0]} has unsaved changes.`
        : `${dirtyPaths.length} files have unsaved changes.`,
      confirmLabel: isWindow ? "Discard & Close" : "Discard & Quit",
      danger: true,
    };
  }
  return {
    title: "Git operation in progress",
    message: `${busyDescription} Closing now may interrupt the running operation.`,
    confirmLabel: isWindow ? "Close Anyway" : "Quit Anyway",
    danger: true,
  };
}
