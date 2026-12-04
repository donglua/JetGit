import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "../../test/memoryStorage";
import { loadLayout } from "../workspaceStore";

describe("workspace layout persistence", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("defaults when nothing stored", () => {
    expect(loadLayout()).toEqual({ sidebarMode: "project", sidebarVisible: true, logVisible: false });
  });
  it("restores valid stored values and ignores invalid ones", () => {
    localStorage.setItem("jetgit.layout", JSON.stringify({ sidebarMode: "commit", sidebarVisible: false, logVisible: "yes" }));
    expect(loadLayout()).toEqual({ sidebarMode: "commit", sidebarVisible: false, logVisible: false });
  });
});
