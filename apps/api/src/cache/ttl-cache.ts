interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Generic bounded in-memory TTL cache with active expired-entry pruning.
 */
export class TtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly defaultTtlMs: number,
    private readonly maxEntries = 500,
  ) {}

  /** Retrieves a non-expired value or `undefined` if missing/expired. */
  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  /** Stores a value with optional custom TTL and prunes stale entries when near capacity. */
  set(key: string, value: T, ttlMs = this.defaultTtlMs): void {
    if (this.store.size >= this.maxEntries) {
      this.prune();
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  /** Removes all entries whose TTL has elapsed and returns the number purged. */
  prune(now = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expiresAt) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /** Deletes a single key from the cache. */
  delete(key: string): void {
    this.store.delete(key);
  }

  /** Empties the entire cache. */
  clear(): void {
    this.store.clear();
  }

  /** Current entry count (including potentially expired keys not yet pruned). */
  get size(): number {
    return this.store.size;
  }
}
