import { describe, expect, it } from "vitest";
import { computeChunkedRange, computeVisibleRange, scrollTopToReveal, shouldLoadMore } from "../virtualList";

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

describe("computeChunkedRange", () => {
  it("returns an empty range for empty lists", () => {
    expect(computeChunkedRange(0, 360, 36, 0, 10, 2)).toEqual({ startChunk: 0, endChunk: 0, start: 0, end: 0 });
  });

  it("aligns initial range to chunk boundaries with overscan chunks", () => {
    expect(computeChunkedRange(0, 360, 36, 100, 10, 2)).toEqual({ startChunk: 0, endChunk: 4, start: 0, end: 40 });
  });

  it("keeps the mounted range stable while scrolling inside the overscan buffer", () => {
    const initial = computeChunkedRange(0, 360, 36, 100, 10, 2);
    const mid = computeChunkedRange(631, 360, 36, 100, 10, 2, initial);
    expect(mid).toBe(initial);

    const expanded = computeChunkedRange(720, 360, 36, 100, 10, 2, mid);
    expect(expanded).toEqual({ startChunk: 0, endChunk: 6, start: 0, end: 60 });

    // Scrolling slightly back does not thrash the chunk boundary.
    expect(computeChunkedRange(700, 360, 36, 100, 10, 2, expanded)).toBe(expanded);
  });

  it("shifts chunks smoothly for deep scroll positions and clamps to count", () => {
    const deep = computeChunkedRange(3600, 360, 36, 1000, 10, 2);
    expect(deep).toEqual({ startChunk: 8, endChunk: 14, start: 80, end: 140 });

    const overscrolled = computeChunkedRange(99999, 360, 36, 105, 10, 2);
    expect(overscrolled).toEqual({ startChunk: 8, endChunk: 11, start: 80, end: 105 });
  });

  it("recomputes when item count grows into a partial last chunk or shrinks", () => {
    const small = computeChunkedRange(0, 360, 36, 25, 10, 2);
    expect(small).toEqual({ startChunk: 0, endChunk: 3, start: 0, end: 25 });

    const grown = computeChunkedRange(0, 360, 36, 100, 10, 2, small);
    expect(grown).toEqual({ startChunk: 0, endChunk: 4, start: 0, end: 40 });

    const shrunk = computeChunkedRange(0, 360, 36, 5, 10, 2, grown);
    expect(shrunk).toEqual({ startChunk: 0, endChunk: 1, start: 0, end: 5 });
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
