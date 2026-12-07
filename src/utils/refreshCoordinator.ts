export type RefreshScope = "status" | "branches" | "tags" | "stashes" | "log";

function normalizeSlashPath(path: string): string {
  return path.replace(/\\/g, "/");
}

function normalizeRelativeDirOrFile(path: string): string {
  return normalizeSlashPath(path).replace(/\/+$/, "");
}

/**
 * Resolve which expanded working-tree directories are affected by watcher event paths.
 * Falls back to `["", ...expandedDirs]` (deduplicated) when `eventPaths` is empty.
 */
export function resolveAffectedDirs(eventPaths: string[], expandedDirs: string[]): string[] {
  const orderedExpanded = Array.from(new Set(["", ...expandedDirs]));
  if (eventPaths.length === 0) {
    return orderedExpanded;
  }

  const expandedSet = new Set(orderedExpanded);
  const affected = new Set<string>();

  for (const rawPath of eventPaths) {
    const normalized = normalizeRelativeDirOrFile(rawPath);
    if (!normalized || normalized === ".git" || normalized.startsWith(".git/")) {
      continue;
    }
    const lastSlash = normalized.lastIndexOf("/");
    const parent = lastSlash === -1 ? "" : normalized.slice(0, lastSlash);
    if (expandedSet.has(parent)) {
      affected.add(parent);
    }
  }

  return orderedExpanded.filter((dir) => affected.has(dir));
}

interface InFlightEntry {
  promise: Promise<void>;
  pendingTask: (() => Promise<void>) | null;
}

interface SelfMutationEntry {
  expiresAt: number;
  /** `null` suppresses any watcher event for this scope within TTL. */
  paths: Set<string> | null;
}

/**
 * Coordinates repository refresh requests per `(repoPath, scope)` by coalescing
 * overlapping runs and suppressing short-lived self-mutation watcher echoes.
 */
export class RefreshCoordinator {
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly selfMutations = new Map<string, SelfMutationEntry>();

  private key(repoPath: string, scope: RefreshScope): string {
    return `${repoPath}::${scope}`;
  }

  /**
   * Run `task` for `(repoPath, scope)`, coalescing concurrent callers so at most
   * one follow-up pass (using the latest queued task) executes after the active run.
   */
  runCoalesced(repoPath: string, scope: RefreshScope, task: () => Promise<void>): Promise<void> {
    const key = this.key(repoPath, scope);
    const existing = this.inFlight.get(key);
    if (existing) {
      existing.pendingTask = task;
      return existing.promise;
    }

    let resolvePromise!: () => void;
    let rejectPromise!: (reason?: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    const entry: InFlightEntry = {
      promise,
      pendingTask: null,
    };
    this.inFlight.set(key, entry);

    void (async () => {
      let currentTask: (() => Promise<void>) | null = task;
      try {
        while (currentTask) {
          entry.pendingTask = null;
          await currentTask();
          currentTask = this.inFlight.get(key) === entry ? entry.pendingTask : null;
        }
        resolvePromise();
      } catch (error) {
        rejectPromise(error);
      } finally {
        if (this.inFlight.get(key) === entry) {
          this.inFlight.delete(key);
        }
      }
    })();

    return promise;
  }

  /**
   * Record an in-app mutation so matching watcher echoes within `ttlMs` can be suppressed.
   * Omit `paths` to suppress all events for the given scopes until expiry.
   */
  markSelfMutation(
    repoPath: string,
    scopes: RefreshScope[],
    paths?: string[],
    ttlMs = 400,
  ): void {
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const normalizedPaths = paths?.map(normalizeSlashPath);

    for (const scope of scopes) {
      const key = this.key(repoPath, scope);
      const existing = this.selfMutations.get(key);
      const isUnexpired = existing !== undefined && now <= existing.expiresAt;

      if (normalizedPaths === undefined) {
        this.selfMutations.set(key, {
          expiresAt: isUnexpired ? Math.max(existing.expiresAt, expiresAt) : expiresAt,
          paths: null,
        });
        continue;
      }

      if (isUnexpired && existing.paths === null) {
        existing.expiresAt = Math.max(existing.expiresAt, expiresAt);
        continue;
      }

      const nextPaths = isUnexpired && existing.paths ? new Set(existing.paths) : new Set<string>();
      for (const path of normalizedPaths) {
        nextPaths.add(path);
      }
      this.selfMutations.set(key, {
        expiresAt: isUnexpired ? Math.max(existing.expiresAt, expiresAt) : expiresAt,
        paths: nextPaths,
      });
    }
  }

  /**
   * Return `true` if a watcher event for `(repoPath, scope)` is covered by an unexpired
   * self-mutation record.
   */
  shouldSuppressWatcher(
    repoPath: string,
    scope: RefreshScope,
    eventPaths: string[],
    now = Date.now(),
  ): boolean {
    const key = this.key(repoPath, scope);
    const entry = this.selfMutations.get(key);
    if (!entry) {
      return false;
    }
    if (now > entry.expiresAt) {
      this.selfMutations.delete(key);
      return false;
    }
    if (entry.paths === null) {
      return true;
    }
    if (eventPaths.length === 0) {
      return false;
    }
    return eventPaths.every((path) => entry.paths!.has(normalizeSlashPath(path)));
  }

  /**
   * Clear in-flight tracking and self-mutation suppression records globally or for one repo.
   */
  reset(repoPath?: string): void {
    if (repoPath === undefined) {
      this.inFlight.clear();
      this.selfMutations.clear();
      return;
    }
    const prefix = `${repoPath}::`;
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key);
      }
    }
    for (const key of this.selfMutations.keys()) {
      if (key.startsWith(prefix)) {
        this.selfMutations.delete(key);
      }
    }
  }
}

export const refreshCoordinator = new RefreshCoordinator();
