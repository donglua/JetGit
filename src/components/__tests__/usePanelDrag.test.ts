import { describe, expect, it } from "vitest";
import { clampPanelOffset, MIN_VISIBLE_PX, restingRect } from "../usePanelDrag";

const VIEWPORT = { width: 1400, height: 900 };

/** A 460x400 panel resting at (470, 250), i.e. roughly centred. */
const RESTING = { left: 470, top: 250, right: 930, bottom: 650 };

describe("clampPanelOffset", () => {
  it("leaves an in-bounds offset untouched", () => {
    expect(clampPanelOffset({ x: 60, y: -40 }, RESTING, VIEWPORT)).toEqual({ x: 60, y: -40 });
  });

  it("stops the panel from being dragged past the right edge", () => {
    // Only MIN_VISIBLE_PX of the panel may remain on screen.
    const clamped = clampPanelOffset({ x: 5000, y: 0 }, RESTING, VIEWPORT);
    expect(clamped.x).toBe(VIEWPORT.width - RESTING.left - MIN_VISIBLE_PX);
    const shiftedLeft = RESTING.left + clamped.x;
    expect(shiftedLeft).toBe(VIEWPORT.width - MIN_VISIBLE_PX);
  });

  it("stops the panel from being dragged past the left edge", () => {
    const clamped = clampPanelOffset({ x: -5000, y: 0 }, RESTING, VIEWPORT);
    expect(clamped.x).toBe(MIN_VISIBLE_PX - RESTING.right);
    expect(RESTING.right + clamped.x).toBe(MIN_VISIBLE_PX);
  });

  it("stops the panel from being dragged past the bottom and top edges", () => {
    expect(clampPanelOffset({ x: 0, y: 5000 }, RESTING, VIEWPORT).y)
      .toBe(VIEWPORT.height - RESTING.top - MIN_VISIBLE_PX);
    const up = clampPanelOffset({ x: 0, y: -5000 }, RESTING, VIEWPORT);
    expect(up.y).toBe(MIN_VISIBLE_PX - RESTING.bottom);
    expect(RESTING.bottom + up.y).toBe(MIN_VISIBLE_PX);
  });

  it("is stable across repeated drags that each start from the resting box", () => {
    // Every gesture re-measures an already-translated panel, then converts back
    // to the resting box with `restingRect`. Feeding that resting box back in
    // must yield the same clamp instead of letting the panel creep outward.
    const first = clampPanelOffset({ x: 5000, y: 0 }, RESTING, VIEWPORT);
    const measuredWhileOffset = {
      left: RESTING.left + first.x,
      top: RESTING.top,
      right: RESTING.right + first.x,
      bottom: RESTING.bottom,
    };
    const again = clampPanelOffset(
      { x: 5000, y: 0 },
      restingRect(measuredWhileOffset, first),
      VIEWPORT,
    );
    expect(again).toEqual(first);
  });

  it("restingRect returns the box the element had before any offset", () => {
    expect(restingRect({ left: 520, top: 210, right: 980, bottom: 610 }, { x: 50, y: -40 }))
      .toEqual({ left: 470, top: 250, right: 930, bottom: 650 });
  });

  it("keeps an oversized panel at rest instead of snapping it", () => {
    const oversized = { left: -200, top: -150, right: 1600, bottom: 1050 };
    expect(clampPanelOffset({ x: 0, y: 0 }, oversized, VIEWPORT)).toEqual({ x: 0, y: 0 });
  });
});
