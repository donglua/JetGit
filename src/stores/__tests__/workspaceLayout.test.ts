import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "../../test/memoryStorage";
import { loadLayout, useWorkspaceStore } from "../workspaceStore";

describe("workspace layout persistence", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("defaults when nothing stored", () => {
    expect(loadLayout()).toEqual({ sidebarMode: "project", sidebarVisible: true, logVisible: false, aiReviewVisible: false });
  });
  it("restores valid stored values and ignores invalid ones", () => {
    localStorage.setItem("jetgit.layout", JSON.stringify({ sidebarMode: "commit", sidebarVisible: false, logVisible: "yes" }));
    expect(loadLayout()).toEqual({ sidebarMode: "commit", sidebarVisible: false, logVisible: false, aiReviewVisible: false });
  });
  it("restores stash sidebar mode", () => {
    localStorage.setItem("jetgit.layout", JSON.stringify({ sidebarMode: "stash", sidebarVisible: true, logVisible: false }));
    expect(loadLayout().sidebarMode).toBe("stash");
  });
  it("restores the docked AI Review panel visibility", () => {
    localStorage.setItem("jetgit.layout", JSON.stringify({ aiReviewVisible: true }));
    expect(loadLayout().aiReviewVisible).toBe(true);
  });
  it("toggles and persists AI Review visibility", () => {
    useWorkspaceStore.setState({ aiReviewVisible: false });
    useWorkspaceStore.getState().toggleAiReview();
    expect(useWorkspaceStore.getState().aiReviewVisible).toBe(true);
    expect(JSON.parse(localStorage.getItem("jetgit.layout")!).aiReviewVisible).toBe(true);
    useWorkspaceStore.getState().setAiReviewVisible(false);
    expect(JSON.parse(localStorage.getItem("jetgit.layout")!).aiReviewVisible).toBe(false);
  });
  it("clears recent repos except the active repo safely", () => {
    useWorkspaceStore.setState({ activeRepo: "/repo/a", recentRepos: ["/repo/a", "/repo/b"] });
    useWorkspaceStore.getState().clearRecentRepos();
    expect(useWorkspaceStore.getState().recentRepos).toEqual(["/repo/a"]);
    expect(JSON.parse(localStorage.getItem("jetgit.recentRepos")!)).toEqual(["/repo/a"]);
  });
});
