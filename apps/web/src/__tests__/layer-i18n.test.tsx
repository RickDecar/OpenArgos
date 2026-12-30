import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  parseGeoJsonImport,
  type GeoEntityFeature,
  type LayerDescriptor,
} from '@openargos/shared';
import {
  localizeCategory,
  localizeFilterLabel,
  localizeFilterOption,
  localizeHealthStatus,
  localizeLayerName,
} from '../i18n/layerI18n';
import { useLocaleStore } from '../i18n/useLocaleStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useAnnotationStore } from '../features/annotations/useAnnotationStore';
import { useTimelineStore } from '../features/timeline/useTimelineStore';
import { useWorkspaceStore } from '../features/workspace/useWorkspaceStore';
import { resolveVisibleLayerFeatures } from '../features/timeline/timelineProjector';
import { startGeofenceWatcher } from '../features/annotations/geofenceWatcher';
import { buildExportGeoJson } from '../features/export/exportGeoJson';
import {
  buildInvestigationBundle,
  parseInvestigationBundle,
} from '../features/workspace/exportBundle';
import { captureViewportSnapshot } from '../features/export/exportSnapshot';
import { LayerPanel } from '../features/layers/LayerPanel';
import { EntityInspector } from '../features/inspector/EntityInspector';

const ODBL_CREDIT = '© OpenStreetMap contributors, ODbL';

const CABLE_LAYER: LayerDescriptor = {
  id: 'osm-submarine-cables',
  name: 'Submarine Cables (OSM)',
  description: 'Open-data telecom submarine cables',
  category: 'infrastructure',
  transport: 'poll',
  pollIntervalMs: 21_600_000,
  attribution: {
    name: ODBL_CREDIT,
    url: 'https://www.openstreetmap.org/copyright',
    license: 'ODbL 1.0',
  },
  capabilities: {
    supportsBbox: true,
    supportsTrails: false,
    supportsDetailFetch: true,
    supportsDemoMode: true,
  },
  filters: [
    { id: 'search', label: 'Cable / Operator', type: 'search' },
    {
      id: 'region',
      label: 'Region',
      type: 'select',
      field: 'metadata.region',
      options: [
        { value: 'all', label: 'All Regions' },
        { value: 'mediterranean', label: 'Mediterranean' },
        { value: 'indo_pacific', label: 'Indo-Pacific' },
      ],
    },
  ],
  styleHint: { color: '#14b8a6', icon: 'cable' },
  health: { status: 'demo', lastUpdated: '2026-12-30T12:00:00.000Z', entityCount: 2 },
};

const CABLE_LINE_FEATURE: GeoEntityFeature = {
  type: 'Feature',
  id: 'osm-cable-1',
  geometry: {
    type: 'LineString',
    coordinates: [
      [-5.35, 36.14],
      [5.36, 43.29],
      [15.2, 36.4],
    ],
  },
  properties: {
    id: 'osm-cable-1',
    providerId: 'osm-submarine-cables',
    category: 'infrastructure',
    label: '[DEMO] SIM-CABLE-MED-01',
    timestamp: '2026-12-30T12:00:00.000Z',
    status: 'active',
    sourceAttribution: `OpenArgos Simulated Submarine Cable Fixture (DEMO_MODE · live: ${ODBL_CREDIT})`,
    metadata: { region: 'mediterranean', lengthKm: 2450, simulated: true },
  },
};

