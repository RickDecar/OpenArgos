import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { GeoEntityFeature, LayerDescriptor } from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useLocaleStore } from '../i18n/useLocaleStore';
import { useAnnotationStore } from '../features/annotations/useAnnotationStore';
import { startGeofenceWatcher } from '../features/annotations/geofenceWatcher';
import { useTimelineStore } from '../features/timeline/useTimelineStore';
import {
  resetHistoryBuffer,
  startHistoryRecorder,
} from '../features/timeline/historyRecorder';
import { TimelineBar } from '../features/timeline/TimelineBar';
import { EntityInspector } from '../features/inspector/EntityInspector';
import { useKeyboardShortcuts } from '../features/shortcuts/useKeyboardShortcuts';
import { buildExportGeoJson } from '../features/export/exportGeoJson';
import { captureViewportSnapshot } from '../features/export/exportSnapshot';
import {
  hydrateStoresFromUrl,
  snapshotPermalinkState,
} from '../features/permalink/usePermalinkSync';

const T0 = Date.parse('2026-12-30T14:00:00.000Z');
const T1 = T0 + 10 * 60_000;

const ADSB_LAYER: LayerDescriptor = {
  id: 'adsb-aviation',
  name: 'ADS-B Aviation',
  description: 'Aviation telemetry',
  category: 'aviation',
  transport: 'stream',
  attribution: { name: 'ADSB.lol', url: 'https://adsb.lol', license: 'ODbL' },
  capabilities: {
    supportsBbox: true,
    supportsTrails: true,
    supportsDetailFetch: true,
    supportsDemoMode: true,
  },
  filters: [],
  styleHint: { color: '#38bdf8', icon: 'plane', rotateByHeading: true },
  health: { status: 'demo', lastUpdated: new Date(T1).toISOString(), entityCount: 1 },
};

const SAT_LAYER: LayerDescriptor = {
  ...ADSB_LAYER,
  id: 'celestrak-satellites',
  name: 'Satellites',
  category: 'space',
  styleHint: { color: '#a855f7', icon: 'satellite' },
};

function makePlane(lon: number, lat: number, timestampMs: number): GeoEntityFeature {
  return {
    type: 'Feature',
    id: 'sim-1',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      id: 'sim-1',
      providerId: 'adsb-aviation',
      category: 'aviation',
      label: 'SIM001',
      altitudeMeters: 10_000,
      headingDeg: 90,
      timestamp: new Date(timestampMs).toISOString(),
      trail: [
        {
          lon: -4,
          lat: 40,
          altitudeMeters: 9_000,
          timestamp: new Date(T0).toISOString(),
        },
        {
          lon: -2,
          lat: 40,
          altitudeMeters: 10_000,
          timestamp: new Date(T1).toISOString(),
        },
      ],
      sourceAttribution: 'OpenArgos Demo',
      metadata: { simulated: true },
    },
  };
}

