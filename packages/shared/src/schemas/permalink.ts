import { z } from 'zod';

/** Supported workbench tool modes encoded in URL permalinks. */
export const permalinkModeSchema = z.enum(['globe', 'chronolocation', 'wayback']);

/** Supported MapLibre projections encoded in URL permalinks. */
export const permalinkProjectionSchema = z.enum(['globe', 'mercator']);

/** How the Wayback comparator shows both releases. */
export const waybackModeSchema = z.enum(['swipe', 'fade', 'blink']);
export type WaybackMode = z.infer<typeof waybackModeSchema>;

/** Supported timeline lookback window presets encoded in URL permalinks. */
export const timelineWindowSchema = z.enum(['1h', '6h', '24h']);

const layerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/);
const filterIdSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const MAX_FILTER_ENTRIES = 24;
export const MAX_FILTER_TEXT = 64;
export const MAX_MEASURE_PERMALINK_POINTS = 24;
const filterValueSchema = z.union([
  z.string().max(MAX_FILTER_TEXT),
  z.number().finite(),
  z.boolean(),
]);

const wgs84PointSchema = z.object({
  lon: z.number().finite().min(-180).max(180),
  lat: z.number().finite().min(-90).max(90),
});

/** Full validated URL permalink state for OpenArgos. */
export const permalinkStateSchema = z.object({
  mode: permalinkModeSchema,
  lon: z.number().finite().min(-180).max(180),
  lat: z.number().finite().min(-90).max(90),
  zoom: z.number().finite().min(0).max(22),
  pitch: z.number().finite().min(0).max(75),
  bearing: z.number().finite().min(-180).max(180),
  projection: permalinkProjectionSchema,
  buildings: z.boolean(),
  terrain: z.boolean().optional(),
  disabledLayers: z.array(layerIdSchema).max(32),
  layerFilters: z
    .record(layerIdSchema, z.record(filterIdSchema, filterValueSchema))
    .optional(),
  chronoTarget: z
    .object({
      lon: z.number().finite().min(-180).max(180),
      lat: z.number().finite().min(-90).max(90),
    })
    .nullable()
    .optional(),
  chronoTimeIso: z.string().datetime().optional(),
  chronoHeightMeters: z.number().finite().min(0).max(1000).optional(),
  waybackBefore: z.number().int().positive().nullable().optional(),
  waybackAfter: z.number().int().positive().nullable().optional(),
  waybackSwipe: z.number().int().min(0).max(100).optional(),
  waybackMode: waybackModeSchema.optional(),
  waybackOpacity: z.number().int().min(0).max(100).optional(),
  measurePoints: z.array(wgs84PointSchema).max(MAX_MEASURE_PERMALINK_POINTS).optional(),
  timelineWindow: timelineWindowSchema.optional(),
  timelineAtIso: z.string().datetime().optional(),
});

export type PermalinkState = z.infer<typeof permalinkStateSchema>;
export type PartialPermalinkState = Partial<PermalinkState>;

function parseFiniteNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseIntStrict(raw: string | null): number | undefined {
  if (raw === null || !/^\d+$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Decodes `<layer>.<filter>.<s|n|b><value>`; returns `null` for anything malformed. */
function parseFilterParam(raw: string) {
  const match = /^([^.]+)\.([^.]+)\.([snb])(.*)$/s.exec(raw);
  if (!match) return null;
  const [, layerId = '', filterId = '', type, text = ''] = match;
  if (!layerIdSchema.safeParse(layerId).success) return null;
  if (!filterIdSchema.safeParse(filterId).success) return null;

  let value: string | number | boolean | undefined;
  if (type === 's') value = text;
  else if (type === 'n') value = parseFiniteNumber(text);
  else if (text === '1' || text === '0') value = text === '1';
  const parsed = filterValueSchema.safeParse(value);
  return parsed.success ? { layerId, filterId, value: parsed.data } : null;
}

/**
 * Makes user-typed filter state safe to serialize: long text is truncated and entries
 * with invalid ids or values are dropped instead of failing schema validation.
 */
function sanitizeLayerFilters(
  layerFilters: PermalinkState['layerFilters'],
): NonNullable<PermalinkState['layerFilters']> {
  const safe: NonNullable<PermalinkState['layerFilters']> = {};
  for (const [layerId, values] of Object.entries(layerFilters ?? {})) {
    if (!layerIdSchema.safeParse(layerId).success) continue;
    for (const [filterId, raw] of Object.entries(values)) {
      if (!filterIdSchema.safeParse(filterId).success) continue;
      const value = filterValueSchema.safeParse(
        typeof raw === 'string' ? raw.slice(0, MAX_FILTER_TEXT) : raw,
      );
      if (value.success) safe[layerId] = { ...safe[layerId], [filterId]: value.data };
    }
  }
  return safe;
}

/** Sanitizes user measurement points so `serializePermalink` never throws on overflow or NaN. */
function sanitizeMeasurePoints(
  points: PermalinkState['measurePoints'],
): NonNullable<PermalinkState['measurePoints']> | undefined {
  if (!points || points.length === 0) return undefined;
  const safe: NonNullable<PermalinkState['measurePoints']> = [];
  for (const pt of points) {
    const parsed = wgs84PointSchema.safeParse(pt);
    if (parsed.success) {
      safe.push(parsed.data);
      if (safe.length >= MAX_MEASURE_PERMALINK_POINTS) break;
    }
  }
  return safe.length > 0 ? safe : undefined;
}

/** Parses `m=lat,lon;lat,lon;...` into validated WGS84 points, dropping malformed entries safely. */
function parseMeasureParam(
  raw: string | null,
): NonNullable<PermalinkState['measurePoints']> | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const points: NonNullable<PermalinkState['measurePoints']> = [];
  for (const segment of raw.split(';')) {
    const parts = segment.split(',');
    if (parts.length !== 2) continue;
    const lat = parseFiniteNumber(parts[0] ?? null);
    const lon = parseFiniteNumber(parts[1] ?? null);
    const parsed = wgs84PointSchema.safeParse({ lon, lat });
    if (parsed.success) {
      points.push(parsed.data);
      if (points.length >= MAX_MEASURE_PERMALINK_POINTS) break;
    }
  }
  return points.length > 0 ? points : undefined;
}

/** Encodes active filters, skipping values that mean "no filtering". */
function encodeFilterParams(
  layerFilters: NonNullable<PermalinkState['layerFilters']>,
): string[] {
  const encoded: string[] = [];
  for (const [layerId, values] of Object.entries(layerFilters)) {
    for (const [filterId, value] of Object.entries(values)) {
      if (value === '' || value === 'all' || value === false) continue;
      const tag =
        typeof value === 'string'
          ? `s${value}`
          : typeof value === 'number'
            ? `n${value}`
            : 'b1';
      encoded.push(`${layerId}.${filterId}.${tag}`);
    }
  }
  return encoded.sort().slice(0, MAX_FILTER_ENTRIES);
}

/**
 * Parses URL query parameters into a validated `PartialPermalinkState`.
 * Every parameter is validated independently via Zod so a single corrupt or out-of-range
 * parameter is safely ignored without crashing the app or dropping valid sibling fields.
 */
export function parsePermalink(search: string): PartialPermalinkState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const result: PartialPermalinkState = {};

  const mode = permalinkModeSchema.safeParse(params.get('mode'));
  if (mode.success) result.mode = mode.data;

  const lon = z
    .number()
    .finite()
    .min(-180)
    .max(180)
    .safeParse(parseFiniteNumber(params.get('lon')));
  if (lon.success) result.lon = lon.data;

  const lat = z
    .number()
    .finite()
    .min(-90)
    .max(90)
    .safeParse(parseFiniteNumber(params.get('lat')));
  if (lat.success) result.lat = lat.data;

  const zoom = z
    .number()
    .finite()
    .min(0)
    .max(22)
    .safeParse(parseFiniteNumber(params.get('z')));
  if (zoom.success) result.zoom = zoom.data;

  const pitch = z
    .number()
    .finite()
    .min(0)
    .max(75)
    .safeParse(parseFiniteNumber(params.get('p')));
  if (pitch.success) result.pitch = pitch.data;

  const bearing = z
    .number()
    .finite()
    .min(-180)
    .max(180)
    .safeParse(parseFiniteNumber(params.get('b')));
  if (bearing.success) result.bearing = bearing.data;

  const proj = permalinkProjectionSchema.safeParse(params.get('proj'));
  if (proj.success) result.projection = proj.data;

  const bld = params.get('bld');
  if (bld === '0' || bld === 'false') result.buildings = false;
  else if (bld === '1' || bld === 'true') result.buildings = true;

  const ter = params.get('ter');
  if (ter === '1' || ter === 'true') result.terrain = true;
  else if (ter === '0' || ter === 'false') result.terrain = false;

  const offRaw = params.get('off');
  if (offRaw !== null && offRaw.trim() !== '') {
    const validIds = offRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => layerIdSchema.safeParse(s).success)
      .slice(0, 32);
    if (validIds.length > 0) {
      result.disabledLayers = Array.from(new Set(validIds));
    }
  }

  for (const raw of params.getAll('f').slice(0, MAX_FILTER_ENTRIES)) {
    const entry = parseFilterParam(raw);
    if (!entry) continue;
    result.layerFilters ??= {};
    result.layerFilters[entry.layerId] = {
      ...result.layerFilters[entry.layerId],
      [entry.filterId]: entry.value,
    };
  }

  const clon = z
    .number()
    .finite()
    .min(-180)
    .max(180)
    .safeParse(parseFiniteNumber(params.get('clon')));
  const clat = z
    .number()
    .finite()
    .min(-90)
    .max(90)
    .safeParse(parseFiniteNumber(params.get('clat')));
  if (clon.success && clat.success) {
    result.chronoTarget = { lon: clon.data, lat: clat.data };
  }

  const ctimeRaw = params.get('ctime');
  if (ctimeRaw) {
    const ctime = z.string().datetime().safeParse(ctimeRaw);
    if (ctime.success) result.chronoTimeIso = ctime.data;
  }

  const ch = z
    .number()
    .finite()
    .min(0)
    .max(1000)
    .safeParse(parseFiniteNumber(params.get('ch')));
  if (ch.success) result.chronoHeightMeters = ch.data;

  const wb = z
    .number()
    .int()
    .positive()
    .safeParse(parseIntStrict(params.get('wb')));
  if (wb.success) result.waybackBefore = wb.data;

  const wa = z
    .number()
    .int()
    .positive()
    .safeParse(parseIntStrict(params.get('wa')));
  if (wa.success) result.waybackAfter = wa.data;

  const ws = z
    .number()
    .int()
    .min(0)
    .max(100)
    .safeParse(parseIntStrict(params.get('ws')));
  if (ws.success) result.waybackSwipe = ws.data;

  const wm = waybackModeSchema.safeParse(params.get('wm'));
  if (wm.success) result.waybackMode = wm.data;

  const wo = z
    .number()
    .int()
    .min(0)
    .max(100)
    .safeParse(parseIntStrict(params.get('wo')));
  if (wo.success) result.waybackOpacity = wo.data;

  const measurePoints = parseMeasureParam(params.get('m'));
  if (measurePoints) result.measurePoints = measurePoints;

  const tw = timelineWindowSchema.safeParse(params.get('tw'));
  if (tw.success) result.timelineWindow = tw.data;

  const tpRaw = params.get('tp');
  if (tpRaw) {
    const tp = z.string().datetime().safeParse(tpRaw);
    if (tp.success) result.timelineAtIso = tp.data;
  }

  return result;
}

