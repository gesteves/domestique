/**
 * A small LRU of per-principal values (tool registries) that are costly to
 * build and hold caches worth keeping between requests. Entries expire after
 * sitting unused for `idleMs`, and concurrent `get`s for one key share a
 * single build.
 */
export class RegistryCache<T> {
  private readonly entries = new Map<string, { value: Promise<T>; lastUsed: number }>();

  constructor(
    private readonly options: { maxEntries: number; idleMs: number; now?: () => number }
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** The value for `key`, built with `build` if missing or expired. A failed build isn't cached. */
  get(key: string, build: () => Promise<T>): Promise<T> {
    const now = this.now();
    this.evictIdle(now);
    const existing = this.entries.get(key);
    if (existing) {
      // Re-insert to mark it most recently used.
      this.entries.delete(key);
      existing.lastUsed = now;
      this.entries.set(key, existing);
      return existing.value;
    }

    const value = build();
    const entry = { value, lastUsed: now };
    this.entries.set(key, entry);
    value.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    while (this.entries.size > this.options.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
    return value;
  }

  /** Drop `key`, so the next `get` rebuilds it (after a change of token or settings). */
  invalidate(key: string): void {
    this.entries.delete(key);
  }

  /** Number of cached entries. */
  get size(): number {
    return this.entries.size;
  }

  private evictIdle(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.lastUsed > this.options.idleMs) this.entries.delete(key);
    }
  }
}
