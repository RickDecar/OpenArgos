import type { GeoEntityFeature, LayerDescriptor, TrailPoint } from '../schemas/entity.js';
import { initialBearingDeg } from './geodesy.js';

/** Supported timeline window presets. */
export const TIMELINE_WINDOWS = ['1h', '6h', '24h'] as const;
export type TimelineWindow = (typeof TIMELINE_WINDOWS)[number];

/** Duration in milliseconds for each timeline window preset. */
export const TIMELINE_WINDOW_MS: Record<TimelineWindow, number> = {
  '1h': 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
};

/**
 * Maximum observed silence between consecutive live telemetry fixes before recording
 * an explicit discontinuity (`gapBefore = 1`). Decoupled from downsampling so a
 * continuous 24h track stays 100% continuous while real outages or background-tab
 * pauses > 15 min are never bridged with false straight lines.
 */
export const DEFAULT_MAX_INTERPOLATION_GAP_MS = 15 * 60 * 1000;

export const DEFAULT_HISTORY_MAX_ENTITIES = 10_000;
export const DEFAULT_HISTORY_MAX_POINTS = 64;
export const DEFAULT_HISTORY_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_HISTORY_MIN_SAMPLE_MS = 1_500;
/** Recent telemetry receives higher retention priority so recent tracks keep fine detail. */
const RECENT_HIGH_DENSITY_MS = 15 * 60 * 1000;
const RECENT_WEIGHT = 4;

const STRIDE = 4; // [timeMs, lon, lat, altOrNaN]

/** Compact timestamped position sample in WGS84. */
export interface HistorySample {
  timeMs: number;
  lon: number;
  lat: number;
  altitudeMeters?: number;
  /** True when a real observation gap > maxGapMs preceded this sample. */
  gapBefore?: boolean;
}

/** Result of interpolating an entity track at a specific UTC instant. */
export interface InterpolatedTrackState {
  lon: number;
  lat: number;
  altitudeMeters?: number;
  headingDeg?: number;
  timestamp: string;
  /** Contiguous historical trail points within `[targetMs - windowMs, targetMs]`. */
  trail: TrailPoint[];
}

/** Real observed temporal coverage across enabled layers (no fabricated range). */
export interface TimelineCoverage {
  trackEarliestMs: number | null;
  trackLatestMs: number | null;
  trackEntityCount: number;
  /** Coarsest downsampled spacing (ms) across active tracks when > 1 min, else null. */
  maxSampleStepMs: number | null;
  eventEarliestMs: number | null;
  eventLatestMs: number | null;
  earliestMs: number | null;
  latestMs: number | null;
}

interface PackedTrack {
  layerId: string;
  entityId: string;
  /** Packed stride-4 buffer: `[timeMs, lon, lat, altitudeOrNaN]`. */
  data: Float64Array;
  /** 1 iff a true observation gap (> observationGapMs) immediately preceded sample `i`. */
  gaps: Uint8Array;
  count: number;
  firstTimeMs: number;
  lastTimeMs: number;
  lastSeenMs: number;
  /** Lightweight metadata snapshot (without trail) so vanished entities still replay. */
  snapshot: GeoEntityFeature | null;
}

function normalizeLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  let wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (wrapped === -180 && lon > 0) wrapped = 180;
  return wrapped;
}

