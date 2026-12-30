import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { GeoEntityFeature, LayerDescriptor } from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import {
  STORAGE_KEY,
  loadAnnotations,
  useAnnotationStore,
} from '../features/annotations/useAnnotationStore';
import { startGeofenceWatcher } from '../features/annotations/geofenceWatcher';
import { buildAnnotationOverlay } from '../features/annotations/annotationOverlay';
import { AnnotationsTool } from '../features/annotations/AnnotationsTool';
import { useMeasureStore } from '../features/measure/useMeasureStore';
import { buildExportGeoJson } from '../features/export/exportGeoJson';
import {
  hydrateStoresFromUrl,
  snapshotPermalinkState,
} from '../features/permalink/usePermalinkSync';
import { useWaybackStore } from '../features/wayback/useWaybackStore';

const LAYER = {
  id: 'adsb-aviation',
  name: 'ADS-B',
  filters: [],
  health: { status: 'demo' },
  attribution: { name: 'x', url: 'https://example.org', license: 'x' },
} as unknown as LayerDescriptor;

function plane(id: string, lon: number): GeoEntityFeature {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [lon, 5] },
    properties: {
      id,
      providerId: LAYER.id,
      category: 'aviation',
      label: id,
      timestamp: '2026-12-30T00:00:00.000Z',
      sourceAttribution: 'test',
      metadata: {},
    },
  };
}

function publish(...features: GeoEntityFeature[]) {
  useWorkbenchStore.setState({
    layerData: { [LAYER.id]: { type: 'FeatureCollection', features } },
  });
}

function drawSquare(name: string) {
  const store = useAnnotationStore.getState();
  store.startDraft('area');
  for (const [lon, lat] of [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ] as const) {
    useAnnotationStore.getState().addDraftPoint({ lon, lat });
  }
  useAnnotationStore.getState().saveDraft(name);
}

beforeEach(() => {
  localStorage.clear();
  useAnnotationStore.setState({
    annotations: [],
    draft: null,
    alerts: [],
    unread: 0,
    panelOpen: false,
  });
  useWorkbenchStore.setState({
    activeMode: 'globe',
    layers: [LAYER],
    layerData: {},
    layerFilters: {},
    enabledLayers: {},
  });
  useMeasureStore.getState().setActive(false);
  useWaybackStore.getState().reset();
});

describe('annotation store', () => {
  it('persists valid annotations and ignores corrupt storage', () => {
    drawSquare('Port');
    expect(loadAnnotations()).toHaveLength(1);
    localStorage.setItem(STORAGE_KEY, '{not json');
    expect(loadAnnotations()).toEqual([]);
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ kind: 'area' }, null]));
    expect(loadAnnotations()).toEqual([]);
  });

  it('refuses to save an area with fewer than three corners', () => {
    useAnnotationStore.getState().startDraft('area');
    useAnnotationStore.getState().addDraftPoint({ lon: 0, lat: 0 });
    useAnnotationStore.getState().saveDraft('x');
    expect(useAnnotationStore.getState().annotations).toEqual([]);
  });
});

describe('geofence watcher', () => {
  it('alerts on entry and exit after a silent baseline', () => {
    drawSquare('Port');
    const stop = startGeofenceWatcher();
    publish(plane('in', 5), plane('out', 20));
    expect(useAnnotationStore.getState().alerts).toEqual([]);

    publish(plane('in', 25), plane('out', 5));
    const alerts = useAnnotationStore.getState().alerts;
    expect(alerts.map((a) => `${a.type}:${a.entityLabel}`).sort()).toEqual([
      'enter:out',
      'exit:in',
    ]);
    expect(alerts.every((a) => a.simulated && a.areaName === 'Port')).toBe(true);
    stop();
  });

  it('stays quiet when a layer empties, is toggled, or an entity vanishes', () => {
    drawSquare('Port');
    const stop = startGeofenceWatcher();
    publish(plane('a', 5), plane('b', 20));
    publish();
    publish(plane('a', 5));
    useWorkbenchStore.setState({ enabledLayers: { [LAYER.id]: false } });
    useWorkbenchStore.setState({ enabledLayers: { [LAYER.id]: true } });
    publish(plane('b', 20));
    expect(useAnnotationStore.getState().alerts).toEqual([]);
    stop();
  });
});

