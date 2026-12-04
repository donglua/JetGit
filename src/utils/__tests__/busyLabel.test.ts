import { describe, expect, it } from "vitest";
import { describeBusyAction } from "../busyLabel";

describe("describeBusyAction", () => {
  it.each([
    [null, null], ["commit", "Committing…"], ["commit-push", "Committing and pushing…"],
    ["fetch", "Fetching…"], ["pull", "Pulling…"], ["push", "Pushing…"],
    ["checkout:feature/x", "Checking out feature/x…"], ["merge:dev", "Merging dev…"],
    ["delete:old", "Deleting old…"], ["rollback:src/a.ts", "Rolling back src/a.ts…"],
    ["create-branch", "Creating branch…"], ["abort", "Aborting…"], ["init", "Initializing repository…"],
    ["unknown", "Working…"],
  ])("%s", (action, label) => { expect(describeBusyAction(action)).toBe(label); });
});
