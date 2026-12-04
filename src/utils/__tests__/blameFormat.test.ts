import { describe, expect, it } from "vitest";
import type { BlameLine } from "../../types/ipc";
import { buildBlameMeta, compactAuthor } from "../blameFormat";

const line = (lineNumber: number, hash: string, author: string, authorTime: number, isUncommitted = false): BlameLine => ({
  lineNumber, hash, shortHash: isUncommitted ? "" : hash.slice(0, 8), author, authorMail: "a@b.c", authorTime, summary: "msg", isUncommitted,
});

describe("blameFormat", () => {
  it("marks only the first line of each consecutive commit run as group start", () => {
    const map = buildBlameMeta([
      line(1, "aaaaaaaa1111", "Alice Smith", 1700000000),
      line(2, "aaaaaaaa1111", "Alice Smith", 1700000000),
      line(3, "bbbbbbbb2222", "Bob", 1700500000),
      line(4, "aaaaaaaa1111", "Alice Smith", 1700000000),
    ]);
    expect(map.get(1)?.isGroupStart).toBe(true);
    expect(map.get(2)?.isGroupStart).toBe(false);
    expect(map.get(3)?.isGroupStart).toBe(true);
    expect(map.get(4)?.isGroupStart).toBe(true);
  });
  it("assigns higher ageBucket to newer commits and 0 to uncommitted", () => {
    const map = buildBlameMeta([
      line(1, "old", "A", 1000),
      line(2, "new", "B", 2000),
      line(3, "0000", "Not Committed Yet", 3000, true),
    ]);
    expect(map.get(1)?.ageBucket).toBe(1);
    expect(map.get(2)?.ageBucket).toBe(5);
    expect(map.get(3)?.ageBucket).toBe(0);
    expect(map.get(3)?.label).toBe("Local");
  });
  it("truncates long author names cleanly", () => {
    expect(compactAuthor("Alexandria Montgomery")).toBe("Alexandria Mo…");
    expect(compactAuthor("Bob")).toBe("Bob");
  });
});
