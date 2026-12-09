import { describe, expect, it } from "vitest";
import type { RepoStatus } from "../../types/ipc";
import {
  canOpenPushDialog,
  hasPrimaryModifier,
  isCloseShortcut,
  isNewWindowShortcut,
  isRecentFilesShortcut,
  isToggleAiReviewShortcut,
  resolveCloseAction,
  resolveCommitComposerShortcut,
  resolveExitConfirmation,
  resolveKShortcut,
  resolveWorkbenchShortcut,
  stepCommitHistory,
} from "../shortcuts";

const baseEvent = {
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  key: "k",
  code: "KeyK",
};

const baseStatus: RepoStatus = {
  isGitRepo: true,
  repoRoot: "/tmp/repo",
  branch: "main",
  headOid: "abc1234",
  isDetached: false,
  isUnbornHead: false,
  upstream: "origin/main",
  state: "normal",
  ahead: 1,
  behind: 0,
  changes: [],
  untracked: [],
  conflicts: [],
};

describe("hasPrimaryModifier", () => {
  it("accepts only Cmd on macOS and only Ctrl elsewhere", () => {
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false }, true)).toBe(true);
    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true }, true)).toBe(false);
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: true }, true)).toBe(false);

    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true }, false)).toBe(true);
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false }, false)).toBe(false);
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: true }, false)).toBe(false);
  });
});

describe("resolveKShortcut", () => {
  it("maps Cmd+K on macOS and Ctrl+K elsewhere to commit", () => {
    expect(resolveKShortcut({ ...baseEvent, metaKey: true }, true)).toBe("commit");
    expect(resolveKShortcut({ ...baseEvent, ctrlKey: true, key: "K" }, true)).toBeNull();
    expect(resolveKShortcut({ ...baseEvent, ctrlKey: true, key: "K" }, false)).toBe("commit");
    expect(resolveKShortcut({ ...baseEvent, metaKey: true }, false)).toBeNull();
  });

  it("maps Shift+Mod+K to push", () => {
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "K" }, true)).toBe("push");
    expect(resolveKShortcut({ ...baseEvent, ctrlKey: true, shiftKey: true, key: "k" }, false)).toBe("push");
  });

  it("maps Cmd+Option+K to commit-push including macOS Option+K dead character", () => {
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "˚", code: "KeyK" }, true)).toBe("commit-push");
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "k" }, true)).toBe("commit-push");
  });

  it("ignores unrelated keys, missing primary modifier, or combined Shift+Option+K", () => {
    expect(resolveKShortcut(baseEvent, true)).toBeNull();
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, key: "p", code: "KeyP" }, true)).toBeNull();
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, shiftKey: true, altKey: true }, true)).toBeNull();
  });
});

describe("canOpenPushDialog", () => {
  it("allows opening only for an idle normal git repo with a branch HEAD", () => {
    expect(canOpenPushDialog(baseStatus, null)).toBe(true);
    expect(canOpenPushDialog(null, null)).toBe(false);
    expect(canOpenPushDialog({ ...baseStatus, isGitRepo: false }, null)).toBe(false);
    expect(canOpenPushDialog({ ...baseStatus, isDetached: true }, null)).toBe(false);
    expect(canOpenPushDialog({ ...baseStatus, isUnbornHead: true }, null)).toBe(false);
    expect(canOpenPushDialog(baseStatus, "push")).toBe(false);
  });
});

describe("isCloseShortcut", () => {
  it("matches Cmd+W on macOS and Ctrl+W elsewhere without extra modifiers", () => {
    expect(isCloseShortcut({ ...baseEvent, metaKey: true, key: "w", code: "KeyW" }, true)).toBe(true);
    expect(isCloseShortcut({ ...baseEvent, ctrlKey: true, key: "W", code: "KeyW" }, true)).toBe(false);
    expect(isCloseShortcut({ ...baseEvent, ctrlKey: true, key: "W", code: "KeyW" }, false)).toBe(true);
    expect(isCloseShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "w" }, true)).toBe(false);
    expect(isCloseShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "w" }, true)).toBe(false);
    expect(isCloseShortcut({ ...baseEvent, key: "w" }, true)).toBe(false);
  });
});

describe("resolveCloseAction", () => {
  it("prioritizes open dialogs, then active tab, otherwise does nothing", () => {
    expect(resolveCloseAction({ hasOpenDialog: true, activeTabId: "tab-1" })).toBe("dialog");
    expect(resolveCloseAction({ hasOpenDialog: false, activeTabId: "tab-1" })).toBe("tab");
    expect(resolveCloseAction({ hasOpenDialog: false, activeTabId: null })).toBe("none");
  });
});

