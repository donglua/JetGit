import { describe, expect, it } from "vitest";
import { idsToClose, moveItem } from "../tabOps";

const ids = ["a", "b", "c", "d"];
describe("idsToClose", () => {
  it("this", () => expect(idsToClose(ids, "b", "this")).toEqual(["b"]));
  it("others", () => expect(idsToClose(ids, "b", "others")).toEqual(["a", "c", "d"]));
  it("right", () => expect(idsToClose(ids, "b", "right")).toEqual(["c", "d"]));
  it("all", () => expect(idsToClose(ids, "b", "all")).toEqual(ids));
  it("unknown target", () => expect(idsToClose(ids, "z", "all")).toEqual([]));
});
describe("moveItem", () => {
  it("moves forward and backward", () => {
    expect(moveItem(ids, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(ids, 3, 1)).toEqual(["a", "d", "b", "c"]);
  });
  it("returns the same array for no-op or invalid moves", () => {
    expect(moveItem(ids, 1, 1)).toBe(ids);
    expect(moveItem(ids, -1, 2)).toBe(ids);
    expect(moveItem(ids, 0, 9)).toBe(ids);
  });
});
