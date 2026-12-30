import { describe, expect, it } from 'vitest';
import {
  MAX_IMPORT_FEATURES_PER_LAYER,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_VERTICES_PER_LAYER,
  investigationBundleSchema,
  parseGeoJsonImport,
  safeJsonParse,
  sanitizePlainText,
} from '../index.js';

describe('workspace local GeoJSON parser & security caps', () => {
  it('parses GeoJSON FeatureCollection, drops invalid coordinates, and computes bounds', () => {
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-3.7038, 40.4168] },
          properties: {
            name: '<b>Madrid Target</b><script>alert(1)</script>',
            description: '<img src=x onerror=alert(1)>Observed site',
          },
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [999, 40] },
          properties: { name: 'Out of bounds' },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-3.8, 40.3],
                [-3.6, 40.3],
                [-3.6, 40.5],
                [-3.8, 40.5],
                [-3.8, 40.3],
              ],
            ],
          },
          properties: { title: 'AOI Alpha' },
        },
      ],
    });

    const result = parseGeoJsonImport(
      geojson,
      'madrid-intel.geojson',
      '2026-12-30T12:00:00.000Z',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.layer.name).toBe('madrid-intel');
    expect(result.layer.format).toBe('geojson');
    expect(result.layer.featureCount).toBe(2);
    expect(result.layer.vertexCount).toBe(6);
    expect(result.layer.droppedCount).toBe(1);
    expect(result.layer.truncated).toBe(false);
    expect(result.layer.bounds).toEqual([-3.8, 40.3, -3.6, 40.5]);
    expect(result.layer.features[0]?.properties.name).toBe('Madrid Target');
    expect(result.layer.features[0]?.properties.description).toBe('Observed site');
  });

  it('preserves DEMO/simulated provenance when re-importing OpenArgos DEMO GeoJSON', () => {
    const demoExport = JSON.stringify({
      type: 'FeatureCollection',
      metadata: {
        generator: 'OpenArgos v2.2.0',
        demoMode: true,
        dataMode: 'demo',
      },
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [2.35, 48.85] },
          properties: { label: 'DEMO-FLT-1', simulated: true },
        },
      ],
    });

    const res = parseGeoJsonImport(demoExport, 'demo-export.geojson');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.layer.containsDemoData).toBe(true);
    expect(res.layer.features[0]?.properties.simulated).toBe(true);
  });

  it('rejects prototype pollution keys (__proto__, constructor) and excessive nesting depth', () => {
    const protoPayload =
      '{"type":"FeatureCollection","__proto__":{"polluted":true},"features":[]}';
    const protoRes = safeJsonParse(protoPayload);
    expect(protoRes.ok).toBe(false);
    if (!protoRes.ok) expect(protoRes.error).toMatch(/__proto__/i);

    const ctorPayload = '{"constructor":{"prototype":{}}}';
    const ctorRes = safeJsonParse(ctorPayload);
    expect(ctorRes.ok).toBe(false);

    let deep = '{"a":1}';
    for (let i = 0; i < 30; i++) deep = `{"n":${deep}}`;
    const deepRes = safeJsonParse(deep);
    expect(deepRes.ok).toBe(false);
    if (!deepRes.ok) expect(deepRes.error).toMatch(/depth/i);
  });

  it('enforces 50k vertex cap even on a single massive polygon', () => {
    const ring: Array<[number, number]> = [];
    for (let i = 0; i < MAX_IMPORT_VERTICES_PER_LAYER + 50; i++) {
      ring.push([(i % 100) * 0.001, Math.floor(i / 100) * 0.0001]);
    }
    ring.push(ring[0]!);
    const hugePoly = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ring] },
          properties: { name: 'Huge Polygon' },
        },
      ],
    });
    const res = parseGeoJsonImport(hugePoly, 'huge.geojson');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/vertex limit/i);
  });

  it('enforces 5 MB file limit and 5 000 feature truncation cap', () => {
    const oversized = ' '.repeat(MAX_IMPORT_FILE_BYTES + 10);
    const tooBig = parseGeoJsonImport(oversized, 'huge.geojson');
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.error).toMatch(/5 MB/i);

    const manyFeatures = Array.from(
      { length: MAX_IMPORT_FEATURES_PER_LAYER + 25 },
      (_, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-3 + (i % 100) * 0.01, 40] },
        properties: { name: `P${i}` },
      }),
    );
    const res = parseGeoJsonImport(
      JSON.stringify({ type: 'FeatureCollection', features: manyFeatures }),
      'many.geojson',
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.layer.featureCount).toBe(MAX_IMPORT_FEATURES_PER_LAYER);
    expect(res.layer.truncated).toBe(true);
  });

  it('validates investigation bundle strictly and rejects unknown keys', () => {
    const valid = investigationBundleSchema.safeParse({
      schemaVersion: 1,
      type: 'openargos-investigation-bundle',
      metadata: {
        generator: 'OpenArgos v2.2.0',
        exportedAt: '2026-12-30T12:00:00.000Z',
        sessionName: 'Harbor Watch',
        demoMode: true,
        dataMode: 'demo',
      },
      workspace: {
        activeMode: 'globe',
        cameraPose: { lon: 2.5, lat: 43.2, zoom: 5, pitch: 20, bearing: 0 },
        projection: 'globe',
        buildings3dEnabled: true,
        terrain3dEnabled: false,
        clusteringEnabled: true,
        enabledLayers: { 'adsb-flights': true },
        layerFilters: {},
        annotations: [],
        measurePoints: [],
        chrono: { target: null, timeMs: 1_700_000_000_000, objectHeightMeters: 20 },
        wayback: {
          beforeReleaseNum: null,
          afterReleaseNum: null,
          swipe: 50,
          mode: 'swipe',
          opacity: 50,
        },
        timeline: { window: '1h', mode: 'live', cursorMs: null },
      },
      importedLayers: [],
    });
    expect(valid.success).toBe(true);

    const withExtraKey = investigationBundleSchema.safeParse({
      ...(valid.success ? valid.data : {}),
      maliciousUrl: 'https://evil.example/track',
    });
    expect(withExtraKey.success).toBe(false);
    expect(sanitizePlainText('<script>x()</script>Hello   <b>world</b>', 40)).toBe(
      'Hello world',
    );
  });

  it('sanitizes 5 MB of unclosed "<" characters in linear time without freezing (B1)', () => {
    const fiveMbLt = '<'.repeat(5 * 1024 * 1024);
    const t0 = performance.now();
    const cleaned = sanitizePlainText(fiveMbLt, 600);
    const elapsedDirect = performance.now() - t0;
    expect(cleaned.length).toBeLessThanOrEqual(600);
    expect(elapsedDirect).toBeLessThan(250);

    // Also verify full parseGeoJsonImport with ~4.8 MB of "<" completes quickly
    const payload = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-3.7, 40.4] },
          properties: {
            name: 'Adversarial',
            description: '<'.repeat(4_800_000),
          },
        },
      ],
    });
    const t1 = performance.now();
    const parsed = parseGeoJsonImport(payload, 'redos.geojson');
    const elapsedParse = performance.now() - t1;
    expect(parsed.ok).toBe(true);
    expect(elapsedParse).toBeLessThan(500);
  });
});