describe("isNewWindowShortcut", () => {
  it("matches Cmd+N on macOS and Ctrl+N elsewhere without extra modifiers", () => {
    expect(isNewWindowShortcut({ ...baseEvent, metaKey: true, key: "n", code: "KeyN" }, true)).toBe(true);
    expect(isNewWindowShortcut({ ...baseEvent, ctrlKey: true, key: "N", code: "KeyN" }, true)).toBe(false);
    expect(isNewWindowShortcut({ ...baseEvent, ctrlKey: true, key: "N", code: "KeyN" }, false)).toBe(true);
    expect(isNewWindowShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "n", code: "KeyN" }, true)).toBe(false);
    expect(isNewWindowShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "n", code: "KeyN" }, true)).toBe(false);
    expect(isNewWindowShortcut({ ...baseEvent, key: "n", code: "KeyN" }, true)).toBe(false);
    expect(isNewWindowShortcut({ ...baseEvent, metaKey: true, key: "m", code: "KeyM" }, true)).toBe(false);
  });
});

describe("isRecentFilesShortcut", () => {
  it("matches Cmd+E on macOS and Ctrl+E elsewhere without extra modifiers", () => {
    expect(isRecentFilesShortcut({ ...baseEvent, metaKey: true, key: "e", code: "KeyE" }, true)).toBe(true);
    expect(isRecentFilesShortcut({ ...baseEvent, ctrlKey: true, key: "E", code: "KeyE" }, true)).toBe(false);
    expect(isRecentFilesShortcut({ ...baseEvent, ctrlKey: true, key: "E", code: "KeyE" }, false)).toBe(true);
    expect(isRecentFilesShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "e", code: "KeyE" }, true)).toBe(false);
    expect(isRecentFilesShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "e", code: "KeyE" }, true)).toBe(false);
    expect(isRecentFilesShortcut({ ...baseEvent, key: "e", code: "KeyE" }, true)).toBe(false);
    expect(isRecentFilesShortcut({ ...baseEvent, metaKey: true, key: "p", code: "KeyP" }, true)).toBe(false);
  });
});

describe("isToggleAiReviewShortcut", () => {
  it("matches Cmd+8 on macOS and Ctrl+8 elsewhere without extra modifiers", () => {
    expect(isToggleAiReviewShortcut({ ...baseEvent, metaKey: true, key: "8", code: "Digit8" }, true)).toBe(true);
    expect(isToggleAiReviewShortcut({ ...baseEvent, ctrlKey: true, key: "8", code: "Digit8" }, true)).toBe(false);
    expect(isToggleAiReviewShortcut({ ...baseEvent, ctrlKey: true, key: "8", code: "Digit8" }, false)).toBe(true);
    expect(isToggleAiReviewShortcut({ ...baseEvent, metaKey: true, key: "*", code: "Digit8" }, true)).toBe(true);
    expect(isToggleAiReviewShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "*", code: "Digit8" }, true)).toBe(false);
    expect(isToggleAiReviewShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "8", code: "Digit8" }, true)).toBe(false);
    expect(isToggleAiReviewShortcut({ ...baseEvent, key: "8", code: "Digit8" }, true)).toBe(false);
    expect(isToggleAiReviewShortcut({ ...baseEvent, metaKey: true, key: "9", code: "Digit9" }, true)).toBe(false);
  });
});

describe("resolveWorkbenchShortcut", () => {
  it("resolves global shortcuts using the platform primary modifier", () => {
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "s" }, { isMac: true })).toEqual({ type: "save" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "K" }, { isMac: true })).toEqual({ type: "k-action", action: "push" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, ctrlKey: true, shiftKey: true, key: "k" }, { isMac: false })).toEqual({ type: "k-action", action: "push" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "1" }, { isMac: true })).toEqual({ type: "toggle-sidebar", mode: "project" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "2" }, { isMac: true })).toEqual({ type: "toggle-sidebar", mode: "stash" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "0" }, { isMac: true })).toEqual({ type: "toggle-sidebar", mode: "commit" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "9" }, { isMac: true })).toEqual({ type: "toggle-log" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "p" }, { isMac: true })).toEqual({ type: "quick-open" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "O" }, { isMac: true })).toEqual({ type: "quick-open" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "o" }, { isMac: true })).toEqual({ type: "open-repo" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "F" }, { isMac: true })).toEqual({ type: "find-in-files" });
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "," }, { isMac: true })).toEqual({ type: "settings" });
  });

  it("leaves macOS Ctrl+<key> Emacs bindings and CodeMirror Mod+F untouched", () => {
    for (const key of ["k", "p", "n", "e", "o", "s", "w", "1"]) {
      expect(resolveWorkbenchShortcut({ ...baseEvent, ctrlKey: true, key }, { isMac: true })).toBeNull();
    }
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "f" }, { isMac: true })).toBeNull();
  });

  it("rejects unintended extra modifiers on single-modifier shortcuts", () => {
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "S", code: "KeyS" }, { isMac: true })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "s", code: "KeyS" }, { isMac: true })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "P", code: "KeyP" }, { isMac: true })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, ctrlKey: true, altKey: true, key: "o", code: "KeyO" }, { isMac: false })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, ctrlKey: true, shiftKey: true, altKey: true, key: "F", code: "KeyF" }, { isMac: false })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, ctrlKey: true, shiftKey: true, key: "1", code: "Digit1" }, { isMac: false })).toBeNull();
  });

  it("yields Mod+E when Recent Files is open and suppresses repo shortcuts without an active repo", () => {
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "e" }, { isMac: true, recentFilesVisible: true })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "e" }, { isMac: true, recentFilesVisible: false })).toEqual({ type: "recent-files" });

    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "p" }, { isMac: true, hasActiveRepo: false })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "F" }, { isMac: true, hasActiveRepo: false })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "K" }, { isMac: true, hasActiveRepo: false })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "o" }, { isMac: true, hasActiveRepo: false })).toEqual({ type: "open-repo" });
  });

  it("ignores defaultPrevented and IME composition events", () => {
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "s", defaultPrevented: true }, { isMac: true })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "s", isComposing: true }, { isMac: true })).toBeNull();
    expect(resolveWorkbenchShortcut({ ...baseEvent, metaKey: true, key: "Process", keyCode: 229 }, { isMac: true })).toBeNull();
  });
});