function TimelineHarness() {
  useKeyboardShortcuts();
  return (
    <>
      <TimelineBar />
      <EntityInspector />
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T1);
  resetHistoryBuffer();
  useTimelineStore.getState().reset();
  useLocaleStore.getState().setLocale('en');
  useAnnotationStore.setState({
    annotations: [],
    alerts: [],
    unread: 0,
    panelOpen: false,
  });
  useWorkbenchStore.setState({
    activeMode: 'globe',
    demoMode: true,
    layers: [ADSB_LAYER],
    enabledLayers: { 'adsb-aviation': true },
    layerFilters: {},
    layerData: {
      'adsb-aviation': { type: 'FeatureCollection', features: [makePlane(-2, 40, T1)] },
    },
    selectedRef: null,
    selectedTrail: null,
    searchOpen: false,
    shortcutsHelpOpen: false,
    cameraModalEntity: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  resetHistoryBuffer();
  useTimelineStore.getState().reset();
  useLocaleStore.getState().setLocale('en');
});

describe('Timeline & Playback (Hito 12.1)', () => {
  it('shows LIVE vs PLAYBACK unambiguously, resists live WS overwrites, cleans up timer on unmount, and returns to LIVE in one click (C2, C3)', () => {
    const stopRec = startHistoryRecorder();
    const view = render(<TimelineHarness />);

    // Open via 't' shortcut
    fireEvent.keyDown(window, { key: 't' });
    expect(screen.getByTestId('timeline-mode-badge')).toHaveTextContent('LIVE');
    expect(screen.getByTestId('timeline-coverage')).toHaveTextContent(
      /Available data: tracks 10m \(1\)/,
    );

    // Step back enters PLAYBACK unambiguously
    fireEvent.click(screen.getByRole('button', { name: 'Step back 30 seconds' }));
    expect(screen.getByTestId('timeline-mode-badge')).toHaveTextContent('PLAYBACK');
    const pinnedCursor = useTimelineStore.getState().cursorMs!;
    expect(pinnedCursor).toBe(T1 - 30_000);

    // Incoming live WS snapshot MUST NOT overwrite playback mode or cursorMs
    act(() => {
      useWorkbenchStore.getState().setLayerSnapshot('adsb-aviation', {
        type: 'FeatureCollection',
        features: [makePlane(-1.5, 40, T1 + 5_000)],
      });
    });
    expect(useTimelineStore.getState().mode).toBe('playback');
    expect(useTimelineStore.getState().cursorMs).toBe(pinnedCursor);

    // Play advances cursor smoothly; unmount cleanly pauses & disposes timer
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(useTimelineStore.getState().playing).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useTimelineStore.getState().cursorMs).toBeGreaterThan(pinnedCursor);

    // Single-click Return to LIVE restores LIVE cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Return to LIVE' }));
    expect(useTimelineStore.getState().mode).toBe('live');
    expect(useTimelineStore.getState().cursorMs).toBeNull();
    expect(useTimelineStore.getState().playing).toBe(false);

    // Restart playing then unmount -> timer stops and playing resets to false
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(useTimelineStore.getState().playing).toBe(true);
    view.unmount();
    expect(useTimelineStore.getState().playing).toBe(false);
    stopRec();
  });

  it('keeps EntityInspector, GeoJSON export, PNG snapshot, permalinks, and geofencing coherent in playback (C1, C5, C6)', async () => {
    const stopRec = startHistoryRecorder();
    const stopGeo = startGeofenceWatcher();

    // Add an AOI covering (-3, 40) where the plane passed at T0 + 5 min (midpoint)
    useAnnotationStore.setState({
      annotations: [
        {
          id: 'aoi-1',
          kind: 'area',
          name: 'Midpoint Zone',
          createdAt: new Date(T0).toISOString(),
          ring: [
            { lon: -3.5, lat: 39.5 },
            { lon: -2.5, lat: 39.5 },
            { lon: -2.5, lat: 40.5 },
            { lon: -3.5, lat: 40.5 },
          ],
        },
      ],
    });

    const midpointMs = T0 + 5 * 60_000;
    useWorkbenchStore.setState({
      selectedRef: { layerId: 'adsb-aviation', entityId: 'sim-1' },
    });
    useTimelineStore.getState().enterPlayback(midpointMs);
    useTimelineStore.getState().setWindow('6h');

    // Geofencing MUST NOT fire alerts from past/playback positions
    expect(useAnnotationStore.getState().alerts).toHaveLength(0);

    // EntityInspector shows PLAYBACK badge and interpolated coordinates (-3.0000, 40.0000)
    render(<EntityInspector />);
    expect(screen.getByRole('status')).toHaveTextContent('PLAYBACK');
    expect(screen.getByText(/40\.0000° N, 3\.0000° W/)).toBeInTheDocument();

    // Scrubbing before the track started shows honest no-telemetry notice AND hides live telemetry (I3)
    act(() => {
      useTimelineStore.getState().seekTo(T0 - 60_000);
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      /No recorded telemetry for this entity/,
    );
    expect(screen.queryByText('WGS84 Position')).toBeNull();
    expect(screen.queryByText(/40\.0000° N, 2\.0000° W/)).toBeNull();

    // Entity that vanishes from live layerData STILL replays from archived buffer (I1)
    act(() => {
      useWorkbenchStore.getState().setLayerSnapshot('adsb-aviation', {
        type: 'FeatureCollection',
        features: [],
      });
      useTimelineStore.getState().seekTo(midpointMs);
    });
    expect(screen.getByText(/40\.0000° N, 3\.0000° W/)).toBeInTheDocument();
    const vanishedExport = await buildExportGeoJson(new Date(T1));
    expect(vanishedExport.features.find((f) => f.id === 'sim-1')).toBeDefined();

    // Returning to LIVE while the entity is absent from layerData closes EntityInspector (I4)
    act(() => {
      useTimelineStore.getState().returnToLive();
    });
    expect(screen.queryByLabelText('Entity Inspector')).toBeNull();

    // Restore live feature for remaining checks
    act(() => {
      useWorkbenchStore.getState().setLayerSnapshot('adsb-aviation', {
        type: 'FeatureCollection',
        features: [makePlane(-2, 40, T1)],
      });
      useTimelineStore.getState().enterPlayback(midpointMs);
    });
    const exported = await buildExportGeoJson(new Date(T1));
    expect(exported.metadata.timeline).toEqual({
      mode: 'playback',
      window: '6h',
      at: new Date(midpointMs).toISOString(),
    });
    const plane = exported.features.find((f) => f.id === 'sim-1');
    expect(plane?.geometry.type).toBe('Point');
    if (plane?.geometry.type === 'Point') {
      expect(plane.geometry.coordinates[0]).toBeCloseTo(-3, 4);
    }

    // PNG snapshot stamps PLAYBACK UTC pill and footer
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
      measureText: (t: string) => ({ width: t.length * 6.5 }),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png'], { type: 'image/png' }));
    });
    const wrap = document.createElement('div');
    wrap.setAttribute('data-testid', 'globe-viewport');
    wrap.setAttribute('data-tiles-loaded', 'true');
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    wrap.appendChild(canvas);
    document.body.appendChild(wrap);

    await captureViewportSnapshot(new Date(T1));
    const pngText = fillText.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(pngText).toContain('PLAYBACK');
    expect(pngText).toContain('2026-12-30T14:05:00Z');

    // Permalink hydration & snapshot round-trip
    const snap = snapshotPermalinkState();
    expect(snap.timelineWindow).toBe('6h');
    expect(snap.timelineAtIso).toBe(new Date(midpointMs).toISOString());
    useTimelineStore.getState().reset();
    hydrateStoresFromUrl(
      `?mode=globe&tw=24h&tp=${encodeURIComponent(new Date(midpointMs).toISOString())}`,
    );
    expect(useTimelineStore.getState().open).toBe(true);
    expect(useTimelineStore.getState().window).toBe('24h');
    expect(useTimelineStore.getState().mode).toBe('playback');
    expect(useTimelineStore.getState().cursorMs).toBe(midpointMs);

    // Satellite GP element epoch age + SGP4 selectedTrail merging after live fix (C1, I2)
    act(() => {
      useWorkbenchStore.setState({
        layers: [SAT_LAYER],
        enabledLayers: { 'celestrak-satellites': true },
        layerData: {
          'celestrak-satellites': {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                id: 'iss',
                geometry: { type: 'Point', coordinates: [10, 45] },
                properties: {
                  id: 'iss',
                  providerId: 'celestrak-satellites',
                  category: 'space',
                  label: 'ISS (ZARYA)',
                  timestamp: new Date(T1).toISOString(),
                  sourceAttribution: 'CelesTrak',
                  metadata: {
                    elementEpoch: new Date(T1 - 3 * 3_600_000).toISOString(),
                  },
                },
              },
            ],
          },
        },
        selectedRef: { layerId: 'celestrak-satellites', entityId: 'iss' },
      });
      useWorkbenchStore.setState({
        selectedTrail: {
          layerId: 'celestrak-satellites',
          entityId: 'iss',
          points: [
            {
              lon: 0,
              lat: 40,
              altitudeMeters: 420_000,
              timestamp: new Date(T0).toISOString(),
            },
            {
              lon: 10,
              lat: 45,
              altitudeMeters: 420_000,
              timestamp: new Date(T1).toISOString(),
            },
          ],
        },
      });
      useTimelineStore.getState().enterPlayback(midpointMs);
    });
    expect(screen.getByText(/GP elements age:/)).toBeInTheDocument();
    expect(screen.getByText('3.0h')).toBeInTheDocument();
    expect(screen.getByText(/42\.5000° N, 5\.0000° E/)).toBeInTheDocument();

    // Out-of-coverage playback timestamp (e.g. fresh permalink) displays explicit notice (D3)
    act(() => {
      useTimelineStore.getState().enterPlayback(T0 - 4 * 3_600_000);
      useLocaleStore.getState().setLocale('es');
    });
    render(<TimelineBar />);
    expect(screen.getByTestId('timeline-out-of-coverage')).toHaveTextContent(
      /Sin cobertura registrada/,
    );
    act(() => {
      useTimelineStore.getState().returnToLive();
    });
    expect(screen.getByTestId('timeline-mode-badge')).toHaveTextContent('EN DIRECTO');

    stopGeo();
    stopRec();
  });
});
