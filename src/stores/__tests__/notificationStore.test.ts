import { beforeEach, describe, expect, it, vi } from "vitest";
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
  it("carries an optional action and leaves it undefined otherwise", () => {
    const onAction = () => {};
    notify({ title: "plain" });
    notify({ title: "actionable", action: { label: "Undo", onAction } });
    const [plain, actionable] = useNotificationStore.getState().items;
    expect(plain.action).toBeUndefined();
    expect(actionable.action).toEqual({ label: "Undo", onAction });
  });
  it("runAction invokes the handler once and then dismisses the toast", () => {
    let calls = 0;
    const id = notify({ title: "Rolled back", action: { label: "Undo", onAction: () => { calls += 1; } } });
    const other = notify({ title: "Keep me" });
    useNotificationStore.getState().runAction(id);
    expect(calls).toBe(1);
    expect(useNotificationStore.getState().items.map((item) => item.id)).toEqual([other]);
    // A second click on the now-removed toast cannot run the handler again.
    useNotificationStore.getState().runAction(id);
    expect(calls).toBe(1);
  });
  it("runAction still dismisses when the handler throws", () => {
    const silent = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = notify({ title: "Broken undo", action: { label: "Undo", onAction: () => { throw new Error("nope"); } } });
    useNotificationStore.getState().runAction(id);
    expect(useNotificationStore.getState().items).toHaveLength(0);
    expect(silent).toHaveBeenCalledOnce();
    silent.mockRestore();
  });
  it("runAction is a no-op for unknown ids and actionless toasts", () => {
    const id = notify({ title: "no action" });
    useNotificationStore.getState().runAction(id);
    useNotificationStore.getState().runAction(9999);
    expect(useNotificationStore.getState().items.map((item) => item.id)).toEqual([id]);
  });
});
