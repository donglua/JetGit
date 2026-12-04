export function describeBusyAction(action: string | null): string | null {
  if (!action) return null;
  const separator = action.indexOf(":");
  const kind = separator < 0 ? action : action.slice(0, separator);
  const arg = separator < 0 ? "" : action.slice(separator + 1);
  switch (kind) {
    case "commit": return "Committing…";
    case "commit-push": return "Committing and pushing…";
    case "fetch": return "Fetching…";
    case "pull": return "Pulling…";
    case "push": return "Pushing…";
    case "checkout": return `Checking out ${arg}…`;
    case "create-branch": return "Creating branch…";
    case "delete": return `Deleting ${arg}…`;
    case "merge": return `Merging ${arg}…`;
    case "rollback": return `Rolling back ${arg}…`;
    case "abort": return "Aborting…";
    case "init": return "Initializing repository…";
    case "rebase": return `Rebasing onto ${arg}…`;
    case "rebase-continue": return "Continuing rebase…";
    case "create-tag": return "Creating tag…";
    case "delete-tag": return `Deleting tag ${arg}…`;
    case "push-tag": return `Pushing tag ${arg}…`;
    case "cherry-pick": return `Cherry-picking ${arg}…`;
    case "revert": return `Reverting ${arg}…`;
    case "reset": return `Resetting to ${arg}…`;
    case "stash": return "Stashing changes…";
    case "stash-apply": return `Applying ${arg}…`;
    case "stash-pop": return `Popping ${arg}…`;
    case "stash-drop": return `Dropping ${arg}…`;
    default: return "Working…";
  }
}
