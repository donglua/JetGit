import { useGitStore } from "../stores/gitStore";
import { useWorkspaceStore } from "../stores/workspaceStore";

/**
 * Opens the Git Log filtered to one file or directory.
 *
 * Kept as a standalone helper (rather than a `gitStore` action) so that feature
 * components can call it without the stores importing each other.
 */
export function openPathHistory(repoPath: string | null | undefined, path: string): void {
  if (!repoPath || !path) return;
  const workspace = useWorkspaceStore.getState();
  if (!workspace.logVisible) workspace.toggleLog();
  void useGitStore.getState().showPathHistory(repoPath, path);
}
