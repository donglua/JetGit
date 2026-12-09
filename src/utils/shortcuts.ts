import type { ConfirmOptions } from "../stores/dialogStore";
import type { RepoStatus } from "../types/ipc";
import { describeBusyAction } from "./busyLabel";
import { isMacPlatform } from "./platform";

export type KShortcutAction = "commit" | "commit-push" | "push";
export type CommitComposerAction =
  | "commit"
  | "commit-push"
  | "history-prev"
  | "history-next"
  | "toggle-amend"
  | "ai-generate"
  | "close-history";
export type CloseAction = "dialog" | "tab" | "none";
export type WorkbenchShortcutAction =
  | { type: "new-window" }
  | { type: "close" }
  | { type: "recent-files" }
  | { type: "toggle-sidebar"; mode: "project" | "stash" | "commit" }
  | { type: "toggle-log" }
  | { type: "toggle-ai-review" }
  | { type: "quick-open" }
  | { type: "open-repo" }
  | { type: "find-in-files" }
  | { type: "save" }
  | { type: "settings" }
  | { type: "k-action"; action: KShortcutAction };

export interface ShortcutKeyEvent {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  key: string;
  code?: string;
}

export interface CommitComposerKeyEvent extends ShortcutKeyEvent {
  isComposing?: boolean;
  keyCode?: number;
}

export interface WorkbenchKeyEvent extends CommitComposerKeyEvent {
  defaultPrevented?: boolean;
}

export interface CommitHistoryNavigationState {
  index: number;
  draft: string;
}

/**
 * Returns whether the platform primary shortcut modifier (`Cmd` on macOS,
 * `Ctrl` elsewhere) is pressed exclusively. On macOS this leaves `Ctrl+<key>`
 * free for Cocoa/Emacs editor bindings (e.g. `Ctrl+K`, `Ctrl+P`, `Ctrl+N`).
 */
