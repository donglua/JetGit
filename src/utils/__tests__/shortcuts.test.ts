import { describe, expect, it } from "vitest";
import type { RepoStatus } from "../../types/ipc";
import { canOpenPushDialog, resolveKShortcut } from "../shortcuts";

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
