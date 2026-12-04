import type { BranchInfo } from "../types/ipc";

export function groupBranches(branches: BranchInfo[], filter: string): { local: BranchInfo[]; remote: BranchInfo[] } {
  const query = filter.trim().toLowerCase();
  const matches = (branch: BranchInfo) => !query || branch.name.toLowerCase().includes(query);
  const byName = (a: BranchInfo, b: BranchInfo) => a.name.localeCompare(b.name);
  return {
    local: branches.filter((branch) => !branch.isRemote && matches(branch)).sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || byName(a, b)),
    remote: branches.filter((branch) => branch.isRemote && matches(branch)).sort(byName),
  };
}

export function validateBranchName(name: string): string | null {
  if (!name) return "Branch name is required";
  if (/\s/.test(name)) return "Branch name cannot contain spaces";
  if (/[~^:?*[\\]/.test(name)) return "Branch name contains an invalid character";
  if (name.includes("..") || name.includes("//")) return "Branch name cannot contain '..' or '//'";
  if (name.startsWith("-") || name.startsWith("/")) return "Branch name cannot start with '-' or '/'";
  if (name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return "Branch name cannot end with '/', '.', or '.lock'";
  if (name === "@" || name.includes("@{")) return "Branch name cannot be '@' or contain '@{'";
  return null;
}

export function isNotFullyMergedError(error: { message: string; stderr?: string }): boolean {
  return /not fully merged/i.test(`${error.message}\n${error.stderr ?? ""}`);
}

export function localNameForRemote(remoteBranch: string): string {
  const slash = remoteBranch.indexOf("/");
  return slash < 0 ? remoteBranch : remoteBranch.slice(slash + 1);
}
