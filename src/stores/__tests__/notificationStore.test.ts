import { beforeEach, describe, expect, it } from "vitest";
import { errorTitle, MAX_NOTIFICATIONS, notify, useNotificationStore } from "../notificationStore";

describe("notificationStore", () => {
  beforeEach(() => useNotificationStore.getState().clear());

  it("adds notifications with tone-based default timeouts", () => {
    notify({ tone: "success", title: "Done" });
    notify({ tone: "error", title: "Broken" });
    notify({ title: "Info default" });
    const [success, error, info] = useNotificationStore.getState().items;
    expect(success.timeoutMs).toBe(4000);
    expect(error.timeoutMs).toBeNull();
    expect(info.tone).toBe("info");
  });
  it("respects explicit timeout", () => {
    notify({ tone: "error", title: "x", timeoutMs: 1000 });
    expect(useNotificationStore.getState().items[0].timeoutMs).toBe(1000);
  });
  it("keeps only the newest MAX_NOTIFICATIONS", () => {
    for (let i = 0; i < MAX_NOTIFICATIONS + 2; i += 1) notify({ title: `n${i}` });
    const titles = useNotificationStore.getState().items.map((item) => item.title);
    expect(titles).toHaveLength(MAX_NOTIFICATIONS);
    expect(titles[0]).toBe("n2");
  });
  it("dismisses by id", () => {
    const id = notify({ title: "a" });
    notify({ title: "b" });
    useNotificationStore.getState().dismiss(id);
    expect(useNotificationStore.getState().items.map((item) => item.title)).toEqual(["b"]);
  });
  it("maps error codes to titles", () => {
    expect(errorTitle("GIT_FAILED")).toBe("Git command failed");
    expect(errorTitle("PUSH_FAILED")).toBe("Push failed");
    expect(errorTitle("whatever")).toBe("Something went wrong");
  });
});
