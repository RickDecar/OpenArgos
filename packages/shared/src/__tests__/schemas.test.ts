import { describe, expect, it } from 'vitest';
import {
  applyLayerFilters,
  boundingBoxSchema,
  clientWsMessageSchema,
  isPointInBbox,
  layerDescriptorSchema,
  MAX_WS_LAYER_IDS,
  serverWsMessageSchema,
  toLayerDescriptor,
  type DataLayerProvider,
  type GeoEntityFeature,
  type LayerFilterDefinition,
} from '../index.js';

describe('@openargos/shared schemas, filters & protocol', () => {
  it('validates normal and antimeridian WGS84 bounding boxes and rejects invalid ones', () => {
    expect(boundingBoxSchema.safeParse([-10, 35, 20, 55]).success).toBe(true);
    // Antimeridian wrap (west > east)
    expect(boundingBoxSchema.safeParse([170, -10, -170, 10]).success).toBe(true);
    // South > north is always invalid
    expect(boundingBoxSchema.safeParse([-10, 55, 20, 35]).success).toBe(false);
    // Zero-width west === east is invalid
    expect(boundingBoxSchema.safeParse([0, 0, 0, 10]).success).toBe(false);
    // Out-of-range coordinates
    expect(boundingBoxSchema.safeParse([-200, 0, 10, 10]).success).toBe(false);
  });

  it('checks antimeridian-crossing bounding boxes accurately', () => {
    const pacificBox = [170, -10, -170, 10] as const;
    expect(isPointInBbox(175, 0, pacificBox)).toBe(true);
    expect(isPointInBbox(-175, 5, pacificBox)).toBe(true);
    expect(isPointInBbox(0, 0, pacificBox)).toBe(false);
    expect(isPointInBbox(175, 25, pacificBox)).toBe(false);
  });

  it('enforces client WebSocket schema and layerIds cap', () => {
    expect(
      clientWsMessageSchema.safeParse({
        type: 'subscribe',
        layerIds: ['adsb-aviation', 'ais-maritime'],
        bbox: [-15, 30, 30, 60],
        filters: { 'adsb-aviation': { minAltitude: 8000 } },
      }).success,
    ).toBe(true);

    const tooManyLayers = Array.from(
      { length: MAX_WS_LAYER_IDS + 1 },
      (_, i) => `l-${i}`,
    );
    expect(
      clientWsMessageSchema.safeParse({
        type: 'subscribe',
        layerIds: tooManyLayers,
      }).success,
    ).toBe(false);
  });

  it('validates server WebSocket messages and rejects malformed frames', () => {
    const validPong = serverWsMessageSchema.safeParse({ type: 'pong', timestamp: 12345 });
    expect(validPong.success).toBe(true);

    const badSnapshot = serverWsMessageSchema.safeParse({
      type: 'layer:snapshot',
      layerId: 'adsb-aviation',
      data: { type: 'NotGeoJson', features: [] },
      timestamp: 'not-a-date',
    });
    expect(badSnapshot.success).toBe(false);
  });

  it('evaluates declarative search, select, range, and boolean filters uniformly', () => {
    const defs: LayerFilterDefinition[] = [
      { id: 'query', label: 'Search', type: 'search', searchFields: ['label', 'id'] },
      { id: 'vesselType', label: 'Class', type: 'select', field: 'metadata.vesselType' },
      {
        id: 'minSpeed',
        label: 'Min Speed',
        type: 'range',
        field: 'speedKnots',
        operator: 'gte',
      },
      {
        id: 'onlySimulated',
        label: 'Simulated',
        type: 'boolean',
        field: 'metadata.simulated',
      },
    ];

    const features: GeoEntityFeature[] = [
      {
        type: 'Feature',
        id: 'v1',
        geometry: { type: 'Point', coordinates: [-5.5, 36.0] },
        properties: {
          id: 'v1',
          providerId: 'ais-maritime',
          category: 'maritime',
          label: 'SIM-CARGO-01',
          timestamp: new Date().toISOString(),
          speedKnots: 18,
          sourceAttribution: 'demo',
          metadata: { vesselType: 'cargo', simulated: true },
        },
      },
      {
        type: 'Feature',
        id: 'v2',
        geometry: { type: 'Point', coordinates: [175.0, 2.0] },
        properties: {
          id: 'v2',
          providerId: 'ais-maritime',
          category: 'maritime',
          label: 'SIM-PATROL-02',
          timestamp: new Date().toISOString(),
          speedKnots: 24,
          sourceAttribution: 'demo',
          metadata: { vesselType: 'patrol', simulated: false },
        },
      },
    ];

    expect(applyLayerFilters(features, defs, { vesselType: 'patrol' })).toHaveLength(1);
    expect(applyLayerFilters(features, defs, { minSpeed: 20 })).toHaveLength(1);
    expect(applyLayerFilters(features, defs, { query: 'cargo' })).toHaveLength(1);
    expect(applyLayerFilters(features, defs, { onlySimulated: true })).toHaveLength(1);
    expect(applyLayerFilters(features, defs, {}, [170, -10, -170, 10])).toHaveLength(1);
  });

  it('converts a DataLayerProvider into a valid LayerDescriptor', () => {
    const mockProvider: DataLayerProvider = {
      id: 'test-layer',
      name: 'Test Layer',
      description: 'Unit test OSINT layer',
      category: 'aviation',
      transport: 'poll',
      pollIntervalMs: 5000,
      attribution: {
        name: 'Open Data',
        url: 'https://example.org',
        license: 'MIT',
      },
      capabilities: {
        supportsBbox: true,
        supportsTrails: true,
        supportsDetailFetch: false,
        supportsDemoMode: true,
      },
      filters: [
        {
          id: 'minAltitude',
          label: 'Min Altitude',
          type: 'range',
          field: 'altitudeMeters',
          operator: 'gte',
          min: 0,
          max: 15000,
          step: 500,
          unit: 'm',
        },
      ],
      styleHint: {
        color: '#38bdf8',
        icon: 'plane',
        rotateByHeading: true,
        showTrailOnSelect: true,
      },
      fetchSnapshot: async () => ({ type: 'FeatureCollection', features: [] }),
      healthCheck: async () => ({
        status: 'demo',
        lastUpdated: new Date().toISOString(),
        entityCount: 0,
      }),
    };

    const descriptor = toLayerDescriptor(mockProvider, {
      status: 'demo',
      lastUpdated: new Date().toISOString(),
      entityCount: 12,
    });

    expect(layerDescriptorSchema.safeParse(descriptor).success).toBe(true);
  });
});
