import { describe, expect, it } from "vitest";
import type { RepoStatus } from "../../types/ipc";
import { canOpenPushDialog, isCloseShortcut, resolveCloseAction, resolveExitConfirmation, resolveKShortcut } from "../shortcuts";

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

describe("resolveKShortcut", () => {
  it("maps Cmd+K and Ctrl+K to commit", () => {
    expect(resolveKShortcut({ ...baseEvent, metaKey: true })).toBe("commit");
    expect(resolveKShortcut({ ...baseEvent, ctrlKey: true, key: "K" })).toBe("commit");
  });

  it("maps Cmd+Shift+K to push", () => {
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "K" })).toBe("push");
    expect(resolveKShortcut({ ...baseEvent, ctrlKey: true, shiftKey: true, key: "k" })).toBe("push");
  });

  it("maps Cmd+Option+K to commit-push including macOS Option+K dead character", () => {
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "˚", code: "KeyK" })).toBe("commit-push");
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "k" })).toBe("commit-push");
  });

  it("ignores unrelated keys, missing primary modifier, or combined Shift+Option+K", () => {
    expect(resolveKShortcut(baseEvent)).toBeNull();
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, key: "p", code: "KeyP" })).toBeNull();
    expect(resolveKShortcut({ ...baseEvent, metaKey: true, shiftKey: true, altKey: true })).toBeNull();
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
  it("matches Cmd+W and Ctrl+W without extra modifiers", () => {
    expect(isCloseShortcut({ ...baseEvent, metaKey: true, key: "w", code: "KeyW" })).toBe(true);
    expect(isCloseShortcut({ ...baseEvent, ctrlKey: true, key: "W", code: "KeyW" })).toBe(true);
    expect(isCloseShortcut({ ...baseEvent, metaKey: true, shiftKey: true, key: "w" })).toBe(false);
    expect(isCloseShortcut({ ...baseEvent, metaKey: true, altKey: true, key: "w" })).toBe(false);
    expect(isCloseShortcut({ ...baseEvent, key: "w" })).toBe(false);
  });
});

describe("resolveCloseAction", () => {
  it("prioritizes open dialogs, then active tab, otherwise does nothing", () => {
    expect(resolveCloseAction({ hasOpenDialog: true, activeTabId: "tab-1" })).toBe("dialog");
    expect(resolveCloseAction({ hasOpenDialog: false, activeTabId: "tab-1" })).toBe("tab");
    expect(resolveCloseAction({ hasOpenDialog: false, activeTabId: null })).toBe("none");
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
});
