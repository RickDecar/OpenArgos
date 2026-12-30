import { z } from 'zod';

const latSchema = z.number().finite().min(-90).max(90);
const lonSchema = z.number().finite().min(-180).max(180);

/** Outcome of reading user text as a coordinate pair. */
export type ParsedCoordinates =
  { ok: true; lat: number; lon: number } | { ok: false; reason: 'range' };

const DECIMAL =
  /^([+-]?\d+(?:\.\d+)?)\s*°?\s*([NS])?\s*(?:[,;]\s*|\s+)([+-]?\d+(?:\.\d+)?)\s*°?\s*([EWO])?$/i;
const DMS_PART = String.raw`(\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″]|'')\s*)?`;
const DMS = new RegExp(`^${DMS_PART}([NS])\\s*[,;]?\\s*${DMS_PART}([EWO])$`, 'i');

function sign(hemisphere: string | undefined): number {
  return hemisphere && /[SWO]/i.test(hemisphere) ? -1 : 1;
}

function validate(lat: number, lon: number): ParsedCoordinates {
  return latSchema.safeParse(lat).success && lonSchema.safeParse(lon).success
    ? { ok: true, lat, lon }
    : { ok: false, reason: 'range' };
}

/**
 * Parses `lat, lon` in decimal degrees or basic DMS, entirely offline.
 * Returns `null` when the text is not coordinate-like (so it can be geocoded instead).
 */
export function parseCoordinates(input: string): ParsedCoordinates | null {
  const text = input.trim();

  const decimal = DECIMAL.exec(text);
  if (decimal) {
    const [, latText, ns, lonText, ew] = decimal;
    const lat = Number(latText);
    const lon = Number(lonText);
    // A minus sign together with a hemisphere letter is ambiguous.
    if ((ns && lat < 0) || (ew && lon < 0)) return { ok: false, reason: 'range' };
    return validate(lat * sign(ns), lon * sign(ew));
  }

  const dms = DMS.exec(text);
  if (dms) {
    const [, d1, m1, s1, ns, d2, m2, s2, ew] = dms;
    const parts = [m1, s1, m2, s2].map((v) => Number(v ?? 0));
    if (parts.some((v) => v >= 60)) return { ok: false, reason: 'range' };
    const [min1 = 0, sec1 = 0, min2 = 0, sec2 = 0] = parts;
    return validate(
      (Number(d1) + min1 / 60 + sec1 / 3600) * sign(ns),
      (Number(d2) + min2 / 60 + sec2 / 3600) * sign(ew),
    );
  }

  return null;
}
