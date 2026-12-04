import { describe, expect, it } from "vitest";
import { confirmAction, promptAction, useDialogStore } from "../dialogStore";

describe("dialogStore", () => {
  it("resolves confirm with the user's answer", async () => {
    const answer = confirmAction({ title: "Delete?" });
    expect(useDialogStore.getState().pending).toMatchObject({ kind: "confirm", title: "Delete?" });
    useDialogStore.getState().resolve(true);
    await expect(answer).resolves.toBe(true);
    expect(useDialogStore.getState().pending).toBeNull();
  });
  it("resolves prompt with a string or null", async () => {
    const value = promptAction({ title: "Name" });
    useDialogStore.getState().resolve("feature");
    await expect(value).resolves.toBe("feature");
    const cancelled = promptAction({ title: "Name" });
    useDialogStore.getState().resolve(null);
    await expect(cancelled).resolves.toBeNull();
  });
  it("cancels a pending dialog when a new one opens", async () => {
    const first = confirmAction({ title: "First" });
    const second = confirmAction({ title: "Second" });
    await expect(first).resolves.toBe(false);
    expect(useDialogStore.getState().pending?.title).toBe("Second");
    useDialogStore.getState().resolve(true);
    await expect(second).resolves.toBe(true);
  });
});
