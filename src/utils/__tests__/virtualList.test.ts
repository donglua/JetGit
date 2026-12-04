import { describe, expect, it } from "vitest";
import { computeVisibleRange, scrollTopToReveal, shouldLoadMore } from "../virtualList";

describe("computeVisibleRange", () => {
  it("handles empty lists", () => expect(computeVisibleRange(0, 400, 36, 0)).toEqual({ start: 0, end: 0 }));
  it("computes the window with overscan", () => {
    expect(computeVisibleRange(0, 360, 36, 1000, 5)).toEqual({ start: 0, end: 16 });
    expect(computeVisibleRange(3600, 360, 36, 1000, 5)).toEqual({ start: 95, end: 116 });
  });
  it("clamps to count", () => expect(computeVisibleRange(36000, 360, 36, 1005, 5)).toEqual({ start: 995, end: 1005 }));
  it("still renders trailing rows when scrollTop exceeds total height", () => {
    expect(computeVisibleRange(5000, 360, 36, 100, 8)).toEqual({ start: 91, end: 100 });
  });
});
describe("shouldLoadMore", () => {
  it("triggers near the end", () => {
    expect(shouldLoadMore(85, 100)).toBe(true);
    expect(shouldLoadMore(50, 100)).toBe(false);
    expect(shouldLoadMore(0, 0)).toBe(false);
  });
});
describe("scrollTopToReveal", () => {
  it("keeps visible rows in place", () => expect(scrollTopToReveal(5, 36, 0, 360)).toBe(0));
  it("scrolls up to rows above", () => expect(scrollTopToReveal(2, 36, 200, 360)).toBe(72));
  it("scrolls down to rows below", () => expect(scrollTopToReveal(20, 36, 0, 360)).toBe(396));
});
