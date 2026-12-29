import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { loadEnv, resolveFromMonorepoRoot } from '../config/env.js';
import { ProviderRegistry } from '../providers/registry.js';
import { PublicCamerasProvider } from '../providers/cameras/cameras.provider.js';
import {
  loadExternalCameraCatalog,
  PUBLIC_LIVE_CAMERAS,
} from '../providers/cameras/catalog.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('Public cameras catalog & streaming SSRF-guarded media proxy (H4, H5, H9, H10, h2)', () => {
  it('ensures curated live cameras exclude frozen S1cam and declare official sourcePageUrl + HTTPS streamUrl (R1, H4)', () => {
    expect(PUBLIC_LIVE_CAMERAS).toHaveLength(4);
    expect(PUBLIC_LIVE_CAMERAS.some((c) => c.id.includes('s1cam'))).toBe(false);
    for (const cam of PUBLIC_LIVE_CAMERAS) {
      expect(cam.metadata.streamUrl).toMatch(/^https:\/\//);
      expect(cam.metadata.sourcePageUrl).toMatch(/^https:\/\//);
      expect(cam.metadata.simulated).toBe(false);
    }
  });

  it('resolves relative catalog paths against the monorepo root (h2) and skips malformed JSON entries', () => {
    expect(resolveFromMonorepoRoot('cameras.json')).toBe(
      path.resolve(resolveFromMonorepoRoot('.'), 'cameras.json'),
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openargos-cams-'));
    const catalogFile = path.join(tmpDir, 'cameras.json');
    fs.writeFileSync(
      catalogFile,
      JSON.stringify([
        {
          id: 'custom-harbor-1',
          name: 'Custom Harbor Cam',
          lon: -5.4,
          lat: 36.1,
          cameraType: 'maritime',
          operator: 'Open Port',
          streamFormat: 'snapshot',
          streamUrl: 'https://cams.example.org/harbor.jpg',
          sourcePageUrl: 'https://cams.example.org/',
          refreshSeconds: 15,
        },
        {
          id: '',
          name: 'Invalid Missing ID',
          lon: 999,
          lat: 0,
        },
      ]),
    );

    try {
      const warnings: string[] = [];
      const loaded = loadExternalCameraCatalog(catalogFile, (m) => warnings.push(m));
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.id).toBe('custom-harbor-1');
      expect(loaded[0]?.metadata.sourcePageUrl).toBe('https://cams.example.org/');
      expect(warnings.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('proxies snapshots with Last-Modified/X-Capture-Timestamp, enforces streaming cap, timeout, and SSRF guard', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const lastMod = 'Tue, 29 Dec 2026 17:20:07 GMT';

    const mockFetch = vi.fn(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url.includes('svg-trap')) {
          return new Response(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            {
              status: 200,
              headers: { 'Content-Type': 'image/svg+xml' },
            },
          );
        }
        if (url.includes('html-trap')) {
          return new Response('<html>not an image</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (url.includes('huge-stream')) {
          const bigStream = new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new Uint8Array(256));
            },
          });
          return new Response(bigStream, {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg' },
          });
        }
        if (url.includes('slow-cam')) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(init.signal?.reason ?? new Error('Timeout'));
            });
          });
        }
        return new Response(jpegBytes, {
          status: 200,
          headers: {
            'Content-Type': 'image/jpeg',
            'Last-Modified': lastMod,
          },
        });
      },
    );

    const makeCam = (id: string, streamUrl: string) => ({
      id,
      name: id,
      lon: -3.7,
      lat: 40.4,
      altitudeMeters: 600,
      metadata: {
        cameraId: id,
        city: 'Test',
        country: 'Test',
        cameraType: 'weather' as const,
        operator: 'Test',
        streamFormat: 'snapshot' as const,
        streamUrl,
        proxyMediaPath: `/api/layers/public-cameras/media/${id}`,
        refreshSeconds: 30,
        azimuthDeg: 0,
        fovDeg: 80,
        resolution: '1280x720',
        simulated: false,
      },
    });

    const cameras = new PublicCamerasProvider({
      extraLiveCameras: [
        makeCam('safe-cam', 'https://cams.example.org/safe.jpg'),
        makeCam('ssrf-cam', 'https://127.0.0.1/internal.jpg'),
        makeCam('html-cam', 'https://cams.example.org/html-trap'),
        makeCam('svg-cam', 'https://cams.example.org/svg-trap'),
        makeCam('huge-cam', 'https://cams.example.org/huge-stream'),
        makeCam('slow-cam', 'https://cams.example.org/slow-cam'),
      ],
    });

    const registry = new ProviderRegistry({ demoMode: false, logger: silentLogger });
    registry.register(cameras);
    await registry.startAll();

    const env = loadEnv({ NODE_ENV: 'test', DEMO_MODE: 'false' });
    const app = createApp(registry, env, {
      fetchFn: mockFetch as unknown as typeof fetch,
      mediaMaxBytes: 512,
      mediaTimeoutMs: 60,
      safeUrlOptions: {
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      },
    });

    // 1. Valid snapshot proxied with Last-Modified & X-Image-Updated and cached
    const res1 = await app.request('/api/layers/public-cameras/media/safe-cam');
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toBe('image/jpeg');
    expect(res1.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res1.headers.get('last-modified')).toBe(lastMod);
    expect(res1.headers.get('x-image-updated')).toBe('2026-12-29T17:20:07.000Z');

    const res2 = await app.request('/api/layers/public-cameras/media/safe-cam');
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-image-updated')).toBe('2026-12-29T17:20:07.000Z');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // 2. Private IP blocked with 403
    expect((await app.request('/api/layers/public-cameras/media/ssrf-cam')).status).toBe(
      403,
    );

    // 3. Non-image Content-Type and image/svg+xml rejected with 502 (m2)
    expect((await app.request('/api/layers/public-cameras/media/html-cam')).status).toBe(
      502,
    );
    expect((await app.request('/api/layers/public-cameras/media/svg-cam')).status).toBe(
      502,
    );

    // 4. Oversized streamed payload cut off with 502 (H10)
    expect((await app.request('/api/layers/public-cameras/media/huge-cam')).status).toBe(
      502,
    );

    // 5. Hung camera upstream aborts with 504 timeout (H5)
    expect((await app.request('/api/layers/public-cameras/media/slow-cam')).status).toBe(
      504,
    );

    // 6. Unknown camera ID returns 404
    expect(
      (await app.request('/api/layers/public-cameras/media/does-not-exist')).status,
    ).toBe(404);

    await registry.stopAll();
  });
});