function isValidCoord(lon: number, lat: number): boolean {
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function stripTrail(feature: GeoEntityFeature): GeoEntityFeature {
  if (!feature.properties.trail) return feature;
  const { trail: _dropped, ...restProps } = feature.properties;
  return {
    ...feature,
    properties: restProps,
  };
}

/**
 * Shortest-arc longitude interpolation that handles antimeridian crossings cleanly
 * (e.g. `179° -> -179°` at `t=0.5` yields `±180°`, never `0°`).
 */
export function interpolateLongitude(lonA: number, lonB: number, ratio: number): number {
  let delta = lonB - lonA;
  if (delta > 180) delta -= 360;
  else if (delta < -180) delta += 360;
  return normalizeLon(lonA + delta * ratio);
}

/**
 * Interpolates a chronologically ordered track at `targetMs`.
 * - Never extrapolates before the first or after the last recorded sample.
 * - Never bridges true observation gaps (`gapBefore === true`, or `dt > maxGapMs`
 *   when `gapBefore` is absent on raw external sample arrays).
 * - Trims the returned `trail` to `[targetMs - windowMs, targetMs]` when `windowMs` is given.
 * - Uses shortest-arc longitude across the antimeridian (`±180°`).
 */
export function interpolateTrackAt(
  samples: readonly HistorySample[],
  targetMs: number,
  maxGapMs = DEFAULT_MAX_INTERPOLATION_GAP_MS,
  windowMs?: number,
): InterpolatedTrackState | null {
  if (!Number.isFinite(targetMs) || samples.length < 2) return null;

  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (targetMs < first.timeMs || targetMs > last.timeMs) return null;

  // Binary search for the right-most index with timeMs <= targetMs
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid]!.timeMs <= targetMs) lo = mid;
    else hi = mid - 1;
  }

  const a = samples[lo]!;
  const b = lo + 1 < samples.length ? samples[lo + 1]! : a;

  const dt = b.timeMs - a.timeMs;
  const hasGapBetween =
    b !== a && (b.gapBefore !== undefined ? b.gapBefore : dt > maxGapMs);
  if (hasGapBetween && targetMs > a.timeMs) return null;

  const ratio = dt <= 0 || b === a ? 0 : (targetMs - a.timeMs) / dt;
  const lon = interpolateLongitude(a.lon, b.lon, ratio);
  const lat = a.lat + (b.lat - a.lat) * ratio;
  const altitudeMeters =
    a.altitudeMeters !== undefined && b.altitudeMeters !== undefined
      ? a.altitudeMeters + (b.altitudeMeters - a.altitudeMeters) * ratio
      : (a.altitudeMeters ?? b.altitudeMeters);

  let headingDeg: number | undefined;
  if (Math.abs(a.lon - b.lon) > 1e-6 || Math.abs(a.lat - b.lat) > 1e-6) {
    headingDeg = initialBearingDeg(a, b);
  } else if (lo > 0) {
    const prev = samples[lo - 1]!;
    const prevGap =
      a.gapBefore !== undefined ? a.gapBefore : a.timeMs - prev.timeMs > maxGapMs;
    if (
      !prevGap &&
      (Math.abs(prev.lon - a.lon) > 1e-6 || Math.abs(prev.lat - a.lat) > 1e-6)
    ) {
      headingDeg = initialBearingDeg(prev, a);
    }
  }

  const trailCutoffMs =
    windowMs !== undefined && Number.isFinite(windowMs) ? targetMs - windowMs : -Infinity;

  // Walk backward from `lo` while staying inside `windowMs` and not crossing any gap
  let segStart = lo;
  while (segStart > 0) {
    const curr = samples[segStart]!;
    const prev = samples[segStart - 1]!;
    const gap =
      curr.gapBefore !== undefined
        ? curr.gapBefore
        : curr.timeMs - prev.timeMs > maxGapMs;
    if (gap || prev.timeMs < trailCutoffMs) break;
    segStart -= 1;
  }

  const trail: TrailPoint[] = [];
  for (let i = segStart; i <= lo; i++) {
    const s = samples[i]!;
    if (s.timeMs < trailCutoffMs) continue;
    trail.push({
      lon: s.lon,
      lat: s.lat,
      ...(s.altitudeMeters !== undefined ? { altitudeMeters: s.altitudeMeters } : {}),
      timestamp: new Date(s.timeMs).toISOString(),
    });
  }

  const isoTarget = new Date(targetMs).toISOString();
  const tail = trail[trail.length - 1];
  if (
    !tail ||
    tail.timestamp !== isoTarget ||
    Math.abs(tail.lon - lon) > 1e-6 ||
    Math.abs(tail.lat - lat) > 1e-6
  ) {
    trail.push({
      lon,
      lat,
      ...(altitudeMeters !== undefined ? { altitudeMeters } : {}),
      timestamp: isoTarget,
    });
  }

  return {
    lon,
    lat,
    ...(altitudeMeters !== undefined ? { altitudeMeters } : {}),
    ...(headingDeg !== undefined ? { headingDeg } : {}),
    timestamp: isoTarget,
    trail,
  };
}

