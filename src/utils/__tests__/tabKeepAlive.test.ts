import { describe, expect, it } from "vitest";
import { MAX_KEPT_ALIVE_TABS, reconcileKeptAliveTabs } from "../tabKeepAlive";

describe("reconcileKeptAliveTabs", () => {
  it("promotes active tab and evicts LRU beyond limit", () => {
    const open = ["t1", "t2", "t3", "t4"];
    const r1 = reconcileKeptAliveTabs(["t1", "t2", "t3"], open, "t4", 3);
    expect(r1.kept).toEqual(["t4", "t1", "t2"]);
    expect(r1.evicted).toEqual(["t3"]);
  });

  it("drops closed tabs immediately", () => {
    const r = reconcileKeptAliveTabs(["t1", "t2", "t3"], ["t1", "t3"], "t1", 8);
    expect(r.kept).toEqual(["t1", "t3"]);
    expect(r.evicted).toEqual(["t2"]);
  });

  it("reorders existing kept tab to front when activated and defaults limit to MAX_KEPT_ALIVE_TABS", () => {
    expect(MAX_KEPT_ALIVE_TABS).toBe(8);
    const open = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"];
    const current = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"];
    const r1 = reconcileKeptAliveTabs(current, open, "t4");
    expect(r1.kept).toEqual(["t4", "t1", "t2", "t3", "t5", "t6", "t7", "t8"]);
    expect(r1.evicted).toEqual([]);

    const r2 = reconcileKeptAliveTabs(r1.kept, open, "t9");
    expect(r2.kept).toEqual(["t9", "t4", "t1", "t2", "t3", "t5", "t6", "t7"]);
    expect(r2.evicted).toEqual(["t8"]);
  });

  it("handles null or non-open activeTabId without inserting it", () => {
    const r1 = reconcileKeptAliveTabs(["t1", "t2"], ["t1", "t2"], null, 3);
    expect(r1.kept).toEqual(["t1", "t2"]);
    expect(r1.evicted).toEqual([]);

    const r2 = reconcileKeptAliveTabs(["t1", "t2"], ["t1", "t2"], "closed-tab", 3);
    expect(r2.kept).toEqual(["t1", "t2"]);
    expect(r2.evicted).toEqual([]);
  });
});
