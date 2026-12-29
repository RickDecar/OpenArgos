import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useWaybackStore } from '../features/wayback/useWaybackStore';
import { WaybackComparator } from '../features/wayback/WaybackComparator';

type Handler = () => void;

interface FakeMap {
  setTiles: ReturnType<typeof vi.fn>;
  removed: boolean;
  styleReady: boolean;
  handlers: Record<string, Handler[]>;
  jumpTo: () => void;
}

const maps = vi.hoisted(() => ({ created: [] as FakeMap[], styleReady: true }));

vi.mock('maplibre-gl', () => {
  class MockMap {
    state: FakeMap = {
      setTiles: vi.fn(),
      removed: false,
      styleReady: maps.styleReady,
      handlers: {},
      // Like MapLibre, a jump emits `move` and `moveend` synchronously.
      jumpTo: () => {
        this.state.handlers.move?.forEach((h) => h());
        this.state.handlers.moveend?.forEach((h) => h());
      },
    };
    constructor() {
      maps.created.push(this.state);
    }
    on(event: string, handler: Handler) {
      (this.state.handlers[event] ??= []).push(handler);
    }
    off() {}
    once(event: string, handler: Handler) {
      this.on(event, handler);
    }
    isSourceLoaded() {
      return this.state.styleReady;
    }
    getSource() {
      return this.state.styleReady ? { setTiles: this.state.setTiles } : undefined;
    }
    jumpTo() {
      this.state.jumpTo();
    }
    getCenter() {
      return { wrap: () => ({ lng: 1, lat: 2 }) };
    }
    getZoom() {
      return 5;
    }
    remove() {
      this.state.removed = true;
    }
  }
  return { default: { Map: MockMap } };
});

const release = (releaseNum: number, date: string) => ({
  releaseNum,
  date,
  tileUrlTemplate: `https://wayback.maptiles.arcgis.com/tile/${releaseNum}/{z}/{y}/{x}`,
});

describe('WaybackComparator', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    maps.created.length = 0;
    maps.styleReady = true;
    useWaybackStore.getState().reset();
  });

  it('compares oldest with newest, switches releases and disposes both maps', async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            source: 'bundled',
            releases: [release(3, '2026-01-01'), release(2, '2020-01-01')],
          }),
        ),
    );
    const view = render(<WaybackComparator />);
    const left = await screen.findByLabelText('Left release');
    expect(left).toHaveValue('2');
    expect(screen.getByLabelText('Right release')).toHaveValue('3');
    expect(screen.getByText('Offline release list')).toBeInTheDocument();
    // Maps are created in an effect, which may run after the selectors appear.
    await waitFor(() => expect(maps.created).toHaveLength(2));

    fireEvent.change(left, { target: { value: '3' } });
    expect(maps.created[0]?.setTiles).toHaveBeenLastCalledWith([
      release(3, '2026-01-01').tileUrlTemplate,
    ]);
    expect(maps.created).toHaveLength(2);

    view.unmount();
    expect(maps.created.every((m) => m.removed)).toBe(true);
  });

  const catalogResponse = async () =>
    new Response(
      JSON.stringify({
        source: 'live',
        releases: [release(3, '2026-01-01'), release(2, '2020-01-01')],
      }),
    );

  it('keeps a release picked before the map style is ready', async () => {
    maps.styleReady = false;
    globalThis.fetch = vi.fn(catalogResponse);
    render(<WaybackComparator />);
    const left = await screen.findByLabelText('Left release');
    await waitFor(() => expect(maps.created).toHaveLength(2));
    fireEvent.change(left, { target: { value: '3' } });
    fireEvent.change(left, { target: { value: '2' } });
    fireEvent.change(left, { target: { value: '3' } });

    const map = maps.created[0]!;
    expect(map.handlers['style.load']).toHaveLength(1);
    map.styleReady = true;
    map.handlers['style.load']?.[0]?.();
    expect(map.setTiles).toHaveBeenLastCalledWith([
      release(3, '2026-01-01').tileUrlTemplate,
    ]);
  });

  it('writes the camera pose once per movement, not once per synced frame', async () => {
    globalThis.fetch = vi.fn(catalogResponse);
    render(<WaybackComparator />);
    await waitFor(() => expect(maps.created).toHaveLength(2));
    const spy = vi.fn();
    const unsubscribe = useWorkbenchStore.subscribe(spy);
    maps.created[0]!.handlers.move?.forEach((h) => h());
    expect(spy).not.toHaveBeenCalled();
    maps.created[0]!.handlers.moveend?.forEach((h) => h());
    expect(spy).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('moves the divider with the keyboard', async () => {
    globalThis.fetch = vi.fn(catalogResponse);
    render(<WaybackComparator />);
    const handle = await screen.findByRole('slider', { name: 'Swipe position' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle).toHaveAttribute('aria-valuenow', '52');
    fireEvent.keyDown(handle, { key: 'End' });
    expect(handle).toHaveAttribute('aria-valuenow', '100');
  });

  it('shows an error with retry when the catalog cannot be loaded', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 500 }));
    render(<WaybackComparator />);
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 500');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
