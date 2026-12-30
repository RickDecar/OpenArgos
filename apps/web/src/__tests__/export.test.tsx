import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { GeoEntityFeature, LayerDescriptor } from '@openargos/shared';
import { LazyErrorBoundary } from '../app/LazyErrorBoundary';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useChronoStore } from '../features/chronolocation/useChronoStore';
import { useMeasureStore } from '../features/measure/useMeasureStore';
import { useWaybackStore } from '../features/wayback/useWaybackStore';
import { useTimelineStore } from '../features/timeline/useTimelineStore';
import { buildExportGeoJson } from '../features/export/exportGeoJson';
import { captureViewportSnapshot } from '../features/export/exportSnapshot';

function makeLayer(
  id: string,
  name: string,
  attrName: string,
  status: LayerDescriptor['health']['status'] = 'demo',
): LayerDescriptor {
  return {
    id,
    name,
    description: `${name} feed`,
    category: 'hazards',
    transport: 'poll',
    pollIntervalMs: 60_000,
    attribution: {
      name: attrName,
      url: 'https://example.org/open-data',
      license: 'Public Domain',
    },
    capabilities: {
      supportsBbox: true,
      supportsTrails: false,
      supportsDetailFetch: true,
      supportsDemoMode: true,
    },
    filters: [
      {
        id: 'minMagnitude',
        label: 'Min Magnitude',
        type: 'range',
        field: 'metadata.magnitude',
        operator: 'gte',
      },
    ],
    styleHint: { color: '#f43f5e', icon: 'hazard' },
    health: { status, lastUpdated: '2026-12-29T12:00:00.000Z', entityCount: 2 },
  };
}

const SAMPLE_LAYER = makeLayer(
  'usgs-earthquakes',
  'USGS Earthquakes (24h)',
  'USGS Earthquake Hazards Program',
  'demo',
);

const FEATURES: GeoEntityFeature[] = [
  {
    type: 'Feature',
    id: 'eq-strong',
    geometry: { type: 'Point', coordinates: [-3.58, 37.18] },
    properties: {
      id: 'eq-strong',
      providerId: 'usgs-earthquakes',
      category: 'hazards',
      label: '[DEMO] M5.8 Granada (Simulated)',
      timestamp: '2026-12-29T11:30:00.000Z',
      sourceAttribution: 'OpenArgos Simulated Seismic Fixture (DEMO_MODE)',
      metadata: { magnitude: 5.8, simulated: true },
    },
  },
  {
    type: 'Feature',
    id: 'eq-weak',
    geometry: { type: 'Point', coordinates: [14.99, 37.75] },
    properties: {
      id: 'eq-weak',
      providerId: 'usgs-earthquakes',
      category: 'hazards',
      label: '[DEMO] M2.1 Catania (Simulated)',
      timestamp: '2026-12-29T11:45:00.000Z',
      sourceAttribution: 'OpenArgos Simulated Seismic Fixture (DEMO_MODE)',
      metadata: { magnitude: 2.1, simulated: true },
    },
  },
];

