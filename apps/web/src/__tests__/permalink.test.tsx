import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useChronoStore } from '../features/chronolocation/useChronoStore';
import { useMeasureStore } from '../features/measure/useMeasureStore';
import { useWaybackStore } from '../features/wayback/useWaybackStore';
import {
  buildCurrentPermalinkUrl,
  hydrateStoresFromUrl,
  usePermalinkSync,
} from '../features/permalink/usePermalinkSync';

function SyncHarness({ debounceMs = 100 }: { debounceMs?: number }) {
  usePermalinkSync(debounceMs);
  return null;
}

describe('URL permalink hydration and debounced history sync', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
    useWorkbenchStore.setState({
      activeMode: 'globe',
      projection: 'globe',
      buildings3dEnabled: true,
      terrain3dEnabled: false,
      enabledLayers: {},
      cameraPose: { lon: 2.5, lat: 43.2, zoom: 4.1, pitch: 24, bearing: 0 },
    });
    useChronoStore.setState({
      target: null,
      timeMs: Date.parse('2026-06-21T12:00:00.000Z'),
      objectHeightMeters: 20,
    });
    useMeasureStore.setState({ active: false, points: [] });
    useWaybackStore.getState().reset();
  });

  it('hydrates camera, mode, disabled layers, chronolocation, and wayback state from valid URL params', () => {
    hydrateStoresFromUrl(
      '?mode=chronolocation&lat=40.4169&lon=-3.7038&z=15.5&p=50&b=-15&proj=mercator&bld=0&ter=1' +
        '&off=ais-maritime,public-cameras&clat=40.4169&clon=-3.7038&ctime=2026-06-21T10:00:00.000Z&ch=42' +
        '&wb=10&wa=12718&ws=30',
    );

    const wb = useWorkbenchStore.getState();
    expect(wb.activeMode).toBe('chronolocation');
    expect(wb.cameraPose).toEqual({
      lon: -3.7038,
      lat: 40.4169,
      zoom: 15.5,
      pitch: 50,
      bearing: -15,
    });
    expect(wb.projection).toBe('mercator');
    expect(wb.buildings3dEnabled).toBe(false);
    expect(wb.terrain3dEnabled).toBe(true);
    expect(wb.enabledLayers['ais-maritime']).toBe(false);
    expect(wb.enabledLayers['public-cameras']).toBe(false);

    const chrono = useChronoStore.getState();
    expect(chrono.target).toEqual({ lon: -3.7038, lat: 40.4169 });
    expect(chrono.timeMs).toBe(Date.parse('2026-06-21T10:00:00.000Z'));
    expect(chrono.objectHeightMeters).toBe(42);

    const wayback = useWaybackStore.getState();
    expect(wayback.beforeReleaseNum).toBe(10);
    expect(wayback.afterReleaseNum).toBe(12718);
    expect(wayback.swipe).toBe(30);
  });

  it('ignores malformed and out-of-range URL params without throwing or corrupting defaults', () => {
    expect(() =>
      hydrateStoresFromUrl(
        '?mode=evil&lat=999&lon=NaN&z=99&p=-10&off=../bad&ctime=garbage&wb=0&ws=200',
      ),
    ).not.toThrow();

    const wb = useWorkbenchStore.getState();
    expect(wb.activeMode).toBe('globe');
    expect(wb.cameraPose.lat).toBe(43.2);
    expect(wb.cameraPose.lon).toBe(2.5);
    expect(wb.cameraPose.zoom).toBe(4.1);
    expect(useWaybackStore.getState().swipe).toBe(50);
  });

  it('debounces history.replaceState during rapid camera updates instead of writing every frame', () => {
    vi.useFakeTimers();
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    const { unmount } = render(<SyncHarness debounceMs={200} />);

    // Simulate 15 rapid pan frames
    for (let i = 1; i <= 15; i += 1) {
      useWorkbenchStore.getState().setCameraPose({
        lon: Number((2.5 + i * 0.1).toFixed(4)),
        lat: 43.2,
        zoom: 5,
        pitch: 24,
        bearing: 0,
      });
    }

    // Zero writes before debounce expires
    expect(replaceSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(210);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toContain('lon=4.0000');
    expect(buildCurrentPermalinkUrl()).toContain('lon=4.0000');

    unmount();
    replaceSpy.mockRestore();
  });

  it('hydrates and syncs geodesic ruler points in the URL permalink and collapses layer panel on narrow viewports', () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    useWorkbenchStore.setState({ layerPanelOpen: true });
    hydrateStoresFromUrl('?mode=globe&lat=45&lon=1&z=5&m=51.5072,-0.1276;48.8566,2.3522');
    Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true });

    expect(useMeasureStore.getState().active).toBe(true);
    expect(useWorkbenchStore.getState().layerPanelOpen).toBe(false);
    expect(useMeasureStore.getState().points).toEqual([
      { lat: 51.5072, lon: -0.1276 },
      { lat: 48.8566, lon: 2.3522 },
    ]);

    expect(buildCurrentPermalinkUrl()).toContain(
      'm=51.5072%2C-0.1276%3B48.8566%2C2.3522',
    );

    vi.useFakeTimers();
    const { unmount } = render(<SyncHarness debounceMs={100} />);
    useMeasureStore.getState().setActive(false);
    vi.advanceTimersByTime(120);
    expect(window.location.search).not.toContain('m=');
    unmount();
  });
});
