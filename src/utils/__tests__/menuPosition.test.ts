import { describe, expect, it } from "vitest";
import { computeMenuPosition, nextEnabledIndex } from "../menuPosition";

const viewport = { width: 1000, height: 800 };
describe("computeMenuPosition", () => {
  it("keeps the anchor when the menu fits", () => {
    expect(computeMenuPosition({ x: 100, y: 100 }, { width: 200, height: 150 }, viewport)).toEqual({ left: 100, top: 100 });
  });
  it("flips left when overflowing the right edge", () => {
    expect(computeMenuPosition({ x: 900, y: 100 }, { width: 200, height: 150 }, viewport)).toEqual({ left: 700, top: 100 });
  });
  it("flips up when overflowing the bottom edge", () => {
    expect(computeMenuPosition({ x: 100, y: 750 }, { width: 200, height: 150 }, viewport)).toEqual({ left: 100, top: 600 });
  });
  it("never goes past the margin", () => {
    expect(computeMenuPosition({ x: 50, y: 50 }, { width: 2000, height: 2000 }, viewport)).toEqual({ left: 8, top: 8 });
  });
});
describe("nextEnabledIndex", () => {
  const disabled = [false, true, false, true];
  it("moves forward skipping disabled", () => { expect(nextEnabledIndex(disabled, 0, 1)).toBe(2); });
  it("wraps around", () => { expect(nextEnabledIndex(disabled, 2, 1)).toBe(0); });
  it("moves backward", () => { expect(nextEnabledIndex(disabled, 0, -1)).toBe(2); });
  it("starts from the first or last item when nothing is active", () => {
    expect(nextEnabledIndex(disabled, -1, 1)).toBe(0);
    expect(nextEnabledIndex(disabled, -1, -1)).toBe(2);
  });
  it("returns -1 when everything is disabled", () => { expect(nextEnabledIndex([true, true], -1, 1)).toBe(-1); });
});
