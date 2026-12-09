import type { SymbolLocation } from "../types/ipc";

export interface DefinitionQueryCacheEntry {
  results: SymbolLocation[];
  expiresAt: number;
}

/**
 * Small LRU with a TTL, shared by the hover preview and the click itself.
 *
 * Hovering a symbol and then clicking it issues the same query twice in quick
 * succession; serving the click from the entry the hover already fetched makes
 * the jump feel instant instead of paying a second IPC round trip.
 *
 * Entries also expire, because a symbol can be renamed or deleted while the
 * editor stays open. The backend pushes `symbols:changed` on file writes, and
 * `clear()` uses that to drop everything for the repository.
 */
export class DefinitionQueryCache {
  private readonly store = new Map<string, DefinitionQueryCacheEntry>();
  private _epoch = 0;

  constructor(
    private readonly maxEntries = 128,
    private readonly ttlMs = 8_000,
  ) {}

  /** Monotonic invalidation counter used to reject stale in-flight writes. */
  get epoch(): number {
    return this._epoch;
  }

  private static makeKey(symbol: string, currentFile: string | null): string {
    // The current file is part of the key because the backend uses it to rank
    // candidates, so the same symbol can legitimately answer differently.
    return `${currentFile ?? ""}::${symbol}`;
  }

  get(symbol: string, currentFile: string | null, now = Date.now()): SymbolLocation[] | null {
    const key = DefinitionQueryCache.makeKey(symbol, currentFile);
    const entry = this.store.get(key);
    if (!entry) return null;
    if (now >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    // Re-insert to mark the entry as most recently used.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.results;
  }

  set(
    symbol: string,
    currentFile: string | null,
    results: SymbolLocation[],
    now = Date.now(),
    expectedEpoch?: number,
  ): void {
    if (expectedEpoch !== undefined && expectedEpoch !== this._epoch) return;
    const key = DefinitionQueryCache.makeKey(symbol, currentFile);
    this.store.delete(key);
    while (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next();
      if (oldest.done) break;
      this.store.delete(oldest.value);
    }
    this.store.set(key, { results, expiresAt: now + this.ttlMs });
  }

  clear(): void {
    this._epoch += 1;
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
