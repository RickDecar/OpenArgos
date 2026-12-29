import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WaybackComparator } from '../features/wayback/WaybackComparator';

const maps = vi.hoisted(() => ({
  created: [] as Array<{ setTiles: ReturnType<typeof vi.fn>; removed: boolean }>,
}));

vi.mock('maplibre-gl', () => {
  class MockMap {
    state = { setTiles: vi.fn(), removed: false };
    constructor() {
      maps.created.push(this.state);
    }
    on() {}
    getSource() {
      return { setTiles: this.state.setTiles };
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

  it('shows an error with retry when the catalog cannot be loaded', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 500 }));
    render(<WaybackComparator />);
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 500');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
