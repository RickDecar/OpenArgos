import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeoEntityFeature, LayerDescriptor } from '@openargos/shared';
import { watchSelectedTrail } from '../services/selectedTrail';
import { trailOf, useWorkbenchStore } from '../store/useWorkbenchStore';

const LAYER = {
  id: 'sats',
  capabilities: { supportsTrails: true, supportsDetailFetch: true },
} as LayerDescriptor;

function satellite(timestamp: string): GeoEntityFeature {
  return {
    type: 'Feature',
    id: 'sat-1',
    geometry: { type: 'Point', coordinates: [0, 0] },
    properties: {
      id: 'sat-1',
      providerId: 'sats',
      category: 'space',
      label: 'Sat',
      timestamp,
      sourceAttribution: 'test',
      metadata: {},
    },
  };
}

const POINT = { lon: 1, lat: 2, timestamp: '2026-12-30T00:00:00.000Z' };

function detail() {
  const entity = satellite(POINT.timestamp);
  entity.properties.trail = [POINT];
  return Promise.resolve(new Response(JSON.stringify({ layerId: 'sats', entity })));
}

function publish(timestamp: string) {
  useWorkbenchStore.setState({
    layerData: {
      sats: { type: 'FeatureCollection', features: [satellite(timestamp)] },
    },
  });
}

describe('watchSelectedTrail', () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      layers: [LAYER],
      layerData: {},
      selectedRef: null,
      selectedTrail: null,
    });
  });

  it('fetches the track once per position update of the selection', async () => {
    const fetchFn = vi.fn(detail);
    const stop = watchSelectedTrail('http://api', fetchFn);
    publish('2026-12-30T00:00:00.000Z');
    expect(fetchFn).not.toHaveBeenCalled();

    useWorkbenchStore.getState().selectEntity({ layerId: 'sats', entityId: 'sat-1' });
    await vi.waitFor(() =>
      expect(useWorkbenchStore.getState().selectedTrail?.points).toEqual([POINT]),
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('http://api/api/layers/sats/entities/sat-1', {
      signal: expect.any(AbortSignal),
    });
    expect(
      trailOf(useWorkbenchStore.getState().selectedTrail, satellite(POINT.timestamp)),
    ).toEqual([POINT]);

    publish('2026-12-30T00:00:10.000Z');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    stop();
  });

  it('ignores a response that arrives after the selection was cleared', async () => {
    const stop = watchSelectedTrail('http://api', vi.fn(detail));
    publish(POINT.timestamp);
    useWorkbenchStore.getState().selectEntity({ layerId: 'sats', entityId: 'sat-1' });
    useWorkbenchStore.getState().selectEntity(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useWorkbenchStore.getState().selectedTrail).toBeNull();
    stop();
  });

  it('drops the track on deselect and fetches it again on reselect', async () => {
    const fetchFn = vi.fn(detail);
    const stop = watchSelectedTrail('http://api', fetchFn);
    const ref = { layerId: 'sats', entityId: 'sat-1' };
    publish(POINT.timestamp);
    useWorkbenchStore.getState().selectEntity(ref);
    await vi.waitFor(() =>
      expect(useWorkbenchStore.getState().selectedTrail).not.toBeNull(),
    );

    useWorkbenchStore.getState().selectEntity(null);
    expect(useWorkbenchStore.getState().selectedTrail).toBeNull();

    useWorkbenchStore.getState().selectEntity(ref);
    await vi.waitFor(() =>
      expect(useWorkbenchStore.getState().selectedTrail).not.toBeNull(),
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
    stop();
  });

  it('does not let a slow older answer replace a newer one, nor write after stop', async () => {
    const pending: Array<(res: Response) => void> = [];
    const fetchFn = vi.fn(
      () => new Promise<Response>((resolve) => pending.push(resolve)),
    );
    const answer = async (index: number, lon: number) => {
      const entity = satellite(POINT.timestamp);
      entity.properties.trail = [{ ...POINT, lon }];
      pending[index]!(new Response(JSON.stringify({ layerId: 'sats', entity })));
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    const stop = watchSelectedTrail('http://api', fetchFn);
    publish('2026-12-30T00:00:00.000Z');
    useWorkbenchStore.getState().selectEntity({ layerId: 'sats', entityId: 'sat-1' });
    publish('2026-12-30T00:00:10.000Z');

    await answer(1, 20);
    await answer(0, 10);
    expect(useWorkbenchStore.getState().selectedTrail?.points[0]?.lon).toBe(20);

    publish('2026-12-30T00:00:20.000Z');
    stop();
    await answer(2, 30);
    expect(useWorkbenchStore.getState().selectedTrail?.points[0]?.lon).toBe(20);
  });

  it('keeps working when the detail request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(() => Promise.resolve(new Response('', { status: 500 })));
    const stop = watchSelectedTrail('http://api', fetchFn);
    publish(POINT.timestamp);
    useWorkbenchStore.getState().selectEntity({ layerId: 'sats', entityId: 'sat-1' });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(useWorkbenchStore.getState().selectedTrail).toBeNull();
    warn.mockRestore();
    stop();
  });
});
