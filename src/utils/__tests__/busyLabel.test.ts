import { describe, expect, it } from "vitest";
import { describeBusyAction } from "../busyLabel";

describe("describeBusyAction", () => {
  it.each([
    [null, null], ["commit", "Committing…"], ["commit-push", "Committing and pushing…"],
    ["fetch", "Fetching…"], ["pull", "Pulling…"], ["push", "Pushing…"],
    ["checkout:feature/x", "Checking out feature/x…"], ["merge:dev", "Merging dev…"],
    ["delete:old", "Deleting old…"], ["rollback:src/a.ts", "Rolling back src/a.ts…"],
    ["create-branch", "Creating branch…"], ["abort", "Aborting…"], ["init", "Initializing repository…"],
    ["rebase:main", "Rebasing onto main…"],
    ["rebase-continue", "Continuing rebase…"],
    ["create-tag", "Creating tag…"],
    ["delete-tag:v1.0.0", "Deleting tag v1.0.0…"],
    ["push-tag:v1.0.0", "Pushing tag v1.0.0…"],
    ["cherry-pick:a1b2c3d", "Cherry-picking a1b2c3d…"],
    ["revert:a1b2c3d", "Reverting a1b2c3d…"],
    ["reset:a1b2c3d", "Resetting to a1b2c3d…"],
    ["stash", "Stashing changes…"],
    ["stash-apply:stash@{0}", "Applying stash@{0}…"],
    ["stash-pop:stash@{0}", "Popping stash@{0}…"],
    ["stash-drop:stash@{0}", "Dropping stash@{0}…"],
    ["unknown", "Working…"],
  ])("%s", (action, label) => { expect(describeBusyAction(action)).toBe(label); });
});