/**
 * Evaluates a single entity feature at a historical playback instant `cursorMs`
 * within the active lookback `windowMs`.
 */
export function projectFeatureAtTime<TMetadata extends Record<string, unknown>>(
  feature: GeoEntityFeature<TMetadata>,
  historySamples: readonly HistorySample[],
  cursorMs: number,
  windowMs: number,
  maxGapMs = DEFAULT_MAX_INTERPOLATION_GAP_MS,
): GeoEntityFeature<TMetadata> | null {
  if (feature.geometry.type === 'Point' && historySamples.length >= 2) {
    const interp = interpolateTrackAt(historySamples, cursorMs, maxGapMs, windowMs);
    if (!interp) return null;
    return {
      ...feature,
      geometry: {
        type: 'Point',
        coordinates: [interp.lon, interp.lat],
      },
      properties: {
        ...feature.properties,
        timestamp: interp.timestamp,
        ...(interp.headingDeg !== undefined ? { headingDeg: interp.headingDeg } : {}),
        ...(interp.altitudeMeters !== undefined
          ? { altitudeMeters: interp.altitudeMeters }
          : {}),
        trail: interp.trail,
      },
    };
  }

  if (feature.properties.category === 'cameras') {
    return feature;
  }

  const featMs = Date.parse(feature.properties.timestamp);
  if (!Number.isFinite(featMs)) return null;
  if (featMs > cursorMs || featMs < cursorMs - windowMs) return null;
  return feature;
}

/**
 * Memory-bounded client-side trajectory recorder backed by packed `Float64Array`
 * + `Uint8Array` buffers (33 bytes/sample; ~21.1 MB typed-array ceiling at
 * 10,000 entities x 64 samples).
 * - Separates real observation gaps (`gaps[i] = 1` when observed delta > 15 min)
 *   from adaptive thinning so 1h/6h/24h continuous tracks stay 100% playable
 *   without bridging real telemetry outages or background-tab pauses.
 * - Supports chronological insertion of historical breadcrumbs (e.g. SGP4 tracks).
 * - Retains lightweight feature metadata so entities that left the viewport still
 *   replay cleanly at their past positions.
 * - Exposes O(1) track bounds and zero-allocation playback interpolation.
 */
export class ClientHistoryBuffer {
  private readonly tracks = new Map<string, PackedTrack>();

  constructor(
    readonly maxEntities = DEFAULT_HISTORY_MAX_ENTITIES,
    readonly maxPointsPerEntity = DEFAULT_HISTORY_MAX_POINTS,
    readonly retentionMs = DEFAULT_HISTORY_RETENTION_MS,
    readonly minSampleIntervalMs = DEFAULT_HISTORY_MIN_SAMPLE_MS,
    readonly observationGapMs = DEFAULT_MAX_INTERPOLATION_GAP_MS,
  ) {}

  static key(layerId: string, entityId: string): string {
    return `${layerId}\0${entityId}`;
  }

  /** Records a feature's bundled `trail` (if any), metadata snapshot, and current observation. */
  recordFeature(layerId: string, feature: GeoEntityFeature, nowMs = Date.now()): void {
    if (feature.geometry.type !== 'Point') return;
    if (
      feature.properties.category === 'cameras' ||
      feature.properties.category === 'infrastructure'
    ) {
      return;
    }

    const entityId = feature.properties.id;
    const k = ClientHistoryBuffer.key(layerId, entityId);
    const trail = feature.properties.trail;
    if (trail && trail.length > 0) {
      this.recordTrail(layerId, entityId, trail, nowMs, feature);
    }

    const [lon, lat] = feature.geometry.coordinates;
    const t = Date.parse(feature.properties.timestamp);
    if (lon !== undefined && lat !== undefined && Number.isFinite(t)) {
      this.recordSampleInternal(
        k,
        layerId,
        entityId,
        {
          timeMs: t,
          lon,
          lat,
          altitudeMeters: feature.properties.altitudeMeters,
        },
        nowMs,
        feature,
      );
    }
  }

