let activeRepo: string | null = null;
let generation = 0;

export function activateRepo(repoPath: string): number {
  if (activeRepo !== repoPath) {
    activeRepo = repoPath;
    generation += 1;
  }
  return generation;
}

export function currentRepoGeneration(): number {
  return generation;
}

export function isCurrentRepoRequest(repoPath: string, requestGeneration: number): boolean {
  return activeRepo === repoPath && generation === requestGeneration;
}
