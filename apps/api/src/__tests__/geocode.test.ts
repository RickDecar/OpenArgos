import { APP_USER_AGENT } from '@openargos/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createGeocodeService,
  GeocodeBusyError,
  parseNominatimPayload,
} from '../services/geocode.js';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { ProviderRegistry } from '../providers/registry.js';

const PAYLOAD = [
  { display_name: 'Madrid, España', lat: '40.4167', lon: '-3.7036' },
  { display_name: 'Broken', lat: 'x', lon: '1' },
  { display_name: 'Out of range', lat: '200', lon: '1' },
];
const ok = () => Promise.resolve(new Response(JSON.stringify(PAYLOAD)));
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const app = (demo: boolean, fetchFn: typeof fetch) =>
  createApp(
    new ProviderRegistry({ demoMode: demo, logger }),
    loadEnv({ DEMO_MODE: String(demo) }),
    {
      geocodeFetchFn: fetchFn,
    },
  );

describe('geocoder', () => {
  it('keeps only valid Nominatim entries', () => {
    expect(parseNominatimPayload(PAYLOAD)).toEqual([
      { label: 'Madrid, España', lat: 40.4167, lon: -3.7036 },
    ]);
    expect(() => parseNominatimPayload({ error: 1 })).toThrow();
  });

  it('calls the fixed host with an identifying agent and caches the answer', async () => {
    const fetchFn = vi.fn((_url: unknown, _init?: RequestInit) => ok());
    const service = createGeocodeService({ demoMode: false, fetchFn, minIntervalMs: 0 });
    const res = await service.search('Madrid&format=xml');
    await service.search('  MADRID&format=xml ');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchFn.mock.calls[0]?.[0]));
    expect(url.host).toBe('nominatim.openstreetmap.org');
    expect(url.searchParams.get('q')).toBe('madrid&format=xml');
    expect(url.searchParams.get('format')).toBe('jsonv2');
    expect(fetchFn.mock.calls[0]?.[1]?.headers).toMatchObject({
      'User-Agent': APP_USER_AGENT,
    });
    expect(res.attribution).toContain('OpenStreetMap');
  });

  it('spaces upstream requests and refuses an overlong queue', async () => {
    vi.useFakeTimers();
    try {
      const starts: number[] = [];
      const fetchFn = vi.fn(() => {
        starts.push(Date.now());
        return ok();
      });
      const service = createGeocodeService({ demoMode: false, fetchFn });
      const pending = ['aa', 'bb', 'cc', 'dd'].map((q) => service.search(q));
      await expect(service.search('ee')).rejects.toBeInstanceOf(GeocodeBusyError);
      await vi.advanceTimersByTimeAsync(5000);
      await Promise.all(pending);
      expect(starts.slice(1).map((t, i) => t - starts[i]!)).toEqual([1000, 1000, 1000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers from the offline catalog in DEMO_MODE', async () => {
    const fetchFn = vi.fn();
    const res = await app(true, fetchFn).request('/api/geocode?q=lond');
    expect(await res.json()).toMatchObject({
      source: 'demo',
      results: [{ label: 'London, United Kingdom' }],
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('validates the query and maps upstream failures', async () => {
    const failing = app(false, () => Promise.resolve(new Response('', { status: 500 })));
    expect((await failing.request('/api/geocode')).status).toBe(400);
    expect((await failing.request('/api/geocode?q=a')).status).toBe(400);
    expect((await failing.request(`/api/geocode?q=${'a'.repeat(121)}`)).status).toBe(400);
    expect((await failing.request('/api/geocode?q=madrid')).status).toBe(502);
    const slow = app(false, () =>
      Promise.reject(new DOMException('slow', 'TimeoutError')),
    );
    expect((await slow.request('/api/geocode?q=madrid')).status).toBe(504);
  });
});
