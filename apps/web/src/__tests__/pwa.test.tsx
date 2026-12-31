import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { resolveApiBaseUrl, resolveWsBaseUrl } from '../services/apiConfig';
import { registerServiceWorker, useOnlineStatus } from '../pwa/registerSw';

function OnlineProbe() {
  const online = useOnlineStatus();
  return <span data-testid="online-state">{online ? 'online' : 'offline'}</span>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PWA manifest, service worker isolation, same-origin API config & offline status (Hito 12.4)', () => {
  it('ships valid manifest.webmanifest, real PNG icons, and an API/WS-safe service worker', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    const manifestRaw = fs.readFileSync(
      path.join(publicDir, 'manifest.webmanifest'),
      'utf8',
    );
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      short_name: string;
      start_url: string;
      display: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.short_name).toBe('OpenArgos');
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512')).toBe(true);

    // Verify both referenced PNG icons exist and carry valid PNG magic bytes
    for (const iconPath of ['icons/icon-192.png', 'icons/icon-512.png']) {
      const buf = fs.readFileSync(path.join(publicDir, iconPath));
      expect(buf.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
    }

    // Verify sw.js strictly excludes /api/, /ws, non-GET, and cross-origin requests
    const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
    expect(sw).toContain("req.method !== 'GET'");
    expect(sw).toContain('url.origin !== self.location.origin');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("url.pathname === '/ws'");
  });

  it('supports same-origin reverse-proxy routing via VITE_API_URL=/ and VITE_WS_URL=/ws', () => {
    expect(resolveApiBaseUrl('/')).toBe('');
    expect(resolveApiBaseUrl('https://api.example.com/')).toBe('https://api.example.com');
    expect(resolveWsBaseUrl('/ws')).toMatch(/^wss?:\/\/.+\/ws$/);
    expect(resolveWsBaseUrl('wss://api.example.com/ws')).toBe('wss://api.example.com/ws');
  });

  it('tracks browser online/offline transitions cleanly and registers SW only in production', () => {
    render(<OnlineProbe />);
    expect(screen.getByTestId('online-state')).toHaveTextContent('online');

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByTestId('online-state')).toHaveTextContent('offline');

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByTestId('online-state')).toHaveTextContent('online');

    const register = vi.fn().mockResolvedValue({});
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register },
    });

    // Dev mode does not register SW
    registerServiceWorker(false);
    window.dispatchEvent(new Event('load'));
    expect(register).not.toHaveBeenCalled();

    // Production mode registers /sw.js cleanly
    registerServiceWorker(true);
    window.dispatchEvent(new Event('load'));
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('executes sw.js handlers: never caches /api or /ws, uses network-first for index.html, and purges old caches (D4)', async () => {
    const swCode = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
    const listeners = new Map<string, (event: unknown) => void>();
    const store = new Map<string, Map<string, Response>>();
    store.set('openargos-shell-v2.3.0', new Map());

    const mockCaches = {
      open: vi.fn(async (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const bucket = store.get(name)!;
        return {
          addAll: vi.fn(async () => {}),
          put: vi.fn(async (key: string | Request, res: Response) => {
            bucket.set(typeof key === 'string' ? key : key.url, res);
          }),
        };
      }),
      keys: vi.fn(async () => Array.from(store.keys())),
      delete: vi.fn(async (name: string) => store.delete(name)),
      match: vi.fn(async (key: string | Request) => {
        const k = typeof key === 'string' ? key : key.url;
        for (const bucket of store.values()) {
          const hit = bucket.get(k);
          if (hit) return hit;
        }
        return undefined;
      }),
    };

    const mockSelf = {
      location: { origin: 'https://osint.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.set(type, fn);
      },
      skipWaiting: vi.fn(async () => {}),
      clients: { claim: vi.fn(async () => {}) },
    };

    const mockFetch = vi.fn(async (req: Request) => {
      if (req.url.endsWith('/offline-nav')) throw new Error('Network offline');
      return new Response('<html>fresh-v2.4.0</html>', { status: 200 });
    });

    const runner = new Function('self', 'caches', 'fetch', 'Response', swCode) as (
      s: unknown,
      c: unknown,
      f: unknown,
      r: unknown,
    ) => void;
    runner(mockSelf, mockCaches, mockFetch, Response);

    // 1. Activate deletes old cache openargos-shell-v2.3.0
    const activatePromises: Promise<unknown>[] = [];
    listeners.get('activate')?.({
      waitUntil: (p: Promise<unknown>) => activatePromises.push(p),
    });
    await Promise.all(activatePromises);
    expect(store.has('openargos-shell-v2.3.0')).toBe(false);

    // 2. /api/*, /ws, and cross-origin requests MUST NOT be intercepted (respondWith never called)
    for (const bypassUrl of [
      'https://osint.example.com/api/layers',
      'https://osint.example.com/ws',
      'https://tiles.openfreemap.org/planet',
    ]) {
      const respondWith = vi.fn();
      listeners.get('fetch')?.({
        request: { method: 'GET', url: bypassUrl, mode: 'cors' },
        respondWith,
      });
      expect(respondWith).not.toHaveBeenCalled();
    }

    // 3. Navigation uses network-first (fresh HTML returned, never trapped in old shell)
    let navPromise: Promise<Response> | null = null;
    listeners.get('fetch')?.({
      request: { method: 'GET', url: 'https://osint.example.com/', mode: 'navigate' },
      respondWith: (p: Promise<Response>) => {
        navPromise = p;
      },
    });
    expect(navPromise).not.toBeNull();
    const fresh = await navPromise!;
    expect(await fresh.text()).toBe('<html>fresh-v2.4.0</html>');
  });
});