describe('AnnotationsTool', () => {
  it('saves a placed note and closes when the ruler opens', () => {
    const view = render(<AnnotationsTool />);
    fireEvent.click(screen.getByRole('button', { name: 'Annotations and areas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    useAnnotationStore.getState().addDraftPoint({ lon: 2, lat: 48 });
    fireEvent.change(screen.getByLabelText('Note text'), {
      target: { value: 'Depot' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Delete Depot' })).toBeTruthy();

    useMeasureStore.getState().setActive(true);
    view.rerender(<AnnotationsTool />);
    expect(useAnnotationStore.getState().panelOpen).toBe(false);
  });
});

describe('v1.5.1 fixes', () => {
  const openTool = () => {
    const view = render(<AnnotationsTool />);
    fireEvent.click(screen.getByRole('button', { name: 'Annotations and areas' }));
    return view;
  };

  it('drops an unfinished drawing when the globe tool unmounts', () => {
    const view = openTool();
    fireEvent.click(screen.getByRole('button', { name: 'Draw area' }));
    view.unmount();
    expect(useAnnotationStore.getState().draft).toBeNull();
  });

  it.each([
    ['repeated', [0, 0], [0, 0], [0, 0]],
    ['in line', [0.1, 0.1], [0.2, 0.2], [0.7, 0.7]],
  ] as [string, ...[number, number][]][])(
    'refuses corners that are %s',
    (_, ...corners: [number, number][]) => {
      openTool();
      fireEvent.click(screen.getByRole('button', { name: 'Draw area' }));
      act(() => {
        for (const [lon, lat] of corners) {
          useAnnotationStore.getState().addDraftPoint({ lon, lat });
        }
      });
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(screen.getByRole('alert').textContent).toContain('no area');
      act(() => useAnnotationStore.getState().saveDraft('x'));
      expect(useAnnotationStore.getState().annotations).toEqual([]);
    },
  );

  it('omits a previously stored empty area from GeoJSON', async () => {
    const point = { lon: 1, lat: 1 };
    useAnnotationStore.setState({
      annotations: [
        {
          id: 'old',
          createdAt: '2026-12-30T00:00:00.000Z',
          kind: 'area',
          name: 'Empty',
          ring: [point, point, point],
        },
      ],
    });
    const data = await buildExportGeoJson();
    expect(data.features).toEqual([]);
  });

  it('explains the annotation limit and disables adding', () => {
    useAnnotationStore.setState({
      annotations: Array.from({ length: 100 }, (_, i) => ({
        id: `n${i}`,
        createdAt: '2026-12-30T00:00:00.000Z',
        kind: 'note' as const,
        point: { lon: 0, lat: 0 },
        text: `n${i}`,
      })),
    });
    openTool();
    expect(screen.getByRole('button', { name: 'Add note' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Draw area' })).toBeDisabled();
    expect(screen.getByRole('alert').textContent).toContain('Limit of 100');
  });
});

describe('annotation overlay', () => {
  it('labels each area once, from a single anchor without a node', () => {
    drawSquare('Port');
    const { features } = buildAnnotationOverlay(
      useAnnotationStore.getState().annotations,
      null,
    );
    const labelled = features.filter((f) => f.properties?.label === 'Port');
    expect(labelled).toHaveLength(1);
    expect(labelled[0]?.geometry).toEqual({ type: 'Point', coordinates: [5, 5] });
    expect(labelled[0]?.properties?.node).toBe(false);
  });
});

describe('exports and permalinks', () => {
  it('exports annotations without turning demo data into mixed', async () => {
    drawSquare('Port');
    publish(plane('p', 5));
    const data = await buildExportGeoJson();
    const area = data.features.find((f) => f.properties?.kind === 'area');
    expect(area?.geometry.type).toBe('Polygon');
    expect(data.metadata.dataMode).toBe('demo');
  });

  it('round-trips the Wayback comparison mode', () => {
    hydrateStoresFromUrl('?mode=wayback&wm=fade&wo=30');
    expect(useWaybackStore.getState()).toMatchObject({ mode: 'fade', opacity: 30 });
    expect(snapshotPermalinkState()).toMatchObject({
      waybackMode: 'fade',
      waybackOpacity: 30,
    });
    hydrateStoresFromUrl('?wm=nope&wo=999');
    expect(useWaybackStore.getState().mode).toBe('fade');
  });
});