describe('GeoJSON and PNG snapshot exports', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    useWorkbenchStore.setState({
      activeMode: 'globe',
      demoMode: true,
      layers: [],
      enabledLayers: {},
      layerFilters: {},
      layerData: {},
    });
    useMeasureStore.setState({ active: false, points: [] });
    useWaybackStore.getState().reset();
    useTimelineStore.getState().reset();
  });

  it('exports valid GeoJSON with [lon, lat], UTC timestamps, filters, attribution, and honest DEMO markings (B1)', async () => {
    useWorkbenchStore.setState({
      activeMode: 'globe',
      layers: [SAMPLE_LAYER],
      enabledLayers: { 'usgs-earthquakes': true },
      layerFilters: { 'usgs-earthquakes': { minMagnitude: 4 } },
      layerData: {
        'usgs-earthquakes': { type: 'FeatureCollection', features: FEATURES },
      },
    });

    const exported = await buildExportGeoJson(new Date('2026-12-29T12:00:00.000Z'));
    expect(exported.type).toBe('FeatureCollection');
    expect(exported.metadata.generator).toContain('OpenArgos');
    expect(exported.metadata.exportedAt).toBe('2026-12-29T12:00:00.000Z');
    expect(exported.metadata.demoMode).toBe(true);
    expect(exported.metadata.dataMode).toBe('demo');
    expect(exported.metadata.sources).toHaveLength(1);
    expect(exported.metadata.sources[0]?.simulated).toBe(true);
    expect(exported.metadata.sources[0]?.attribution.name).toContain('SIMULATED DEMO');

    // Only the >= M4.0 event passes the active layer filter
    expect(exported.features).toHaveLength(1);
    const feat = exported.features[0]!;
    expect(feat.geometry.type).toBe('Point');
    if (feat.geometry.type === 'Point') {
      expect(feat.geometry.coordinates).toEqual([-3.58, 37.18]);
    }
    expect(feat.properties?.timestamp).toBe('2026-12-29T11:30:00.000Z');
    expect(feat.properties?.simulated).toBe(true);
    expect(feat.properties?.sourceAttribution).toMatch(/DEMO|Simulated/i);
  });

  it('includes Sun & Shadow overlay geometry with UTC timestamp when exporting in chronolocation mode', async () => {
    useWorkbenchStore.setState({
      activeMode: 'chronolocation',
      demoMode: false,
      layers: [],
      enabledLayers: {},
      layerData: {},
    });
    useChronoStore.setState({
      target: { lon: -3.7038, lat: 40.4169 },
      timeMs: Date.parse('2026-06-21T10:00:00.000Z'),
      objectHeightMeters: 30,
    });

    const exported = await buildExportGeoJson(new Date('2026-12-29T12:00:00.000Z'));
    expect(exported.features.length).toBeGreaterThanOrEqual(4);
    expect(exported.metadata.demoMode).toBe(false);
    expect(
      exported.features.every(
        (f) => f.properties?.timestamp === '2026-06-21T10:00:00.000Z',
      ),
    ).toBe(true);
    expect(
      exported.metadata.sources.some((s) => s.id === 'sun-shadow-chronolocation'),
    ).toBe(true);
  });

  it('includes active geodesic ruler LineString in GeoJSON while keeping DEMO dataMode honest', async () => {
    useWorkbenchStore.setState({
      activeMode: 'globe',
      demoMode: true,
      layers: [SAMPLE_LAYER],
      enabledLayers: { 'usgs-earthquakes': true },
      layerFilters: {},
      layerData: {
        'usgs-earthquakes': { type: 'FeatureCollection', features: FEATURES },
      },
    });
    useMeasureStore.setState({
      active: true,
      points: [
        { lon: -0.1276, lat: 51.5072 },
        { lon: 2.3522, lat: 48.8566 },
      ],
    });

    const exported = await buildExportGeoJson(new Date('2026-12-30T10:00:00.000Z'));
    // Analytical ruler overlay must NOT disguise DEMO telemetry as "mixed"
    expect(exported.metadata.demoMode).toBe(true);
    expect(exported.metadata.dataMode).toBe('demo');
    expect(exported.metadata.sources.some((s) => s.id === 'geodesic-measure')).toBe(true);

    const rulerFeature = exported.features.find((f) => f.id === 'geodesic-measurement');
    expect(rulerFeature).toBeDefined();
    expect(rulerFeature?.geometry.type).toBe('LineString');
    if (rulerFeature?.geometry.type === 'LineString') {
      // Great-circle arc is densified (> 2 vertices) from London to Paris
      expect(rulerFeature.geometry.coordinates.length).toBeGreaterThan(20);
      expect(rulerFeature.geometry.coordinates[0]?.[0]).toBeCloseTo(-0.1276, 4);
      expect(rulerFeature.geometry.coordinates[0]?.[1]).toBeCloseTo(51.5072, 4);
      expect(rulerFeature.geometry.coordinates.at(-1)?.[0]).toBeCloseTo(2.3522, 4);
      expect(rulerFeature.geometry.coordinates.at(-1)?.[1]).toBeCloseTo(48.8566, 4);
    }
    expect(rulerFeature?.properties?.totalDistanceKm).toBeGreaterThan(330);
    expect(rulerFeature?.properties?.totalDistanceKm).toBeLessThan(360);
    expect(rulerFeature?.properties?.segments).toHaveLength(1);
    expect(rulerFeature?.properties?.timestamp).toBe('2026-12-30T10:00:00.000Z');

    // Antimeridian crossing (Tokyo -> San Francisco) exports RFC 7946 MultiLineString split at ±180°
    useMeasureStore.setState({
      active: true,
      points: [
        { lon: 139.69, lat: 35.68 },
        { lon: -122.42, lat: 37.77 },
      ],
    });
    const transPacific = await buildExportGeoJson(new Date('2026-12-30T10:00:00.000Z'));
    const pacificRuler = transPacific.features.find(
      (f) => f.id === 'geodesic-measurement',
    );
    expect(pacificRuler?.geometry.type).toBe('MultiLineString');
    if (pacificRuler?.geometry.type === 'MultiLineString') {
      expect(pacificRuler.geometry.coordinates).toHaveLength(2);
      for (const line of pacificRuler.geometry.coordinates) {
        expect(line.length).toBeGreaterThanOrEqual(2);
        for (let i = 0; i < line.length; i += 1) {
          const [lon] = line[i]!;
          expect(lon).toBeGreaterThanOrEqual(-180);
          expect(lon).toBeLessThanOrEqual(180);
          if (i > 0) {
            expect(Math.abs(lon! - line[i - 1]![0]!)).toBeLessThanOrEqual(180);
          }
        }
      }
      expect(pacificRuler.geometry.coordinates[0]?.at(-1)?.[0]).toBe(180);
      expect(pacificRuler.geometry.coordinates[1]?.[0]?.[0]).toBe(-180);
    }
    expect(pacificRuler?.properties?.totalDistanceKm).toBeGreaterThan(8200);
    expect(pacificRuler?.properties?.totalDistanceKm).toBeLessThan(8350);
  });

  it('composites Globe PNG with DEMO DATA stamp and ALL 4 visible layer attributions (B1, I4), plus Wayback PNG', async () => {
    const drawImage = vi.fn();
    const fillText = vi.fn();
    const rect = vi.fn();
    const clip = vi.fn();

    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textBaseline: 'alphabetic',
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      drawImage,
      fillText,
      measureText: (t: string) => ({ width: t.length * 6.5 }),
      getImageData: () => ({ data: new Uint8ClampedArray(40).fill(120) }),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect,
      clip,
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,iVBORw0KGgo=',
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png'], { type: 'image/png' }));
    });

    // 1. Globe snapshot with 4 visible layers (3 live + 1 demo => MIXED DATA + all 4 sources attributed!)
    const globeWrap = document.createElement('div');
    globeWrap.setAttribute('data-testid', 'globe-viewport');
    globeWrap.setAttribute('data-tiles-loaded', 'false');
    const globeCanvas = document.createElement('canvas');
    globeCanvas.width = 800;
    globeCanvas.height = 600;
    globeWrap.appendChild(globeCanvas);
    document.body.appendChild(globeWrap);

    useWorkbenchStore.setState({
      activeMode: 'globe',
      layers: [
        makeLayer('adsb-aviation', 'ADS-B Aviation', 'ADSB.lol / OpenSky', 'ok'),
        makeLayer('ais-maritime', 'AIS Maritime', 'AISStream.io', 'demo'),
        makeLayer('public-cameras', 'Public Cameras', 'Public Webcams', 'ok'),
        makeLayer('usgs-earthquakes', 'USGS Earthquakes (24h)', 'USGS Hazards', 'ok'),
      ],
      enabledLayers: {
        'adsb-aviation': true,
        'ais-maritime': true,
        'public-cameras': true,
        'usgs-earthquakes': true,
      },
    });

    // When tiles have not loaded (e.g. blocked/offline), mapAppearsEmpty must be true (m4)
    const emptyGlobeSnap = await captureViewportSnapshot(
      new Date('2026-12-29T12:00:00.000Z'),
    );
    expect(emptyGlobeSnap.mapAppearsEmpty).toBe(true);

    // Once MapLibre confirms basemap tiles loaded, mapAppearsEmpty becomes false
    globeWrap.setAttribute('data-tiles-loaded', 'true');
    fillText.mockClear();
    drawImage.mockClear();
    const globeSnap = await captureViewportSnapshot(new Date('2026-12-29T12:00:00.000Z'));
    expect(globeSnap.width).toBe(800);
    expect(globeSnap.height).toBe(600);
    expect(globeSnap.mapAppearsEmpty).toBe(false);
    expect(globeSnap.filename).toBe('openargos-snapshot-20261229T120000Z.png');
    expect(drawImage).toHaveBeenCalledWith(globeCanvas, 0, 0, 800, 600);

    const renderedText = fillText.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(renderedText).toContain('OPENARGOS v2.2.0');
    expect(renderedText).toContain('MIXED DATA');
    expect(renderedText).toContain('ADSB.lol / OpenSky');
    expect(renderedText).toContain('AIS Maritime [SIMULATED DEMO]');
    expect(renderedText).toContain('Public Webcams');
    expect(renderedText).toContain('USGS Hazards');
    expect(renderedText).not.toContain('Mapzen Joerd');

    // Enabling 3D terrain adds required AWS Open Data / Mapzen Joerd attribution + URL to PNG footer (m1)
    useWorkbenchStore.setState({ terrain3dEnabled: true });
    fillText.mockClear();
    await captureViewportSnapshot(new Date('2026-12-29T12:00:00.000Z'));
    const terrainText = fillText.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(terrainText).toContain('© Mapzen Joerd');
    expect(terrainText).toContain('ArcticDEM NSF/NGA');
    expect(terrainText).toContain(
      'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    );
    // In a phone-width snapshot no line may overflow, and the URL stays whole.
    globeCanvas.width = 390;
    fillText.mockClear();
    await captureViewportSnapshot(new Date('2026-12-29T12:00:00.000Z'));
    const narrow = fillText.mock.calls
      .filter((c) => c[1] === 12)
      .map((c) => String(c[0]));
    expect(narrow.filter((line) => mockCtx.measureText(line).width > 366)).toEqual([]);
    expect(narrow.join('')).toContain(
      'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    );
    expect(narrow.join(' ')).toContain('2026-12-29T12:00:00Z');
    globeCanvas.width = 800;
    useWorkbenchStore.setState({ terrain3dEnabled: false });

    // 2. Wayback split-screen snapshot
    drawImage.mockClear();
    rect.mockClear();
    clip.mockClear();
    const beforeWrap = document.createElement('div');
    beforeWrap.setAttribute('data-testid', 'wayback-before');
    beforeWrap.setAttribute('data-tiles-loaded', 'true');
    const beforeCanvas = document.createElement('canvas');
    beforeCanvas.width = 1000;
    beforeCanvas.height = 500;
    beforeWrap.appendChild(beforeCanvas);

    const afterWrap = document.createElement('div');
    afterWrap.setAttribute('data-testid', 'wayback-after');
    afterWrap.setAttribute('data-tiles-loaded', 'true');
    const afterCanvas = document.createElement('canvas');
    afterCanvas.width = 1000;
    afterCanvas.height = 500;
    afterWrap.appendChild(afterCanvas);

    document.body.append(beforeWrap, afterWrap);
    useWorkbenchStore.setState({ activeMode: 'wayback' });
    useWaybackStore.setState({
      swipe: 40,
      beforeDate: '2014-02-20',
      afterDate: '2026-12-17',
    });

    const wbSnap = await captureViewportSnapshot(new Date('2026-12-29T12:00:00.000Z'));
    expect(wbSnap.width).toBe(1000);
    expect(wbSnap.mapAppearsEmpty).toBe(false);
    expect(drawImage).toHaveBeenCalledWith(beforeCanvas, 0, 0, 1000, 500);
    expect(drawImage).toHaveBeenCalledWith(afterCanvas, 0, 0, 1000, 500);
    expect(rect).toHaveBeenCalledWith(400, 0, 600, 500);
    expect(clip).toHaveBeenCalledTimes(1);
  });

  it('catches lazy module load errors and triggers Reload instead of stuck React.lazy retry (m3)', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReload = vi.fn();
    function BrokenLazy(): never {
      throw new Error('ChunkLoadError');
    }

    render(
      <LazyErrorBoundary label="Sun & Shadow panel" onReload={onReload}>
        <BrokenLazy />
      </LazyErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not load Sun & Shadow panel.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    consoleSpy.mockRestore();
  });
});