  /**
   * Records an array of historical `TrailPoint` breadcrumbs (e.g. on-demand SGP4 tracks)
   * in chronological order, even when their timestamps precede the already-recorded current fix.
   */
  recordTrail(
    layerId: string,
    entityId: string,
    points: readonly TrailPoint[],
    nowMs = Date.now(),
    snapshot?: GeoEntityFeature,
  ): void {
    if (points.length === 0) return;
    const k = ClientHistoryBuffer.key(layerId, entityId);
    const parsed: HistorySample[] = [];
    for (const pt of points) {
      const t = Date.parse(pt.timestamp);
      if (Number.isFinite(t) && isValidCoord(pt.lon, pt.lat)) {
        parsed.push({
          timeMs: t,
          lon: pt.lon,
          lat: pt.lat,
          altitudeMeters: pt.altitudeMeters,
        });
      }
    }
    parsed.sort((a, b) => a.timeMs - b.timeMs);
    for (const sample of parsed) {
      this.recordSampleInternal(k, layerId, entityId, sample, nowMs, snapshot);
    }
  }

  /** Records a single timestamped observation for `key` (supports out-of-order insertion). */
  recordSample(key: string, sample: HistorySample, nowMs = Date.now()): void {
    const sep = key.indexOf('\0');
    const layerId = sep >= 0 ? key.slice(0, sep) : '';
    const entityId = sep >= 0 ? key.slice(sep + 1) : key;
    this.recordSampleInternal(key, layerId, entityId, sample, nowMs);
  }

  private recordSampleInternal(
    key: string,
    layerId: string,
    entityId: string,
    sample: HistorySample,
    nowMs: number,
    snapshot?: GeoEntityFeature,
  ): void {
    if (!Number.isFinite(sample.timeMs) || !isValidCoord(sample.lon, sample.lat)) return;
    if (nowMs - sample.timeMs > this.retentionMs) return;

    let entry = this.tracks.get(key);
    if (!entry) {
      if (this.tracks.size >= this.maxEntities) {
        this.prune(nowMs);
        if (this.tracks.size >= this.maxEntities) {
          const oldestKey = this.tracks.keys().next().value;
          if (oldestKey !== undefined) this.tracks.delete(oldestKey);
        }
      }
      entry = {
        layerId,
        entityId,
        data: new Float64Array(this.maxPointsPerEntity * STRIDE),
        gaps: new Uint8Array(this.maxPointsPerEntity),
        count: 0,
        firstTimeMs: sample.timeMs,
        lastTimeMs: sample.timeMs,
        lastSeenMs: nowMs,
        snapshot: snapshot ? stripTrail(snapshot) : null,
      };
      this.tracks.set(key, entry);
    } else if (snapshot) {
      entry.snapshot = stripTrail(snapshot);
    }

    entry.lastSeenMs = nowMs;
    const alt =
      sample.altitudeMeters !== undefined && Number.isFinite(sample.altitudeMeters)
        ? sample.altitudeMeters
        : Number.NaN;

    // Fast path: empty or strictly newer than latest sample
    if (entry.count === 0) {
      this.writeSlot(entry, 0, sample.timeMs, sample.lon, sample.lat, alt, 0);
      entry.count = 1;
      entry.firstTimeMs = sample.timeMs;
      entry.lastTimeMs = sample.timeMs;
      return;
    }

    const lastIdx = entry.count - 1;
    const lastOffset = lastIdx * STRIDE;
    const lastTime = entry.data[lastOffset]!;

    if (sample.timeMs > lastTime) {
      const lastLon = entry.data[lastOffset + 1]!;
      const lastLat = entry.data[lastOffset + 2]!;
      if (
        sample.timeMs - lastTime < this.minSampleIntervalMs &&
        Math.abs(sample.lon - lastLon) < 1e-5 &&
        Math.abs(sample.lat - lastLat) < 1e-5
      ) {
        return;
      }

      const gapFlag =
        sample.gapBefore !== undefined
          ? sample.gapBefore
            ? 1
            : 0
          : sample.timeMs - lastTime > this.observationGapMs
            ? 1
            : 0;

      if (entry.count >= this.maxPointsPerEntity) {
        this.compactTrack(entry, sample.timeMs);
      }

      const idx = entry.count;
      this.writeSlot(entry, idx, sample.timeMs, sample.lon, sample.lat, alt, gapFlag);
      entry.count += 1;
      entry.firstTimeMs = entry.data[0]!;
      entry.lastTimeMs = sample.timeMs;
      return;
    }

    // Out-of-order / historical insertion (e.g. SGP4 selectedTrail arriving after live fix)
    let lo = 0;
    let hi = entry.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = entry.data[mid * STRIDE]!;
      if (t === sample.timeMs) {
        entry.data[mid * STRIDE + 1] = sample.lon;
        entry.data[mid * STRIDE + 2] = sample.lat;
        entry.data[mid * STRIDE + 3] = alt;
        return;
      }
      if (t < sample.timeMs) lo = mid + 1;
      else hi = mid - 1;
    }
    const insertAt = lo;

