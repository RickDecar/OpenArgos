import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../app.js';
import { loadEnv, resolveMonorepoRoot } from '../config/env.js';
import { ProviderRegistry } from '../providers/registry.js';
import { PublicCamerasProvider } from '../providers/cameras/cameras.provider.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { verifyBearerToken } from '../observability/metrics.js';
import { createOsmSubmarineCablesProvider } from '../providers/infrastructure/osm-cables.provider.js';
import { TelemetryWsHub } from '../ws/hub.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

async function makeRegistry() {
  const registry = new ProviderRegistry({ demoMode: true, logger: silentLogger });
  registry.register(new PublicCamerasProvider());
  await registry.startAll();
  return registry;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Production hardening: rate limiting, metrics/diagnostics & deploy config (Hito 12.4)', () => {
  it('enforces per-IP rate limiting, returns 429 + Retry-After, exempts /api/health and /api/metrics, and resists X-Forwarded-For spoofing', async () => {
    const registry = await makeRegistry();
    let nowMs = 1_700_000_000_000;
    const env = loadEnv({
      NODE_ENV: 'test',
      DEMO_MODE: 'true',
      TRUST_PROXY: 'false',
      RATE_LIMIT_MAX: '2',
      RATE_LIMIT_WINDOW_MS: '60000',
    });
    const app = createApp(registry, env, { now: () => nowMs });

    try {
      const r1 = await app.request('/api/layers', {
        headers: { 'X-Forwarded-For': '1.1.1.1' },
      });
      expect(r1.status).toBe(200);
      expect(r1.headers.get('X-RateLimit-Limit')).toBe('2');
      expect(r1.headers.get('X-RateLimit-Remaining')).toBe('1');

      // Different spoofed X-Forwarded-For MUST NOT bypass rate limit when TRUST_PROXY=false
      const r2 = await app.request('/api/layers', {
        headers: { 'X-Forwarded-For': '2.2.2.2' },
      });
      expect(r2.status).toBe(200);
      expect(r2.headers.get('X-RateLimit-Remaining')).toBe('0');

      const r3 = await app.request('/api/layers', {
        headers: { 'X-Forwarded-For': '3.3.3.3' },
      });
      expect(r3.status).toBe(429);
      expect(Number(r3.headers.get('Retry-After'))).toBeGreaterThan(0);

      // Exempt routes still succeed
      expect((await app.request('/api/health')).status).toBe(200);
      expect((await app.request('/api/metrics')).status).toBe(200);

      // Window expiry restores quota
      nowMs += 61_000;
      expect((await app.request('/api/layers')).status).toBe(200);
    } finally {
      await registry.stopAll();
    }
  });

  it('uses rightmost X-Forwarded-For entry when TRUST_PROXY=true and enforces maxBuckets memory cap', async () => {
    const registry = await makeRegistry();
    const env = loadEnv({
      NODE_ENV: 'test',
      DEMO_MODE: 'true',
      TRUST_PROXY: 'true',
      RATE_LIMIT_MAX: '1',
      RATE_LIMIT_WINDOW_MS: '60000',
    });
    const app = createApp(registry, env);

    try {
      // Client spoofs leading IP "9.9.9.9", proxy appends real client "203.0.113.10"
      const a1 = await app.request('/api/layers', {
        headers: { 'X-Forwarded-For': '9.9.9.9, 203.0.113.10' },
      });
      expect(a1.status).toBe(200);

      // Same real client spoofing a different leading IP still hits the same bucket (429!)
      const a2 = await app.request('/api/layers', {
        headers: { 'X-Forwarded-For': '8.8.8.8, 203.0.113.10' },
      });
      expect(a2.status).toBe(429);

      // Genuine different client IP gets its own fresh bucket
      const b1 = await app.request('/api/layers', {
        headers: { 'X-Forwarded-For': '203.0.113.20' },
      });
      expect(b1.status).toBe(200);

      // Bounded bucket cap prevents IP-flood OOM
      const limiter = createRateLimiter({
        maxRequests: 5,
        windowMs: 60_000,
        trustProxy: true,
        maxBuckets: 3,
      });
      for (let i = 0; i < 10; i++) {
        const fakeReq = new Request('http://localhost/api/layers', {
          headers: { 'X-Forwarded-For': `198.51.100.${i + 1}` },
        });
        const fakeCtx = {
          req: {
            method: 'GET',
            path: '/api/layers',
            header: (name: string) => fakeReq.headers.get(name) ?? undefined,
          },
          env: {},
          header: () => {},
          json: () => new Response('', { status: 429 }),
        };
        await limiter.middleware(fakeCtx as never, async () => {});
      }
      expect(limiter.getStats().activeBuckets).toBeLessThanOrEqual(3);
    } finally {
      await registry.stopAll();
    }
  });

  it('serves Prometheus & JSON metrics without leaking secrets and enforces METRICS_ENABLED / METRICS_TOKEN', async () => {
    const registry = await makeRegistry();
    const secretToken = 'super-secret-metrics-token-123';
    const env = loadEnv({
      NODE_ENV: 'test',
      DEMO_MODE: 'true',
      METRICS_ENABLED: 'true',
      METRICS_TOKEN: secretToken,
      AISSTREAM_API_KEY: 'never-leak-ais-key',
    });
    const app = createApp(registry, env, { getWsClientCount: () => 4 });

    try {
      // Missing or wrong Bearer token -> 401
      expect((await app.request('/api/metrics')).status).toBe(401);
      expect(
        (
          await app.request('/api/metrics', {
            headers: { Authorization: 'Bearer wrong-token' },
          })
        ).status,
      ).toBe(401);

      // Valid Bearer token -> Prometheus text exposition (0.0.4)
      const promRes = await app.request('/api/metrics', {
        headers: { Authorization: `Bearer ${secretToken}` },
      });
      expect(promRes.status).toBe(200);
      expect(promRes.headers.get('Content-Type')).toContain('text/plain; version=0.0.4');
      expect(promRes.headers.get('Cache-Control')).toBe('no-store');
      const promText = await promRes.text();
      expect(promText).toContain('openargos_info{version="2.4.0"');
      expect(promText).toContain('openargos_ws_clients_connected 4');
      expect(promText).toContain('openargos_provider_entities{provider="public-cameras"');
      expect(promText).not.toContain(secretToken);
      expect(promText).not.toContain('never-leak-ais-key');

      // JSON diagnostics via ?format=json
      const jsonRes = await app.request('/api/metrics?format=json', {
        headers: { Authorization: `Bearer ${secretToken}` },
      });
      expect(jsonRes.status).toBe(200);
      const jsonBody = (await jsonRes.json()) as {
        version: string;
        websocket: { clientsConnected: number };
        providers: Array<{ id: string }>;
      };
      expect(jsonBody.version).toBe('2.4.0');
      expect(jsonBody.websocket.clientsConnected).toBe(4);
      expect(jsonBody.providers.some((p) => p.id === 'public-cameras')).toBe(true);

      // Constant-time helper check
      expect(verifyBearerToken(`Bearer ${secretToken}`, secretToken)).toBe(true);
      expect(verifyBearerToken('Bearer short', secretToken)).toBe(false);

      // METRICS_ENABLED=false -> 404
      const disabledApp = createApp(
        registry,
        loadEnv({ NODE_ENV: 'test', DEMO_MODE: 'true', METRICS_ENABLED: 'false' }),
      );
      expect((await disabledApp.request('/api/metrics')).status).toBe(404);
    } finally {
      await registry.stopAll();
    }
  });

  it('applies exponential backoff capped at 30 min on persistent non-429 Overpass errors (12.3 optional)', async () => {
    vi.useFakeTimers();
    let nowMs = Date.parse('2026-12-31T00:00:00.000Z');
    const fetchFn = vi.fn(async () => new Response('Server Error', { status: 500 }));
    const provider = createOsmSubmarineCablesProvider({
      fetchFn: fetchFn as unknown as typeof fetch,
      retryDelayMs: 1000,
      now: () => nowMs,
    });
    const liveCtx = { demoMode: false, logger: silentLogger };
    await provider.initialize?.(liveCtx);
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // 1st failure schedules 1000 ms retry
    nowMs += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // 2nd failure backs off to 2000 ms (NOT 1000 ms)
    nowMs += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    nowMs += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFn).toHaveBeenCalledTimes(3);

    await provider.dispose?.();
  });

  it('ships valid production TLS Caddyfile and docker-compose.prod.yml isolating internal services', () => {
    const root = resolveMonorepoRoot();
    const caddy = fs.readFileSync(path.join(root, 'deploy/Caddyfile'), 'utf8');
    const prodCompose = fs.readFileSync(
      path.join(root, 'docker-compose.prod.yml'),
      'utf8',
    );

    expect(caddy).toContain('Strict-Transport-Security');
    expect(caddy).toContain('Content-Security-Policy');
    expect(caddy).toContain('X-Content-Type-Options "nosniff"');
    const caddyDirectives = caddy
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    expect(caddyDirectives).toContain('handle /api/metrics*');
    expect(caddyDirectives).toContain('respond "Forbidden" 403');
    expect(caddyDirectives.indexOf('handle /api/metrics*')).toBeLessThan(
      caddyDirectives.indexOf('handle @backend'),
    );
    expect(caddy).toContain('reverse_proxy api:4000');
    expect(caddy).toContain('reverse_proxy web:8080');

    expect(prodCompose).toContain('caddy:2.9-alpine');
    expect(prodCompose).toContain("TRUST_PROXY: 'true'");
    expect(prodCompose).toContain(
      'CORS_ORIGIN: ${CORS_ORIGIN:-https://${OPENARGOS_SITE:-localhost}}',
    );
    expect(prodCompose).toContain('VITE_API_URL: /');
    expect(prodCompose).toContain('VITE_WS_URL: /ws');
    expect(prodCompose).toContain('openargos_internal');
  });

  it('enforces per-IP WebSocket connection cap (429) and per-socket message rate limiting (D1)', async () => {
    const registry = await makeRegistry();
    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const hub = new TelemetryWsHub(server, registry, {
      demoMode: true,
      allowedOrigins: ['*'],
      trustProxy: true,
      maxConnectionsPerIp: 2,
      maxMessagesPerWindow: 2,
      messageWindowMs: 60_000,
    });

    const openSocket = (xff: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          headers: { 'X-Forwarded-For': xff },
        });
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
      });

    try {
      const ws1 = await openSocket('1.1.1.1, 203.0.113.55');
      const ws2 = await openSocket('2.2.2.2, 203.0.113.55');
      expect(hub.getClientCount()).toBe(2);

      // 3rd connection from same rightmost proxy IP (even with spoofed leading IP) is rejected with 429
      const rejectedStatus = await new Promise<number>((resolve, reject) => {
        const ws3 = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          headers: { 'X-Forwarded-For': '3.3.3.3, 203.0.113.55' },
        });
        ws3.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws3.once('open', () => {
          ws3.close();
          reject(new Error('Expected 429 rejection'));
        });
      });
      expect(rejectedStatus).toBe(429);

      // Exceeding per-socket message limit returns RATE_LIMITED error frame
      const messages: Array<{ type: string; code?: string }> = [];
      ws1.on('message', (raw) => {
        messages.push(JSON.parse(raw.toString()) as { type: string; code?: string });
      });
      ws1.send(JSON.stringify({ type: 'ping', timestamp: 1 }));
      ws1.send(JSON.stringify({ type: 'ping', timestamp: 2 }));
      ws1.send(JSON.stringify({ type: 'ping', timestamp: 3 }));

      await vi.waitFor(() => {
        expect(
          messages.some((m) => m.type === 'error' && m.code === 'RATE_LIMITED'),
        ).toBe(true);
      });

      ws1.close();
      ws2.close();
    } finally {
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await registry.stopAll();
    }
  });
});
