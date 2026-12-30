import { beforeEach, describe, expect, it, vi } from 'vitest';
import type maplibregl from 'maplibre-gl';
import { render, waitFor } from '@testing-library/react';
import type { LayerDescriptor } from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

type MapHandler = (...args: unknown[]) => void;

const mapState = vi.hoisted(() => ({
  handlers: new Map<string, MapHandler[]>(),
  layerHandlers: new Map<string, MapHandler[]>(),
  sources: new Map<
    string,
    {
      spec: Record<string, unknown>;
      setData: ReturnType<typeof vi.fn>;
      getClusterExpansionZoom: ReturnType<typeof vi.fn>;
    }
  >(),
  layers: new Map<string, { spec: Record<string, unknown>; beforeId?: string }>(),
  addLayerOrder: [] as Array<{ id: string; beforeId?: string }>,
  iconsRegistered: false,
  resolveIcons: null as (() => void) | null,
  setProjection: vi.fn(),
  setLayoutProperty: vi.fn(),
  setTerrain: vi.fn(),
  flyTo: vi.fn(),
  easeTo: vi.fn(),
  jumpTo: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('maplibre-gl', () => {
  class MockMap {
    on(event: string, arg2: unknown, arg3?: unknown) {
      if (typeof arg2 === 'string' && typeof arg3 === 'function') {
        const key = `${event}:${arg2}`;
        const list = mapState.layerHandlers.get(key) ?? [];
        list.push(arg3 as MapHandler);
        mapState.layerHandlers.set(key, list);
        return;
      }
      const handler = arg2 as MapHandler | undefined;
      if (!handler) return;
      const list = mapState.handlers.get(event) ?? [];
      list.push(handler);
      mapState.handlers.set(event, list);
    }
    once(event: string, handler: MapHandler) {
      this.on(event, handler);
    }
    addControl() {}
    off(event: string, arg2?: unknown, arg3?: unknown) {
      if (typeof arg2 === 'string' && typeof arg3 === 'function') {
        const key = `${event}:${arg2}`;
        const list = mapState.layerHandlers.get(key) ?? [];
        mapState.layerHandlers.set(
          key,
          list.filter((fn) => fn !== arg3),
        );
      }
    }
    isStyleLoaded() {
      // Simulate MapLibre returning false while tiles / setData are busy (B8 / m4)
      return false;
    }
    getSource(id: string) {
      return mapState.sources.get(id);
    }
    addSource(id: string, spec: Record<string, unknown> = {}) {
      mapState.sources.set(id, {
        spec,
        setData: vi.fn(),
        getClusterExpansionZoom: vi.fn(() => Promise.resolve(9)),
      });
    }
    removeSource(id: string) {
      mapState.sources.delete(id);
    }
    getLayer(id: string) {
      if (id === 'buildings-3d') return { id: 'buildings-3d' };
      return mapState.layers.get(id);
    }
    addLayer(spec: Record<string, unknown>, beforeId?: string) {
      const id = String(spec.id);
      mapState.layers.set(id, { spec, beforeId });
      mapState.addLayerOrder.push({ id, beforeId });
    }
    removeLayer(id: string) {
      mapState.layers.delete(id);
    }
    setProjection(proj: unknown) {
      mapState.setProjection(proj);
    }
    setLayoutProperty(layerId: string, prop: string, val: unknown) {
      mapState.setLayoutProperty(layerId, prop, val);
    }
    setTerrain(terrain: unknown) {
      mapState.setTerrain(terrain);
    }
    flyTo(opts: unknown) {
      mapState.flyTo(opts);
    }
    easeTo(opts: unknown) {
      mapState.easeTo(opts);
    }
    jumpTo(opts: unknown) {
      mapState.jumpTo(opts);
    }
    getCanvas() {
      return { style: { cursor: '' } };
    }
    getCenter() {
      return { wrap: () => ({ lng: 0, lat: 0 }) };
    }
    getZoom() {
      return 4;
    }
    getPitch() {
      return 0;
    }
    getBearing() {
      return 0;
    }
    remove() {
      mapState.remove();
    }
  }

  class MockNavigationControl {}

  return {
    default: {
      Map: MockMap,
      NavigationControl: MockNavigationControl,
    },
  };
});

vi.mock('../features/globe/mapIcons', () => ({
  registerTacticalIcons: vi.fn(
    () =>
      new Promise<void>((resolve) => {
        mapState.resolveIcons = () => {
          mapState.iconsRegistered = true;
          resolve();
        };
      }),
  ),
}));

import { GlobeViewport } from '../features/globe/GlobeViewport';
import { attachBasemapReadiness } from '../features/globe/tileReadiness';

const ADSB_LAYER: LayerDescriptor = {
  id: 'adsb-aviation',
  name: 'ADS-B Aviation',
  description: 'Simulated aviation',
  category: 'aviation',
  transport: 'stream',
  attribution: { name: 'Demo', url: 'https://example.org', license: 'MIT' },
  capabilities: {
    supportsBbox: true,
    supportsTrails: true,
    supportsDetailFetch: true,
    supportsDemoMode: true,
  },
  filters: [],
  styleHint: { color: '#38bdf8', icon: 'plane', rotateByHeading: true },
  health: { status: 'demo', lastUpdated: new Date().toISOString(), entityCount: 1 },
};

function emitMapEvent(event: string) {
  const list = mapState.handlers.get(event) ?? [];
  for (const fn of list) {
    fn();
  }
}

describe('GlobeViewport icon ordering (R2) and projection/buildings toggles (B8 / m4)', () => {
  beforeEach(() => {
    mapState.handlers.clear();
    mapState.layerHandlers.clear();
    mapState.sources.clear();
    mapState.layers.clear();
    mapState.addLayerOrder.length = 0;
    mapState.iconsRegistered = false;
    mapState.resolveIcons = null;
    mapState.setProjection.mockClear();
    mapState.setLayoutProperty.mockClear();
    mapState.setTerrain.mockClear();
    mapState.flyTo.mockClear();
    mapState.easeTo.mockClear();
    mapState.jumpTo.mockClear();
    mapState.remove.mockClear();

    useWorkbenchStore.setState({
      projection: 'globe',
      buildings3dEnabled: true,
      terrain3dEnabled: false,
      clusteringEnabled: true,
      layers: [],
      enabledLayers: {},
      layerFilters: {},
      layerData: {},
      selectedRef: null,
      flyToRequest: null,
    });
  });

  it('keeps the searched pose while hidden behind the Wayback comparator', () => {
    const pose = { lon: 2, lat: 48, zoom: 9, pitch: 20, bearing: 5 };
    useWorkbenchStore.setState({ activeMode: 'wayback', cameraPose: pose });
    const view = render(<GlobeViewport />);

    useWorkbenchStore.getState().requestFlyTo({ lon: -3.7, lat: 40.4, zoom: 14 });
    // The hidden map reports its own (stale) center; it must not win.
    emitMapEvent('move');
    emitMapEvent('moveend');

    expect(mapState.flyTo).not.toHaveBeenCalled();
    expect(mapState.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-3.7, 40.4], zoom: 14 }),
    );
    expect(useWorkbenchStore.getState().cameraPose).toEqual({
      lon: -3.7,
      lat: 40.4,
      zoom: 14,
      pitch: 20,
      bearing: 5,
    });
    view.unmount();
    useWorkbenchStore.setState({ activeMode: 'globe' });
  });

  it('draws a track that arrives after the selection, without new layer data', async () => {
    useWorkbenchStore.setState({
      activeMode: 'globe',
      layers: [ADSB_LAYER],
      enabledLayers: { 'adsb-aviation': true },
      layerData: {
        'adsb-aviation': {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              id: 'a1',
              geometry: { type: 'Point', coordinates: [0, 0] },
              properties: {
                id: 'a1',
                providerId: 'adsb-aviation',
                category: 'aviation',
                label: 'A1',
                timestamp: '2026-12-30T00:00:00.000Z',
                sourceAttribution: 'test',
                metadata: {},
              },
            },
          ],
        },
      },
    });
    const view = render(<GlobeViewport />);
    emitMapEvent('style.load');
    emitMapEvent('load');
    mapState.resolveIcons?.();
    await waitFor(() => expect(mapState.sources.has('selected-trail')).toBe(true));

    useWorkbenchStore
      .getState()
      .selectEntity({ layerId: 'adsb-aviation', entityId: 'a1' });
    useWorkbenchStore.setState({
      selectedTrail: {
        layerId: 'adsb-aviation',
        entityId: 'a1',
        points: [0, 1].map((lon) => ({
          lon,
          lat: 0,
          timestamp: '2026-12-30T00:00:00.000Z',
        })),
      },
    });

    expect(mapState.sources.get('selected-trail')?.setData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        features: [
          expect.objectContaining({
            geometry: expect.objectContaining({ type: 'LineString' }),
          }),
        ],
      }),
    );
    view.unmount();
  });

  it('registers icons before creating dynamic symbol layers and inserts them below selected-halo-ring (R2)', async () => {
    render(<GlobeViewport />);

    // style.load fires first, then catalog arrives BEFORE icons finish loading in 'load'
    emitMapEvent('style.load');
    useWorkbenchStore.getState().setCatalog([ADSB_LAYER], true);

    // Must NOT add symbol layer yet while icons are unregistered
    expect(mapState.layers.has('adsb-aviation-symbols')).toBe(false);

    // Fire 'load' which starts async registerTacticalIcons
    emitMapEvent('load');
    expect(mapState.layers.has('adsb-aviation-symbols')).toBe(false);

    // Resolve icon registration -> anchor layers + dynamic symbol layer created in strict order
    mapState.resolveIcons?.();

    await waitFor(() => {
      expect(mapState.layers.has('adsb-aviation-symbols')).toBe(true);
    });

    expect(mapState.iconsRegistered).toBe(true);
    expect(mapState.addLayerOrder).toEqual([
      { id: 'selected-trail-line', beforeId: undefined },
      { id: 'selected-entity-symbol', beforeId: undefined },
      { id: 'selected-halo-ring', beforeId: undefined },
      { id: 'adsb-aviation-symbols', beforeId: 'selected-entity-symbol' },
    ]);
  });

  it('calls setProjection and setLayoutProperty even when map.isStyleLoaded() is false (B8 / m4)', () => {
    render(<GlobeViewport />);
    emitMapEvent('style.load');
    mapState.setProjection.mockClear();
    mapState.setLayoutProperty.mockClear();

    useWorkbenchStore.getState().setProjection('mercator');
    expect(mapState.setProjection).toHaveBeenCalledWith({ type: 'mercator' });

    useWorkbenchStore.getState().setBuildings3dEnabled(false);
    expect(mapState.setLayoutProperty).toHaveBeenCalledWith(
      'buildings-3d',
      'visibility',
      'none',
    );
  });

  it('adds terrain-dem lazily with Mapzen Joerd attribution and removes source cleanly when disabled', () => {
    render(<GlobeViewport />);
    emitMapEvent('style.load');
    expect(mapState.sources.has('terrain-dem')).toBe(false);
    expect(mapState.setTerrain).not.toHaveBeenCalled();

    useWorkbenchStore.getState().setTerrain3dEnabled(true);
    expect(mapState.sources.has('terrain-dem')).toBe(true);
    expect(String(mapState.sources.get('terrain-dem')?.spec.attribution)).toContain(
      'tilezen/joerd/blob/master/docs/attribution.md',
    );
    expect(mapState.setTerrain).toHaveBeenCalledWith({
      source: 'terrain-dem',
      exaggeration: 1.5,
    });

    // Switching to Sun & Shadow pauses 3D terrain so flat-ground shadows stay flat (m2)
    useWorkbenchStore.getState().setActiveMode('chronolocation');
    expect(mapState.setTerrain).toHaveBeenLastCalledWith(null);
    expect(mapState.sources.has('terrain-dem')).toBe(false);

    // Returning to Globe restores 3D terrain
    useWorkbenchStore.getState().setActiveMode('globe');
    expect(mapState.sources.has('terrain-dem')).toBe(true);
    expect(mapState.setTerrain).toHaveBeenLastCalledWith({
      source: 'terrain-dem',
      exaggeration: 1.5,
    });

    useWorkbenchStore.getState().setTerrain3dEnabled(false);
    expect(mapState.setTerrain).toHaveBeenLastCalledWith(null);
    expect(mapState.sources.has('terrain-dem')).toBe(false);
  });

  it('clusters clusterable layers, promotes selected entity out of clusters, honours filters, and detaches listeners cleanly', async () => {
    const clusterableLayer: LayerDescriptor = {
      ...ADSB_LAYER,
      filters: [
        {
          id: 'search',
          label: 'Callsign',
          type: 'search',
          field: 'label',
          operator: 'contains',
        },
      ],
      styleHint: { ...ADSB_LAYER.styleHint, clusterable: true },
    };
    const features = [
      {
        type: 'Feature' as const,
        id: 'p1',
        geometry: { type: 'Point' as const, coordinates: [-3.7, 40.4] },
        properties: {
          id: 'p1',
          providerId: 'adsb-aviation',
          category: 'aviation' as const,
          label: 'IBE101',
          headingDeg: 90,
          timestamp: '2026-12-30T00:00:00.000Z',
          sourceAttribution: 'test',
          metadata: {},
        },
      },
      {
        type: 'Feature' as const,
        id: 'p2',
        geometry: { type: 'Point' as const, coordinates: [-3.6, 40.45] },
        properties: {
          id: 'p2',
          providerId: 'adsb-aviation',
          category: 'aviation' as const,
          label: 'AFR202',
          headingDeg: 180,
          timestamp: '2026-12-30T00:00:00.000Z',
          sourceAttribution: 'test',
          metadata: {},
        },
      },
    ];
    render(<GlobeViewport />);
    emitMapEvent('style.load');
    useWorkbenchStore.getState().setCatalog([clusterableLayer], true);
    useWorkbenchStore.setState({
      layerData: { 'adsb-aviation': { type: 'FeatureCollection', features } },
    });
    emitMapEvent('load');
    mapState.resolveIcons?.();

    await waitFor(() => {
      expect(mapState.layers.has('adsb-aviation-clusters')).toBe(true);
    });
    expect(mapState.sources.get('adsb-aviation')?.spec).toMatchObject({
      cluster: true,
      clusterMaxZoom: 9,
    });
    expect(mapState.layers.has('adsb-aviation-cluster-count')).toBe(true);
    expect(mapState.layers.get('adsb-aviation-clusters')?.beforeId).toBe(
      'selected-entity-symbol',
    );

    // Selecting p1 promotes it out of the clustered source into selected-halo with _showPin: true
    useWorkbenchStore
      .getState()
      .selectEntity({ layerId: 'adsb-aviation', entityId: 'p1' });
    const clusteredAfterSel = mapState.sources
      .get('adsb-aviation')
      ?.setData.mock.calls.at(-1)?.[0] as { features: Array<{ id: string }> };
    expect(clusteredAfterSel.features.map((f) => f.id)).toEqual(['p2']);
    const haloAfterSel = mapState.sources
      .get('selected-halo')
      ?.setData.mock.calls.at(-1)?.[0] as {
      features: Array<{ properties: { id: string; _showPin: boolean; _icon: string } }>;
    };
    expect(haloAfterSel.features).toHaveLength(1);
    expect(haloAfterSel.features[0]?.properties).toMatchObject({
      id: 'p1',
      _showPin: true,
      _icon: 'icon-plane',
    });

    // Filtering out p1 clears selected-halo and only keeps matching features in the cluster source
    useWorkbenchStore.getState().setLayerFilter('adsb-aviation', 'search', 'AFR');
    const clusteredAfterFilter = mapState.sources
      .get('adsb-aviation')
      ?.setData.mock.calls.at(-1)?.[0] as { features: Array<{ id: string }> };
    expect(clusteredAfterFilter.features.map((f) => f.id)).toEqual(['p2']);
    const haloAfterFilter = mapState.sources
      .get('selected-halo')
      ?.setData.mock.calls.at(-1)?.[0] as { features: unknown[] };
    expect(haloAfterFilter.features).toHaveLength(0);

    // Clicking a cluster expands via getClusterExpansionZoom -> easeTo
    const clickHandlers =
      mapState.layerHandlers.get('click:adsb-aviation-clusters') ?? [];
    expect(clickHandlers).toHaveLength(1);
    clickHandlers[0]!({
      features: [
        {
          properties: { cluster_id: 7 },
          geometry: { type: 'Point', coordinates: [-3.7, 40.4] },
        },
      ],
    });
    await waitFor(() => {
      expect(mapState.easeTo).toHaveBeenCalledWith(
        expect.objectContaining({ center: [-3.7, 40.4], zoom: 9.5 }),
      );
    });

    // Toggling clustering OFF removes cluster layers and cleans up listeners (no leak)
    useWorkbenchStore.getState().setClusteringEnabled(false);
    expect(mapState.layers.has('adsb-aviation-clusters')).toBe(false);
    expect(mapState.layers.has('adsb-aviation-cluster-count')).toBe(false);
    expect(mapState.layerHandlers.get('click:adsb-aviation-clusters')).toEqual([]);
    expect(mapState.layerHandlers.get('click:adsb-aviation-symbols')).toHaveLength(1);
    expect(mapState.sources.get('adsb-aviation')?.spec.cluster).toBeUndefined();
  });

  it('tracks basemap tile readiness independently of busy GeoJSON telemetry sources (R1)', () => {
    const handlers = new Map<string, Set<(e?: unknown) => void>>();
    let basemapLoaded = true;
    const mockMap = {
      on(event: string, fn: (e?: unknown) => void) {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event)!.add(fn);
      },
      off(event: string, fn: (e?: unknown) => void) {
        handlers.get(event)?.delete(fn);
      },
      // Global map.loaded() stays false because live GeoJSON telemetry keeps updating
      loaded: () => false,
      areTilesLoaded: () => false,
      isSourceLoaded: (id: string) => (id === 'openmaptiles' ? basemapLoaded : false),
    };
    const emit = (event: string, payload?: unknown) => {
      handlers.get(event)?.forEach((fn) => fn(payload));
    };

    const el = document.createElement('div');
    const handle = attachBasemapReadiness(
      mockMap as unknown as maplibregl.Map,
      'openmaptiles',
      el,
    );

    // 1. Before any basemap tile loads (or if tiles are blocked/errored), stays false
    expect(el.dataset.tilesLoaded).toBe('false');
    emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'errored' } });
    expect(el.dataset.tilesLoaded).toBe('false');

    // 2. Once basemap loads a tile and isSourceLoaded('openmaptiles') is true -> becomes true
    emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
    expect(el.dataset.tilesLoaded).toBe('true');

    // 3. Busy GeoJSON telemetry updates (even while map.loaded() is false) MUST NOT clear readiness
    emit('sourcedata', { sourceId: 'adsb-aviation', isSourceLoaded: false });
    emit('sourcedata', { sourceId: 'ais-maritime', isSourceLoaded: false });
    emit('idle');
    expect(el.dataset.tilesLoaded).toBe('true');

    // 4. Panning sets false on movestart and recovers to true on moveend once basemap is ready
    emit('movestart');
    expect(el.dataset.tilesLoaded).toBe('false');
    emit('moveend');
    expect(el.dataset.tilesLoaded).toBe('true');

    // 5. If basemap source is still loading new tiles after moveend, stays false until loaded
    basemapLoaded = false;
    emit('moveend');
    expect(el.dataset.tilesLoaded).toBe('false');
    basemapLoaded = true;
    emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
    expect(el.dataset.tilesLoaded).toBe('true');

    // 6. Reset clears readiness (e.g. Wayback release switch)
    handle.reset();
    expect(el.dataset.tilesLoaded).toBe('false');
    handle.dispose();
  });
});