    // Skip near-duplicate adjacent sample within minSampleIntervalMs
    if (insertAt > 0) {
      const prevOff = (insertAt - 1) * STRIDE;
      if (
        sample.timeMs - entry.data[prevOff]! < this.minSampleIntervalMs &&
        Math.abs(sample.lon - entry.data[prevOff + 1]!) < 1e-5 &&
        Math.abs(sample.lat - entry.data[prevOff + 2]!) < 1e-5
      ) {
        return;
      }
    }

    if (entry.count >= this.maxPointsPerEntity) {
      this.compactTrack(entry, Math.max(nowMs, entry.lastTimeMs));
      // Re-find insert position after compaction
      lo = 0;
      hi = entry.count - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const t = entry.data[mid * STRIDE]!;
        if (t === sample.timeMs) return;
        if (t < sample.timeMs) lo = mid + 1;
        else hi = mid - 1;
      }
    }

    const pos = lo;
    // Capture whether the existing segment at `pos` was already continuous (no observation gap)
    // before shifting, so inserting into a downsampled continuous span never invents false gaps (m3).
    const insideContinuousSpan = pos > 0 && pos < entry.count && entry.gaps[pos] === 0;

    // Shift [pos .. count-1] right by 1
    entry.data.copyWithin((pos + 1) * STRIDE, pos * STRIDE, entry.count * STRIDE);
    entry.gaps.copyWithin(pos + 1, pos, entry.count);
    entry.count += 1;

    const gapBefore =
      pos === 0 || insideContinuousSpan
        ? 0
        : sample.gapBefore !== undefined
          ? sample.gapBefore
            ? 1
            : 0
          : sample.timeMs - entry.data[(pos - 1) * STRIDE]! > this.observationGapMs
            ? 1
            : 0;
    this.writeSlot(entry, pos, sample.timeMs, sample.lon, sample.lat, alt, gapBefore);

    // Recompute gap flag on the immediately following sample only if not inside a continuous span
    if (pos + 1 < entry.count) {
      if (insideContinuousSpan) {
        entry.gaps[pos + 1] = 0;
      } else {
        const nextTime = entry.data[(pos + 1) * STRIDE]!;
        entry.gaps[pos + 1] = nextTime - sample.timeMs > this.observationGapMs ? 1 : 0;
      }
    }

    entry.firstTimeMs = entry.data[0]!;
    entry.lastTimeMs = entry.data[(entry.count - 1) * STRIDE]!;
  }

  private writeSlot(
    entry: PackedTrack,
    idx: number,
    timeMs: number,
    lon: number,
    lat: number,
    alt: number,
    gapFlag: number,
  ): void {
    const o = idx * STRIDE;
    entry.data[o] = timeMs;
    entry.data[o + 1] = lon;
    entry.data[o + 2] = lat;
    entry.data[o + 3] = alt;
    entry.gaps[idx] = gapFlag;
  }

  /**
   * Prunes expired samples past `retentionMs`, then drops the single least-informative
   * interior sample (smallest weighted temporal span, preserving higher density in the
   * recent 15-minute window and uniform coverage across older hours). Preserves all
   * `gaps` discontinuity flags and endpoints (`0` and `count - 1`).
   */
  private compactTrack(entry: PackedTrack, refNowMs: number): void {
    const cutoff = refNowMs - this.retentionMs;
    let firstValid = 0;
    while (firstValid < entry.count && entry.data[firstValid * STRIDE]! < cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      const remaining = entry.count - firstValid;
      entry.data.copyWithin(0, firstValid * STRIDE, entry.count * STRIDE);
      entry.gaps.copyWithin(0, firstValid, entry.count);
      entry.count = remaining;
      if (entry.count > 0) {
        entry.gaps[0] = 0;
        entry.firstTimeMs = entry.data[0]!;
        entry.lastTimeMs = entry.data[(entry.count - 1) * STRIDE]!;
      }
      if (entry.count < this.maxPointsPerEntity) return;
    }

    if (entry.count <= 2) return;

    // Pick interior index `1 .. count - 2` with smallest weighted span so older data
    // thins uniformly (never exponentially) while recent 15 min keeps higher density.
    let dropIdx = 1;
    let bestScore = Infinity;
    for (let i = 1; i < entry.count - 1; i++) {
      // Never drop a boundary immediately before or after a real observation gap
      if (entry.gaps[i] === 1 || entry.gaps[i + 1] === 1) continue;
      const tPrev = entry.data[(i - 1) * STRIDE]!;
      const tCurr = entry.data[i * STRIDE]!;
      const tNext = entry.data[(i + 1) * STRIDE]!;
      const span = tNext - tPrev;
      const isRecent = refNowMs - tCurr <= RECENT_HIGH_DENSITY_MS;
      const score = isRecent ? span * RECENT_WEIGHT : span;
      if (score < bestScore) {
        bestScore = score;
        dropIdx = i;
      }
    }

    // Propagate any observation gap flag onto the surviving successor
    if (entry.gaps[dropIdx] === 1 && dropIdx + 1 < entry.count) {
      entry.gaps[dropIdx + 1] = 1;
    }

    entry.data.copyWithin(dropIdx * STRIDE, (dropIdx + 1) * STRIDE, entry.count * STRIDE);
    entry.gaps.copyWithin(dropIdx, dropIdx + 1, entry.count);
    entry.count -= 1;
    entry.firstTimeMs = entry.data[0]!;
    entry.lastTimeMs = entry.data[(entry.count - 1) * STRIDE]!;
  }

  /** Zero-allocation interpolation directly over the packed typed array. */
  interpolateAt(
    layerId: string,
    entityId: string,
    targetMs: number,
    windowMs?: number,
  ): InterpolatedTrackState | null {
    const entry = this.tracks.get(ClientHistoryBuffer.key(layerId, entityId));
    if (!entry || entry.count < 2) return null;
    if (!Number.isFinite(targetMs)) return null;
    if (targetMs < entry.firstTimeMs || targetMs > entry.lastTimeMs) return null;

    const { data, gaps, count } = entry;
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (data[mid * STRIDE]! <= targetMs) lo = mid;
      else hi = mid - 1;
    }

    const aOff = lo * STRIDE;
    const bIdx = lo + 1 < count ? lo + 1 : lo;
    const bOff = bIdx * STRIDE;

    if (bIdx !== lo && gaps[bIdx] === 1 && targetMs > data[aOff]!) {
      return null;
    }

    const tA = data[aOff]!;
    const lonA = data[aOff + 1]!;
    const latA = data[aOff + 2]!;
    const altA = data[aOff + 3]!;

    const tB = data[bOff]!;
    const lonB = data[bOff + 1]!;
    const latB = data[bOff + 2]!;
    const altB = data[bOff + 3]!;

    const dt = tB - tA;
    const ratio = dt <= 0 || bIdx === lo ? 0 : (targetMs - tA) / dt;
    const lon = interpolateLongitude(lonA, lonB, ratio);
    const lat = latA + (latB - latA) * ratio;
    const hasAltA = !Number.isNaN(altA);
    const hasAltB = !Number.isNaN(altB);
    const altitudeMeters =
      hasAltA && hasAltB
        ? altA + (altB - altA) * ratio
        : hasAltA
          ? altA
          : hasAltB
            ? altB
            : undefined;

    let headingDeg: number | undefined;
    if (Math.abs(lonA - lonB) > 1e-6 || Math.abs(latA - latB) > 1e-6) {
      headingDeg = initialBearingDeg({ lon: lonA, lat: latA }, { lon: lonB, lat: latB });
    } else if (lo > 0 && gaps[lo] === 0) {
      const pOff = (lo - 1) * STRIDE;
      const pLon = data[pOff + 1]!;
      const pLat = data[pOff + 2]!;
      if (Math.abs(pLon - lonA) > 1e-6 || Math.abs(pLat - latA) > 1e-6) {
        headingDeg = initialBearingDeg(
          { lon: pLon, lat: pLat },
          { lon: lonA, lat: latA },
        );
      }
    }

    const trailCutoffMs =
      windowMs !== undefined && Number.isFinite(windowMs)
        ? targetMs - windowMs
        : -Infinity;

    let segStart = lo;
    while (segStart > 0) {
      if (gaps[segStart] === 1 || data[(segStart - 1) * STRIDE]! < trailCutoffMs) break;
      segStart -= 1;
    }

    const trail: TrailPoint[] = [];
    for (let i = segStart; i <= lo; i++) {
      const o = i * STRIDE;
      const t = data[o]!;
      if (t < trailCutoffMs) continue;
      const alt = data[o + 3]!;
      trail.push({
        lon: data[o + 1]!,
        lat: data[o + 2]!,
        ...(Number.isNaN(alt) ? {} : { altitudeMeters: alt }),
        timestamp: new Date(t).toISOString(),
      });
    }

    const isoTarget = new Date(targetMs).toISOString();
    const tail = trail[trail.length - 1];
    if (
      !tail ||
      tail.timestamp !== isoTarget ||
      Math.abs(tail.lon - lon) > 1e-6 ||
      Math.abs(tail.lat - lat) > 1e-6
    ) {
      trail.push({
        lon,
        lat,
        ...(altitudeMeters !== undefined ? { altitudeMeters } : {}),
        timestamp: isoTarget,
      });
    }

    return {
      lon,
      lat,
      ...(altitudeMeters !== undefined ? { altitudeMeters } : {}),
      ...(headingDeg !== undefined ? { headingDeg } : {}),
      timestamp: isoTarget,
      trail,
    };
  }

  /** Returns true when `(layerId, entityId)` has at least 2 recorded track points. */
  hasTrack(layerId: string, entityId: string): boolean {
    const entry = this.tracks.get(ClientHistoryBuffer.key(layerId, entityId));
    return entry !== undefined && entry.count >= 2;
  }

  /** Returns the lightweight archived metadata snapshot for `(layerId, entityId)`, if any. */
  getSnapshot(layerId: string, entityId: string): GeoEntityFeature | null {
    return this.tracks.get(ClientHistoryBuffer.key(layerId, entityId))?.snapshot ?? null;
  }

  /**
   * Returns archived feature snapshots belonging to `layerId` whose entity ID is not
   * in `excludeIds` (so aircraft/vessels that left the viewport still replay in the past).
   */
  getArchivedFeaturesForLayer(
    layerId: string,
    excludeIds: ReadonlySet<string>,
  ): GeoEntityFeature[] {
    const out: GeoEntityFeature[] = [];
    for (const entry of this.tracks.values()) {
      if (entry.layerId !== layerId || entry.count < 2 || !entry.snapshot) continue;
      if (excludeIds.has(entry.entityId)) continue;
      out.push(entry.snapshot);
    }
    return out;
  }

  /**
   * O(tracks) zero-allocation track bounds & coarsest continuous sample step across
   * all tracks belonging to enabled layer IDs.
   */
  getTrackStats(enabledLayerIds: ReadonlySet<string>): {
    earliestMs: number | null;
    latestMs: number | null;
    entityCount: number;
    maxSampleStepMs: number | null;
  } {
    let earliestMs: number | null = null;
    let latestMs: number | null = null;
    let entityCount = 0;
    let maxStep = 0;

    for (const entry of this.tracks.values()) {
      if (entry.count < 2 || !enabledLayerIds.has(entry.layerId)) continue;
      entityCount += 1;
      if (earliestMs === null || entry.firstTimeMs < earliestMs) {
        earliestMs = entry.firstTimeMs;
      }
      if (latestMs === null || entry.lastTimeMs > latestMs) {
        latestMs = entry.lastTimeMs;
      }
      // Estimate average continuous step without allocating (only when thinned)
      if (entry.count >= this.maxPointsPerEntity - 1) {
        const avgStep = (entry.lastTimeMs - entry.firstTimeMs) / (entry.count - 1);
        if (avgStep > maxStep) maxStep = avgStep;
      }
    }

    return {
      earliestMs,
      latestMs,
      entityCount,
      maxSampleStepMs: maxStep >= 60_000 ? Math.round(maxStep) : null,
    };
  }

  /** Returns all recorded samples for `(layerId, entityId)` in chronological order. */
  getSamples(layerId: string, entityId: string): HistorySample[] {
    const entry = this.tracks.get(ClientHistoryBuffer.key(layerId, entityId));
    if (!entry || entry.count === 0) return [];
    const out: HistorySample[] = new Array(entry.count);
    for (let i = 0; i < entry.count; i++) {
      const o = i * STRIDE;
      const alt = entry.data[o + 3]!;
      out[i] = {
        timeMs: entry.data[o]!,
        lon: entry.data[o + 1]!,
        lat: entry.data[o + 2]!,
        ...(Number.isNaN(alt) ? {} : { altitudeMeters: alt }),
        gapBefore: entry.gaps[i] === 1,
      };
    }
    return out;
  }

  /** Evicts all tracks unseen past `retentionMs`. */
  prune(nowMs = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.tracks.entries()) {
      if (nowMs - entry.lastSeenMs > this.retentionMs) {
        this.tracks.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.tracks.clear();
  }

  get size(): number {
    return this.tracks.size;
  }

  /** Exact typed-array byte footprint currently allocated for track samples + gap flags. */
  estimatedBytes(): number {
    const bytesPerTrack =
      this.maxPointsPerEntity * STRIDE * Float64Array.BYTES_PER_ELEMENT +
      this.maxPointsPerEntity * Uint8Array.BYTES_PER_ELEMENT;
    return this.tracks.size * bytesPerTrack;
  }
}