describe("resolveExitConfirmation", () => {
  it("returns null when there are no unsaved files and no busy git action", () => {
    expect(resolveExitConfirmation({ dirtyPaths: [], busyAction: null })).toBeNull();
  });

  it("prompts when unsaved files exist", () => {
    expect(resolveExitConfirmation({ dirtyPaths: ["src/App.tsx"], busyAction: null })).toMatchObject({
      title: "Discard unsaved changes and quit?",
      message: "src/App.tsx has unsaved changes.",
      confirmLabel: "Discard & Quit",
      danger: true,
    });
    expect(resolveExitConfirmation({ dirtyPaths: ["a.ts", "b.ts"], busyAction: null })).toMatchObject({
      message: "2 files have unsaved changes.",
    });
  });

  it("prompts when a git operation is in progress or combined with dirty files", () => {
    expect(resolveExitConfirmation({ dirtyPaths: [], busyAction: "push" })).toMatchObject({
      title: "Git operation in progress",
      confirmLabel: "Quit Anyway",
      danger: true,
    });
    expect(resolveExitConfirmation({ dirtyPaths: ["a.ts"], busyAction: "commit-push" })).toMatchObject({
      title: "Quit JetGit?",
      confirmLabel: "Quit Anyway",
      danger: true,
    });
  });

  it("uses window-close copy when scope is window", () => {
    expect(resolveExitConfirmation({ dirtyPaths: ["src/App.tsx"], busyAction: null, scope: "window" })).toMatchObject({
      title: "Close window?",
      message: "src/App.tsx has unsaved changes.",
      confirmLabel: "Discard & Close",
      danger: true,
    });
    expect(resolveExitConfirmation({ dirtyPaths: [], busyAction: "push", scope: "window" })).toMatchObject({
      title: "Git operation in progress",
      confirmLabel: "Close Anyway",
      danger: true,
    });
    expect(resolveExitConfirmation({ dirtyPaths: ["a.ts", "b.ts"], busyAction: "commit-push", scope: "window" })).toMatchObject({
      title: "Close window?",
      message: "2 files have unsaved changes, and committing and pushing…",
      confirmLabel: "Close Anyway",
      danger: true,
    });
    expect(resolveExitConfirmation({ dirtyPaths: [], busyAction: null, scope: "window" })).toBeNull();
  });

  it("keeps quit copy when scope is explicitly quit", () => {
    expect(resolveExitConfirmation({ dirtyPaths: ["a.ts"], busyAction: null, scope: "quit" })).toMatchObject({
      title: "Discard unsaved changes and quit?",
      confirmLabel: "Discard & Quit",
    });
  });
});