const CABLE_ANTIMERIDIAN_FEATURE: GeoEntityFeature = {
  type: 'Feature',
  id: 'osm-cable-2',
  geometry: {
    type: 'MultiLineString',
    coordinates: [
      [
        [140.42, 35.62],
        [180, 41.7],
      ],
      [
        [-180, 41.7],
        [-123.95, 45.5],
      ],
    ],
  },
  properties: {
    id: 'osm-cable-2',
    providerId: 'osm-submarine-cables',
    category: 'infrastructure',
    label: '[DEMO] SIM-CABLE-PAC-01',
    timestamp: '2026-12-30T12:00:00.000Z',
    status: 'active',
    sourceAttribution: `OpenArgos Simulated Submarine Cable Fixture (DEMO_MODE · live: ${ODBL_CREDIT})`,
    metadata: { region: 'indo_pacific', lengthKm: 8200, simulated: true },
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  useLocaleStore.getState().setLocale('en');
  useAnnotationStore.setState({ annotations: [], alerts: [], unread: 0 });
  useTimelineStore.getState().reset();
  useWorkspaceStore.setState({ importedLayers: [], selectedImportedRef: null });
  useWorkbenchStore.setState({
    activeMode: 'globe',
    demoMode: true,
    layers: [],
    enabledLayers: {},
    layerFilters: {},
    layerData: {},
    selectedRef: null,
  });
});