/**
 * Computes honest observed coverage across enabled layers in O(tracks + eventFeatures)
 * with zero per-sample array allocations.
 */
export function computeTimelineCoverage(
  history: ClientHistoryBuffer,
  layers: readonly LayerDescriptor[],
  enabledLayers: Record<string, boolean>,
  layerData: Record<string, { features: GeoEntityFeature[] } | undefined>,
): TimelineCoverage {
  const enabledIds = new Set<string>();
  let eventEarliestMs: number | null = null;
  let eventLatestMs: number | null = null;

  for (const layer of layers) {
    if (enabledLayers[layer.id] === false) continue;
    enabledIds.add(layer.id);

    const features = layerData[layer.id]?.features ?? [];
    for (const feat of features) {
      if (
        feat.properties.category === 'cameras' ||
        feat.properties.category === 'infrastructure'
      ) {
        continue;
      }
      if (history.hasTrack(layer.id, feat.properties.id)) continue;
      const t = Date.parse(feat.properties.timestamp);
      if (Number.isFinite(t)) {
        if (eventEarliestMs === null || t < eventEarliestMs) eventEarliestMs = t;
        if (eventLatestMs === null || t > eventLatestMs) eventLatestMs = t;
      }
    }
  }

  const trackStats = history.getTrackStats(enabledIds);
  const starts = [trackStats.earliestMs, eventEarliestMs].filter(
    (v): v is number => v !== null,
  );
  const ends = [trackStats.latestMs, eventLatestMs].filter(
    (v): v is number => v !== null,
  );

  return {
    trackEarliestMs: trackStats.earliestMs,
    trackLatestMs: trackStats.latestMs,
    trackEntityCount: trackStats.entityCount,
    maxSampleStepMs: trackStats.maxSampleStepMs,
    eventEarliestMs,
    eventLatestMs,
    earliestMs: starts.length > 0 ? Math.min(...starts) : null,
    latestMs: ends.length > 0 ? Math.max(...ends) : null,
  };
}