/**
 * Serializes a validated `PermalinkState` into a deterministic URL query string (starting with `?`).
 * Keeps URLs compact by omitting default values and mode-specific params when not active.
 */
export function serializePermalink(state: PermalinkState): string {
  const valid = permalinkStateSchema.parse({
    ...state,
    layerFilters: sanitizeLayerFilters(state.layerFilters),
    measurePoints: sanitizeMeasurePoints(state.measurePoints),
  });
  const params = new URLSearchParams();

  params.set('mode', valid.mode);
  params.set('lat', valid.lat.toFixed(4));
  params.set('lon', valid.lon.toFixed(4));
  params.set('z', valid.zoom.toFixed(2));
  if (valid.pitch !== 0) params.set('p', String(Math.round(valid.pitch)));
  if (valid.bearing !== 0) params.set('b', String(Math.round(valid.bearing)));
  if (valid.projection !== 'globe') params.set('proj', valid.projection);
  if (!valid.buildings) params.set('bld', '0');
  if (valid.terrain) params.set('ter', '1');

  if (valid.disabledLayers.length > 0) {
    params.set('off', [...valid.disabledLayers].sort().join(','));
  }

  for (const entry of encodeFilterParams(valid.layerFilters ?? {})) {
    params.append('f', entry);
  }

  if (valid.mode === 'chronolocation' || valid.chronoTarget) {
    if (valid.chronoTarget) {
      params.set('clat', valid.chronoTarget.lat.toFixed(4));
      params.set('clon', valid.chronoTarget.lon.toFixed(4));
    }
    if (valid.chronoTimeIso) {
      params.set('ctime', valid.chronoTimeIso);
    }
    if (valid.chronoHeightMeters !== undefined) {
      params.set('ch', String(Math.round(valid.chronoHeightMeters)));
    }
  }

  if (valid.mode === 'wayback') {
    if (valid.waybackBefore) params.set('wb', String(valid.waybackBefore));
    if (valid.waybackAfter) params.set('wa', String(valid.waybackAfter));
    if (valid.waybackSwipe !== undefined) params.set('ws', String(valid.waybackSwipe));
    if (valid.waybackMode && valid.waybackMode !== 'swipe') {
      params.set('wm', valid.waybackMode);
      if (valid.waybackMode === 'fade' && valid.waybackOpacity !== undefined) {
        params.set('wo', String(valid.waybackOpacity));
      }
    }
  }

  if (valid.measurePoints && valid.measurePoints.length > 0) {
    params.set(
      'm',
      valid.measurePoints.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';'),
    );
  }

  if (valid.mode === 'globe') {
    if (valid.timelineWindow && (valid.timelineWindow !== '1h' || valid.timelineAtIso)) {
      params.set('tw', valid.timelineWindow);
    }
    if (valid.timelineAtIso) {
      params.set('tp', valid.timelineAtIso);
    }
  }

  return `?${params.toString()}`;
}
