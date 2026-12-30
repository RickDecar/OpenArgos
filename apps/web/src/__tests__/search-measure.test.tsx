import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type maplibregl from 'maplibre-gl';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { SearchBox } from '../features/search/SearchBox';
import { MeasureTool } from '../features/measure/MeasureTool';
import { useMeasureStore } from '../features/measure/useMeasureStore';
import {
  attachMeasureOverlay,
  buildMeasureOverlay,
} from '../features/measure/measureOverlay';
import {
  hydrateStoresFromUrl,
  snapshotPermalinkState,
} from '../features/permalink/usePermalinkSync';

const originalFetch = globalThis.fetch;

function search(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Search place or coordinates' }));
  fireEvent.change(screen.getByLabelText('Place or coordinates'), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Go' }));
}

beforeEach(() => {
  useWorkbenchStore.setState({
    flyToRequest: null,
    activeMode: 'globe',
    searchOpen: false,
  });
  useMeasureStore.getState().setActive(false);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('SearchBox', () => {
  it('flies to typed coordinates without any request', () => {
    const fetchFn = vi.fn();
    globalThis.fetch = fetchFn;
    render(<SearchBox />);
    search('40.4168, -3.7038');
    expect(useWorkbenchStore.getState().flyToRequest).toMatchObject({
      lat: 40.4168,
      lon: -3.7038,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reports out-of-range coordinates instead of geocoding them', () => {
    globalThis.fetch = vi.fn();
    render(<SearchBox />);
    search('120, 10');
    expect(screen.getByRole('status')).toHaveTextContent('out of range');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('lists geocoder results with attribution and flies to the chosen one', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            source: 'demo',
            attribution: 'Demo catalog',
            results: [{ label: 'Paris, France', lat: 48.8566, lon: 2.3522 }],
          }),
        ),
      ),
    );
    render(<SearchBox />);
    search('paris');
    fireEvent.click(await screen.findByRole('button', { name: 'Paris, France' }));
    expect(useWorkbenchStore.getState().flyToRequest).toMatchObject({ lat: 48.8566 });
  });

  it('degrades with a message when the BFF fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response('', { status: 502 })));
    render(<SearchBox />);
    search('paris');
    expect(await screen.findByRole('status')).toHaveTextContent('Search unavailable');
    warn.mockRestore();
  });
});

describe('ruler', () => {
  it('shows per-segment distance and supports undo and clear', () => {
    useWorkbenchStore.setState({ selectedRef: { layerId: 'a', entityId: 'b' } });
    render(<MeasureTool />);
    fireEvent.click(screen.getByRole('button', { name: 'Measure distance' }));
    expect(useWorkbenchStore.getState().selectedRef).toBeNull();
    const { addPoint } = useMeasureStore.getState();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    addPoint({ lat: 0, lon: 0 });
    addPoint({ lat: 0, lon: 1 });
    addPoint({ lat: 1, lon: 1 });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    return Promise.resolve().then(() => {
      expect(screen.getByLabelText('Distance measurement')).toHaveTextContent(
        '222.39 km',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      expect(useMeasureStore.getState().points).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(useMeasureStore.getState().points).toHaveLength(0);
    });
  });

  it('shows a clear status notice when the 24-point limit is reached and clears it on undo (r2)', async () => {
    render(<MeasureTool />);
    fireEvent.click(screen.getByRole('button', { name: 'Measure distance' }));

    const { addPoint } = useMeasureStore.getState();
    for (let i = 0; i < 26; i += 1) {
      addPoint({ lat: i, lon: i });
    }

    expect(useMeasureStore.getState().points).toHaveLength(24);
    expect(await screen.findByRole('status')).toHaveTextContent('Max 24 points reached');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(useMeasureStore.getState().points).toHaveLength(23);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('draws a great-circle line that does not wrap around the map', () => {
    const fc = buildMeasureOverlay([
      { lat: 0, lon: 179 },
      { lat: 0, lon: -179 },
    ]);
    const line = fc.features.find((f) => f.geometry.type === 'LineString');
    const lons = (line?.geometry as { coordinates: number[][] }).coordinates.map(
      (c) => c[0]!,
    );
    expect(Math.max(...lons) - Math.min(...lons)).toBeCloseTo(2);
  });

  it('adds points only while active in globe mode and detaches on dispose', () => {
    const handlers = new Set<(e: unknown) => void>();
    const map = {
      on: (_: string, fn: (e: unknown) => void) => handlers.add(fn),
      off: (_: string, fn: (e: unknown) => void) => handlers.delete(fn),
      getCanvas: () => ({ style: {} }),
      getSource: () => undefined,
      getLayer: () => undefined,
      addSource: vi.fn(),
      addLayer: vi.fn(),
      moveLayer: vi.fn(),
    };
    const overlay = attachMeasureOverlay(map as unknown as maplibregl.Map);
    const click = () =>
      handlers.forEach((fn) => fn({ lngLat: { wrap: () => ({ lng: 1, lat: 2 }) } }));
    click();
    useMeasureStore.getState().setActive(true);
    useWorkbenchStore.setState({ activeMode: 'chronolocation' });
    click();
    expect(useMeasureStore.getState().points).toHaveLength(0);
    useWorkbenchStore.setState({ activeMode: 'globe' });
    click();
    expect(useMeasureStore.getState().points).toEqual([{ lon: 1, lat: 2 }]);
    overlay.dispose();
    expect(handlers.size).toBe(0);
  });
});

describe('permalink layer filters', () => {
  it('restores filters from the URL and snapshots them back', () => {
    useWorkbenchStore.setState({ layerFilters: {} });
    hydrateStoresFromUrl('?f=ais-maritime.minSpeed.n5&f=ais-maritime.vesselClass.sCargo');
    const expected = { 'ais-maritime': { minSpeed: 5, vesselClass: 'Cargo' } };
    expect(useWorkbenchStore.getState().layerFilters).toEqual(expected);
    expect(snapshotPermalinkState().layerFilters).toEqual(expected);
  });
});