describe('Full layer & filter localization (ES/EN) + LineString/MultiLineString subsystem coherence (D4, D5)', () => {
  it('localizes built-in layer names, filters, options, categories, and health statuses with fallback for unknown plugins', () => {
    expect(localizeLayerName(CABLE_LAYER, 'en')).toBe('Submarine Cables (OSM)');
    expect(localizeLayerName(CABLE_LAYER, 'es')).toBe('Cables Submarinos (OSM)');
    expect(
      localizeFilterLabel('osm-submarine-cables', CABLE_LAYER.filters[0]!, 'es'),
    ).toBe('Cable / operador');
    expect(
      localizeFilterOption(
        'osm-submarine-cables',
        'region',
        { value: 'mediterranean', label: 'Mediterranean' },
        'es',
      ),
    ).toBe('Mediterráneo');
    expect(localizeCategory('infrastructure', 'es')).toBe('infraestructura');
    expect(localizeHealthStatus('demo', 'es')).toBe('demo');
    expect(localizeHealthStatus('ok', 'es')).toBe('activo');

    const customLayer: LayerDescriptor = {
      ...CABLE_LAYER,
      id: 'community-weather-buoys',
      name: 'NOAA Weather Buoys',
    };
    expect(localizeLayerName(customLayer, 'es')).toBe('NOAA Weather Buoys');
    expect(
      localizeFilterLabel(
        'community-weather-buoys',
        { id: 'waveHeight', label: 'Min Wave Height', type: 'range' },
        'es',
      ),
    ).toBe('Min Wave Height');
  });

  it('shows ODbL credit in LayerPanel, localizes controls in Spanish, and displays LineString/MultiLineString midpoint in EntityInspector', () => {
    useLocaleStore.getState().setLocale('es');
    useWorkbenchStore.setState({
      layers: [CABLE_LAYER],
      enabledLayers: { 'osm-submarine-cables': true },
      layerData: {
        'osm-submarine-cables': {
          type: 'FeatureCollection',
          features: [CABLE_LINE_FEATURE, CABLE_ANTIMERIDIAN_FEATURE],
        },
      },
      selectedRef: { layerId: 'osm-submarine-cables', entityId: 'osm-cable-1' },
    });

    const { rerender } = render(
      <>
        <LayerPanel />
        <EntityInspector />
      </>,
    );

    expect(screen.getByText('Cables Submarinos (OSM)')).toBeInTheDocument();
    expect(screen.getByText(ODBL_CREDIT)).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText('Filtrar Cable / operador...'),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Mediterráneo' })).toBeInTheDocument();
    expect(screen.getByText(/infraestructura \/\/ osm-cable-1/i)).toBeInTheDocument();
    expect(screen.getByText(/43\.2900° N, 5\.3600° E/)).toBeInTheDocument();

    // Selecting MultiLineString antimeridian cable renders cleanly without [0, 0]
    useWorkbenchStore.setState({
      selectedRef: { layerId: 'osm-submarine-cables', entityId: 'osm-cable-2' },
    });
    rerender(
      <>
        <LayerPanel />
        <EntityInspector />
      </>,
    );
    expect(screen.getByText(/41\.7000° N, 180\.0000° E/)).toBeInTheDocument();
  });

  it('keeps LineString/MultiLineString coherent across timeline playback, geofence, GeoJSON, Bundle, local re-import, and PNG (D4, D5)', async () => {
    const features = [CABLE_LINE_FEATURE, CABLE_ANTIMERIDIAN_FEATURE];

    // 1. Timeline playback & windowed LIVE keep static infrastructure visible
    const inPlayback = resolveVisibleLayerFeatures(CABLE_LAYER, features, undefined, {
      open: true,
      mode: 'playback',
      window: '1h',
      cursorMs: Date.parse('2026-12-30T11:30:00.000Z'),
    });
    expect(inPlayback).toHaveLength(2);

    // 2. Geofence watcher ignores LineString/MultiLineString cleanly (no crash, 0 alerts)
    useAnnotationStore.setState({
      annotations: [
        {
          id: 'aoi-med',
          kind: 'area',
          name: 'Med Box',
          createdAt: '2026-12-30T10:00:00.000Z',
          ring: [
            { lon: 0, lat: 30 },
            { lon: 20, lat: 30 },
            { lon: 20, lat: 46 },
            { lon: 0, lat: 46 },
          ],
        },
      ],
    });
    useWorkbenchStore.setState({
      layers: [CABLE_LAYER],
      enabledLayers: { 'osm-submarine-cables': true },
      layerData: {
        'osm-submarine-cables': { type: 'FeatureCollection', features },
      },
    });
    const stopGeofence = startGeofenceWatcher();
    expect(useAnnotationStore.getState().alerts).toHaveLength(0);
    stopGeofence();

    // 3. GeoJSON export preserves MultiLineString + ODbL credit + DEMO provenance, and re-imports locally cleanly
    const geo = await buildExportGeoJson(new Date('2026-12-30T12:00:00.000Z'));
    expect(geo.metadata.demoMode).toBe(true);
    expect(geo.metadata.sources[0]?.attribution.name).toContain(ODBL_CREDIT);
    expect(geo.features.some((f) => f.geometry.type === 'MultiLineString')).toBe(true);

    const reimported = parseGeoJsonImport(JSON.stringify(geo), 'cables-export.geojson');
    expect(reimported.ok).toBe(true);
    if (reimported.ok) {
      expect(reimported.layer.containsDemoData).toBe(true);
      // 2 submarine cables + 1 AOI polygon from the geofence step above
      expect(reimported.layer.featureCount).toBe(3);
    }

    // 4. Investigation bundle carries ODbL source & validates cleanly
    const bundle = await buildInvestigationBundle('Cable Audit');
    expect(bundle.telemetrySummary?.sources[0]?.id).toBe('osm-submarine-cables');
    expect(bundle.telemetrySummary?.sources[0]?.attribution).toContain(ODBL_CREDIT);
    expect(parseInvestigationBundle(JSON.stringify(bundle)).ok).toBe(true);

    // 5. PNG snapshot footer credits live ODbL layer cleanly
    const liveCableLayer: LayerDescriptor = {
      ...CABLE_LAYER,
      health: { ...CABLE_LAYER.health, status: 'ok' },
    };
    useWorkbenchStore.setState({
      demoMode: false,
      layers: [liveCableLayer],
      enabledLayers: { 'osm-submarine-cables': true },
    });
    const fillText = vi.fn();
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textBaseline: 'alphabetic',
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      drawImage: vi.fn(),
      fillText,
      measureText: (t: string) => ({ width: t.length * 6 }),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) =>
      cb(new Blob(['png'], { type: 'image/png' })),
    );
    const wrap = document.createElement('div');
    wrap.setAttribute('data-testid', 'globe-viewport');
    wrap.setAttribute('data-tiles-loaded', 'true');
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    wrap.appendChild(canvas);
    document.body.appendChild(wrap);

    await captureViewportSnapshot(new Date('2026-12-30T12:00:00.000Z'));
    const rendered = fillText.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(rendered).toContain(ODBL_CREDIT);
  });
});
