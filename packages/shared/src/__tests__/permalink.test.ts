import { describe, expect, it } from 'vitest';
import {
  parsePermalink,
  serializePermalink,
  type PermalinkState,
} from '../schemas/permalink.js';

describe('URL permalink schema, serialization, and defensive parsing', () => {
  it('round-trips globe, chronolocation, and wayback states cleanly', () => {
    const chronoState: PermalinkState = {
      mode: 'chronolocation',
      lon: -3.7038,
      lat: 40.4169,
      zoom: 15.6,
      pitch: 45,
      bearing: -20,
      projection: 'mercator',
      buildings: false,
      terrain: true,
      disabledLayers: ['ais-maritime', 'public-cameras'],
      chronoTarget: { lon: -3.7038, lat: 40.4169 },
      chronoTimeIso: '2026-06-21T10:00:00.000Z',
      chronoHeightMeters: 50,
    };

    const query = serializePermalink(chronoState);
    const parsed = parsePermalink(query);
    expect(parsed.mode).toBe('chronolocation');
    expect(parsed.lon).toBeCloseTo(-3.7038, 4);
    expect(parsed.lat).toBeCloseTo(40.4169, 4);
    expect(parsed.zoom).toBeCloseTo(15.6, 2);
    expect(parsed.pitch).toBe(45);
    expect(parsed.bearing).toBe(-20);
    expect(parsed.projection).toBe('mercator');
    expect(parsed.buildings).toBe(false);
    expect(parsed.terrain).toBe(true);
    expect(parsed.disabledLayers).toEqual(['ais-maritime', 'public-cameras']);
    expect(parsed.chronoTarget).toEqual({ lon: -3.7038, lat: 40.4169 });
    expect(parsed.chronoTimeIso).toBe('2026-06-21T10:00:00.000Z');
    expect(parsed.chronoHeightMeters).toBe(50);

    const waybackState: PermalinkState = {
      mode: 'wayback',
      lon: 2.5,
      lat: 43.2,
      zoom: 14,
      pitch: 0,
      bearing: 0,
      projection: 'globe',
      buildings: true,
      disabledLayers: [],
      waybackBefore: 10,
      waybackAfter: 12718,
      waybackSwipe: 35,
    };

    const wbParsed = parsePermalink(serializePermalink(waybackState));
    expect(wbParsed.mode).toBe('wayback');
    expect(wbParsed.waybackBefore).toBe(10);
    expect(wbParsed.waybackAfter).toBe(12718);
    expect(wbParsed.waybackSwipe).toBe(35);
  });

  it('ignores corrupted, out-of-range, and malicious params without crashing or losing valid fields', () => {
    const hostile =
      '?mode=hacked&lat=999&lon=NaN&z=-5&p=120&b=999&proj=invalid&bld=maybe&ter=nope' +
      '&off=../../etc/passwd,ais-maritime,BAD_ID&clon=10&clat=200&ctime=not-a-date&ch=99999' +
      '&wb=-1&wa=abc&ws=150';

    const parsed = parsePermalink(hostile);
    expect(parsed.mode).toBeUndefined();
    expect(parsed.lat).toBeUndefined();
    expect(parsed.lon).toBeUndefined();
    expect(parsed.zoom).toBeUndefined();
    expect(parsed.pitch).toBeUndefined();
    expect(parsed.bearing).toBeUndefined();
    expect(parsed.projection).toBeUndefined();
    expect(parsed.buildings).toBeUndefined();
    expect(parsed.terrain).toBeUndefined();
    // Only the valid kebab-case layer id survives
    expect(parsed.disabledLayers).toEqual(['ais-maritime']);
    expect(parsed.chronoTarget).toBeUndefined();
    expect(parsed.chronoTimeIso).toBeUndefined();
    expect(parsed.chronoHeightMeters).toBeUndefined();
    expect(parsed.waybackBefore).toBeUndefined();
    expect(parsed.waybackAfter).toBeUndefined();
    expect(parsed.waybackSwipe).toBeUndefined();
  });

  it('preserves valid parameters alongside corrupt ones', () => {
    const mixed = '?mode=wayback&lat=40.4&lon=-3.7&z=bad&ws=70&wb=invalid&wa=48925';
    const parsed = parsePermalink(mixed);
    expect(parsed).toEqual({
      mode: 'wayback',
      lat: 40.4,
      lon: -3.7,
      waybackSwipe: 70,
      waybackAfter: 48925,
    });
  });

  it('round-trips geodesic measure points, ignores malformed points, and caps serialization safely', () => {
    const points = [
      { lon: -0.1276, lat: 51.5072 },
      { lon: 2.3522, lat: 48.8566 },
    ];
    const query = serializePermalink({
      mode: 'globe',
      lon: 1,
      lat: 50,
      zoom: 6,
      pitch: 0,
      bearing: 0,
      projection: 'globe',
      buildings: true,
      disabledLayers: [],
      measurePoints: points,
    });
    expect(query).toContain('m=51.5072%2C-0.1276%3B48.8566%2C2.3522');
    expect(parsePermalink(query).measurePoints).toEqual(points);

    // Malformed & out-of-range pairs are skipped without losing valid sibling points
    const mixed = parsePermalink(
      '?lat=40&m=999,10;40.4168,-3.7038;bad;NaN,0;48.8566,2.3522',
    );
    expect(mixed.lat).toBe(40);
    expect(mixed.measurePoints).toEqual([
      { lat: 40.4168, lon: -3.7038 },
      { lat: 48.8566, lon: 2.3522 },
    ]);

    // >24 points or non-finite values never throw on serializePermalink
    const overflow = Array.from({ length: 40 }, (_, i) => ({
      lat: i % 80,
      lon: i % 160,
    }));
    const capped = parsePermalink(
      serializePermalink({
        mode: 'globe',
        lon: 0,
        lat: 0,
        zoom: 4,
        pitch: 0,
        bearing: 0,
        projection: 'globe',
        buildings: true,
        disabledLayers: [],
        measurePoints: [{ lat: Number.NaN, lon: 0 }, ...overflow],
      }),
    );
    expect(capped.measurePoints).toHaveLength(24);
  });

  it('round-trips timeline window (tw) and playback timestamp (tp) while keeping old links valid', () => {
    const query = serializePermalink({
      mode: 'globe',
      lon: 2.5,
      lat: 43.2,
      zoom: 5,
      pitch: 24,
      bearing: 0,
      projection: 'globe',
      buildings: true,
      disabledLayers: [],
      timelineWindow: '6h',
      timelineAtIso: '2026-12-30T14:20:00.000Z',
    });
    expect(query).toContain('tw=6h');
    expect(query).toContain('tp=2026-12-30T14%3A20%3A00.000Z');
    const parsed = parsePermalink(query);
    expect(parsed.timelineWindow).toBe('6h');
    expect(parsed.timelineAtIso).toBe('2026-12-30T14:20:00.000Z');

    // Invalid timeline params are safely ignored without breaking valid params
    const corrupt = parsePermalink('?mode=globe&lat=40&tw=99h&tp=not-a-date');
    expect(corrupt.lat).toBe(40);
    expect(corrupt.timelineWindow).toBeUndefined();
    expect(corrupt.timelineAtIso).toBeUndefined();

    // Legacy URLs without tw/tp parse identically
    const legacy = parsePermalink('?mode=globe&lat=40.4&lon=-3.7&z=6');
    expect(legacy.timelineWindow).toBeUndefined();
    expect(legacy.timelineAtIso).toBeUndefined();
  });
});
