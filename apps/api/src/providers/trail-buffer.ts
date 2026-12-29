import type { TrailPoint } from '@openargos/shared';

interface TrackEntry {
  points: TrailPoint[];
  lastSeenMs: number;
}

/**
 * Bounded per-entity trajectory ring buffer with stale-entity eviction.
 * Prevents unbounded memory growth for long-running ADS-B and AIS streams.
 */
export class TrailRingBuffer {
  private readonly tracks = new Map<string, TrackEntry>();

  constructor(
    private readonly maxPointsPerEntity = 20,
    private readonly maxEntities = 10_000,
    private readonly staleTtlMs = 15 * 60 * 1000,
  ) {}

  /** Appends a position point for `entityId` (deduplicating identical consecutive coordinates). */
  record(entityId: string, point: TrailPoint, nowMs = Date.now()): TrailPoint[] {
    let entry = this.tracks.get(entityId);
    if (!entry) {
      if (this.tracks.size >= this.maxEntities) {
        this.prune(nowMs);
        if (this.tracks.size >= this.maxEntities) {
          const oldestKey = this.tracks.keys().next().value;
          if (oldestKey !== undefined) {
            this.tracks.delete(oldestKey);
          }
        }
      }
      entry = { points: [], lastSeenMs: nowMs };
      this.tracks.set(entityId, entry);
    }

    const last = entry.points[entry.points.length - 1];
    const isSamePosition =
      last !== undefined &&
      Math.abs(last.lon - point.lon) < 1e-5 &&
      Math.abs(last.lat - point.lat) < 1e-5;

    if (!isSamePosition) {
      entry.points.push(point);
      if (entry.points.length > this.maxPointsPerEntity) {
        entry.points.shift();
      }
    }
    entry.lastSeenMs = nowMs;
    return entry.points;
  }

  /** Returns the current trail array for `entityId` (or empty array if unseen). */
  get(entityId: string): TrailPoint[] {
    return this.tracks.get(entityId)?.points ?? [];
  }

  /** Evicts all tracks that have not been updated within `staleTtlMs`. */
  prune(nowMs = Date.now()): number {
    let removed = 0;
    for (const [id, entry] of this.tracks.entries()) {
      if (nowMs - entry.lastSeenMs > this.staleTtlMs) {
        this.tracks.delete(id);
        removed++;
      }
    }
    return removed;
  }

  /** Clears all recorded trajectories. */
  clear(): void {
    this.tracks.clear();
  }

  /** Number of tracked entities currently held in memory. */
  get size(): number {
    return this.tracks.size;
  }
}