export function hasPrimaryModifier(
  event: Pick<ShortcutKeyEvent, "metaKey" | "ctrlKey">,
  isMac: boolean = isMacPlatform(),
): boolean {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function isComposingEvent(event: CommitComposerKeyEvent): boolean {
  return Boolean(event.isComposing || event.key === "Process" || event.keyCode === 229);
}

/**
 * Resolves `Cmd/Ctrl + K` chord variants following IntelliJ IDEA conventions:
 * - `Cmd+K`: Commit
 * - `Cmd+Shift+K`: Open Push dialog
 * - `Cmd+Option+K`: Commit & Push (uses `event.code` fallback because macOS Option+K emits `˚`)
 */
export function resolveKShortcut(
  event: ShortcutKeyEvent,
  isMac: boolean = isMacPlatform(),
): KShortcutAction | null {
  if (!hasPrimaryModifier(event, isMac)) return null;
  const isK = event.key.toLowerCase() === "k" || (event.altKey && event.code === "KeyK");
  if (!isK) return null;
  if (event.shiftKey && event.altKey) return null;
  if (event.shiftKey) return "push";
  if (event.altKey) return "commit-push";
  return "commit";
}

/**
 * Resolves shortcuts scoped to the Commit composer:
 * - `Cmd/Ctrl + Enter`: Commit
 * - `Shift+Cmd/Ctrl + Enter` or `Alt+Cmd/Ctrl + Enter`: Commit & Push
 * - `Alt + Up/Down`: Cycle recent commit messages
 * - `Alt + A`: Toggle Amend (uses `event.code` fallback because macOS Option+A emits `å`)
 * - `Alt + G`: Generate the commit message with AI (uses `event.code` fallback because macOS
 *   Option+G emits `©`)
 * - `Escape`: Close the History menu when open
 */
export function resolveCommitComposerShortcut(
  event: CommitComposerKeyEvent,
  options?: { historyOpen?: boolean; isMac?: boolean },
): CommitComposerAction | null {
  if (isComposingEvent(event)) return null;

  const isMac = options?.isMac ?? isMacPlatform();
  const hasPrimary = hasPrimaryModifier(event, isMac);
  const hasAnyCmdOrCtrl = event.metaKey || event.ctrlKey;

  if (event.key === "Escape" || event.code === "Escape") {
    return options?.historyOpen && !hasAnyCmdOrCtrl && !event.altKey && !event.shiftKey ? "close-history" : null;
  }

  const isEnter = event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter";
  if (isEnter) {
    if (!hasPrimary || (event.shiftKey && event.altKey)) return null;
    return event.shiftKey || event.altKey ? "commit-push" : "commit";
  }

  if (event.altKey && !hasAnyCmdOrCtrl && !event.shiftKey) {
    if (event.key === "ArrowUp" || event.code === "ArrowUp") return "history-prev";
    if (event.key === "ArrowDown" || event.code === "ArrowDown") return "history-next";
    if (event.key.toLowerCase() === "a" || event.code === "KeyA") return "toggle-amend";
    if (event.key.toLowerCase() === "g" || event.code === "KeyG") return "ai-generate";
  }

  return null;
}

/**
 * Steps through recent commit messages while preserving the user's unsaved draft.
 */
export function stepCommitHistory(
  state: CommitHistoryNavigationState,
  direction: "prev" | "next",
  currentMessage: string,
  recentMessages: readonly string[],
): { state: CommitHistoryNavigationState; message: string } | null {
  if (recentMessages.length === 0) return null;

  if (direction === "prev") {
    if (state.index < 0) {
      return { state: { index: 0, draft: currentMessage }, message: recentMessages[0]! };
    }
    if (state.index >= recentMessages.length - 1) return null;
    const nextIndex = state.index + 1;
    return { state: { index: nextIndex, draft: state.draft }, message: recentMessages[nextIndex]! };
  }

  if (state.index < 0) return null;
  if (state.index === 0) {
    return { state: { index: -1, draft: "" }, message: state.draft };
  }
  const nextIndex = state.index - 1;
  return { state: { index: nextIndex, draft: state.draft }, message: recentMessages[nextIndex]! };
}

/**
 * Returns whether the event represents the `Cmd/Ctrl + W` close shortcut.
 */
export function isCloseShortcut(
  event: ShortcutKeyEvent,
  isMac: boolean = isMacPlatform(),
): boolean {
  if (!hasPrimaryModifier(event, isMac)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === "w";
}

/**
 * Returns whether the event represents the `Cmd/Ctrl + N` new-window shortcut.
 */
export function isNewWindowShortcut(
  event: ShortcutKeyEvent,
  isMac: boolean = isMacPlatform(),
): boolean {
  if (!hasPrimaryModifier(event, isMac)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === "n";
}

/**
 * Returns whether the event represents the `Cmd/Ctrl + E` recent-files shortcut.
 */
export function isRecentFilesShortcut(
  event: ShortcutKeyEvent,
  isMac: boolean = isMacPlatform(),
): boolean {
  if (!hasPrimaryModifier(event, isMac)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === "e";
}

/**
 * Returns whether the event represents the `Cmd/Ctrl + 8` AI Review panel toggle.
 * The digit row is used so the shortcut cannot collide with WebView reload, which
 * takes `Cmd/Ctrl + R` in this host.
 */
export function isToggleAiReviewShortcut(
  event: ShortcutKeyEvent,
  isMac: boolean = isMacPlatform(),
): boolean {
  if (!hasPrimaryModifier(event, isMac)) return false;
  if (event.shiftKey || event.altKey) return false;
  return event.key === "8" || event.code === "Digit8";
}

/**
 * Resolves global workbench shortcuts handled in window capture phase so
 * overlapping CodeMirror bindings (such as `Shift+Mod+K` -> `deleteLine`) never
 * execute alongside a workbench action. Returns `null` for non-matching chords,
 * IME composition events, `Ctrl+<key>` on macOS, and `Mod+E` while Recent Files
 * is already open (letting the dialog cycle its selection).
 */
export function resolveWorkbenchShortcut(
  event: WorkbenchKeyEvent,
  options?: { isMac?: boolean; recentFilesVisible?: boolean; hasActiveRepo?: boolean },
): WorkbenchShortcutAction | null {
  if (event.defaultPrevented || isComposingEvent(event)) return null;
  const isMac = options?.isMac ?? isMacPlatform();
  if (!hasPrimaryModifier(event, isMac)) return null;
  const hasActiveRepo = options?.hasActiveRepo ?? true;

  if (isNewWindowShortcut(event, isMac)) return { type: "new-window" };
  if (isCloseShortcut(event, isMac)) return { type: "close" };
  if (isRecentFilesShortcut(event, isMac)) {
    if (options?.recentFilesVisible || !hasActiveRepo) return null;
    return { type: "recent-files" };
  }
  if (isToggleAiReviewShortcut(event, isMac)) {
    return hasActiveRepo ? { type: "toggle-ai-review" } : null;
  }

  const kAction = resolveKShortcut(event, isMac);
  if (kAction) {
    return hasActiveRepo ? { type: "k-action", action: kAction } : null;
  }

  const key = event.key.toLowerCase();
  if (!event.shiftKey && !event.altKey) {
    if (key === "1") return { type: "toggle-sidebar", mode: "project" };
    if (key === "2") return { type: "toggle-sidebar", mode: "stash" };
    if (key === "0") return { type: "toggle-sidebar", mode: "commit" };
    if (key === "9") return { type: "toggle-log" };
    if (key === "p") return hasActiveRepo ? { type: "quick-open" } : null;
    if (key === "o") return { type: "open-repo" };
    if (key === "s") return { type: "save" };
    if (key === ",") return { type: "settings" };
  }

  if (event.shiftKey && !event.altKey) {
    if (key === "o") return hasActiveRepo ? { type: "quick-open" } : null;
    if (key === "f") return hasActiveRepo ? { type: "find-in-files" } : null;
  }

  return null;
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
