import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatRelativeTime } from "../time";

const now = new Date(2026, 11, 4, 12, 0).getTime();
const ago = (seconds: number) => now / 1000 - seconds;
describe("formatRelativeTime", () => {
  it.each([
    [10, "just now"], [120, "2 min ago"], [3 * 3600, "3 hr ago"],
    [86400 + 10, "yesterday"], [3 * 86400, "3 days ago"],
  ])("%i seconds ago", (seconds, label) => expect(formatRelativeTime(ago(seconds), now)).toBe(label));
  it("falls back to a date after a week", () => {
    expect(formatRelativeTime(ago(10 * 86400), now)).toBe(formatDate(ago(10 * 86400)));
  });
});
describe("formatDate", () => {
  it("formats local date and time", () => {
    const ts = new Date(2026, 0, 5, 9, 7).getTime() / 1000;
    expect(formatDate(ts)).toBe("2026-01-05");
    expect(formatDateTime(ts)).toBe("2026-01-05 09:07");
  });
});