describe("resolveCommitComposerShortcut", () => {
  const enterEvent = {
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    key: "Enter",
    code: "Enter",
  };

  it("maps Cmd+Enter on macOS and Ctrl+Enter elsewhere to commit", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, metaKey: true }, { isMac: true })).toBe("commit");
    expect(resolveCommitComposerShortcut({ ...enterEvent, ctrlKey: true }, { isMac: true })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, ctrlKey: true }, { isMac: false })).toBe("commit");
    expect(resolveCommitComposerShortcut({ ...enterEvent, metaKey: true, code: "NumpadEnter" }, { isMac: true })).toBe("commit");
  });

  it("maps Shift+Mod+Enter and Alt+Mod+Enter to commit-push, rejecting Shift+Alt+Mod+Enter", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, metaKey: true, shiftKey: true }, { isMac: true })).toBe("commit-push");
    expect(resolveCommitComposerShortcut({ ...enterEvent, ctrlKey: true, shiftKey: true }, { isMac: false })).toBe("commit-push");
    expect(resolveCommitComposerShortcut({ ...enterEvent, metaKey: true, altKey: true }, { isMac: true })).toBe("commit-push");
    expect(resolveCommitComposerShortcut({ ...enterEvent, ctrlKey: true, altKey: true }, { isMac: false })).toBe("commit-push");
    expect(resolveCommitComposerShortcut({ ...enterEvent, metaKey: true, shiftKey: true, altKey: true }, { isMac: true })).toBeNull();
    expect(resolveCommitComposerShortcut(enterEvent, { isMac: true })).toBeNull();
  });

  it("maps Alt+ArrowUp and Alt+ArrowDown to history navigation without extra modifiers", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "ArrowUp", code: "ArrowUp" })).toBe("history-prev");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "ArrowDown", code: "ArrowDown" })).toBe("history-next");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, metaKey: true, key: "ArrowUp", code: "ArrowUp" })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, ctrlKey: true, key: "ArrowUp", code: "ArrowUp" })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, shiftKey: true, key: "ArrowUp", code: "ArrowUp" })).toBeNull();
  });

  it("maps Alt+A to toggle-amend including macOS dead character å", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "a", code: "KeyA" })).toBe("toggle-amend");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "å", code: "KeyA" })).toBe("toggle-amend");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "A", code: "KeyA" })).toBe("toggle-amend");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, ctrlKey: true, key: "a", code: "KeyA" })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, metaKey: true, key: "a", code: "KeyA" })).toBeNull();
  });

  it("maps Alt+G to ai-generate including macOS dead character ©", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "g", code: "KeyG" })).toBe("ai-generate");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "©", code: "KeyG" })).toBe("ai-generate");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "G", code: "KeyG" })).toBe("ai-generate");
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, shiftKey: true, key: "G", code: "KeyG" })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, metaKey: true, key: "g", code: "KeyG" })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, ctrlKey: true, key: "g", code: "KeyG" })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, key: "g", code: "KeyG" })).toBeNull();
  });

  it("maps Escape to close-history only when history menu is open", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, key: "Escape", code: "Escape" }, { historyOpen: true })).toBe("close-history");
    expect(resolveCommitComposerShortcut({ ...enterEvent, key: "Escape", code: "Escape" }, { historyOpen: false })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, key: "Escape", code: "Escape" })).toBeNull();
  });

  it("ignores events during IME composition", () => {
    expect(resolveCommitComposerShortcut({ ...enterEvent, metaKey: true, isComposing: true })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, key: "Process", keyCode: 229, metaKey: true })).toBeNull();
    expect(resolveCommitComposerShortcut({ ...enterEvent, altKey: true, key: "ArrowUp", isComposing: true })).toBeNull();
  });
});

describe("stepCommitHistory", () => {
  const recent = ["feat: newest", "fix: middle", "chore: oldest"];

  it("returns null when recent messages are empty or moving next from draft", () => {
    expect(stepCommitHistory({ index: -1, draft: "" }, "prev", "wip", [])).toBeNull();
    expect(stepCommitHistory({ index: -1, draft: "" }, "next", "wip", recent)).toBeNull();
  });

  it("captures draft on first prev step, walks history, and restores draft when returning", () => {
    const step1 = stepCommitHistory({ index: -1, draft: "" }, "prev", "my draft", recent);
    expect(step1).toEqual({ state: { index: 0, draft: "my draft" }, message: "feat: newest" });

    const step2 = stepCommitHistory(step1!.state, "prev", step1!.message, recent);
    expect(step2).toEqual({ state: { index: 1, draft: "my draft" }, message: "fix: middle" });

    const step3 = stepCommitHistory(step2!.state, "prev", step2!.message, recent);
    expect(step3).toEqual({ state: { index: 2, draft: "my draft" }, message: "chore: oldest" });

    // Clamps at oldest entry
    expect(stepCommitHistory(step3!.state, "prev", step3!.message, recent)).toBeNull();

    const back1 = stepCommitHistory(step3!.state, "next", step3!.message, recent);
    expect(back1).toEqual({ state: { index: 1, draft: "my draft" }, message: "fix: middle" });

    const back2 = stepCommitHistory(back1!.state, "next", back1!.message, recent);
    expect(back2).toEqual({ state: { index: 0, draft: "my draft" }, message: "feat: newest" });

    const backToDraft = stepCommitHistory(back2!.state, "next", back2!.message, recent);
    expect(backToDraft).toEqual({ state: { index: -1, draft: "" }, message: "my draft" });
  });
});
