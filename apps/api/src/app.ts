import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  APP_USER_AGENT,
  boundingBoxSchema,
  geocodeQuerySchema,
  type BoundingBox,
  type EntityCollection,
  type FilterValues,
  type LayerFilterDefinition,
} from '@openargos/shared';
import { parseAllowedOrigins, type AppEnv } from './config/env.js';
import { TtlCache } from './cache/ttl-cache.js';
import { PublicCamerasProvider } from './providers/cameras/cameras.provider.js';
import type { ProviderRegistry } from './providers/registry.js';
import {
  assertSafePublicUrl,
  fetchPinnedHttpsMedia,
  PayloadTooLargeError,
  readLimitedResponseBody,
  UnsafeUrlError,
  UpstreamTimeoutError,
  type SafeUrlOptions,
} from './security/ssrf.js';
import { createGeocodeService, GeocodeBusyError } from './services/geocode.js';
import { createWaybackService } from './services/wayback.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import {
  buildJsonMetrics,
  renderPrometheusMetrics,
  verifyBearerToken,
} from './observability/metrics.js';

/** Optional runtime dependencies injectable into `createApp` for unit testing. */
export interface CreateAppOptions {
  fetchFn?: typeof fetch;
  safeUrlOptions?: SafeUrlOptions;
  mediaMaxBytes?: number;
  mediaTimeoutMs?: number;
  waybackFetchFn?: typeof fetch;
  geocodeFetchFn?: typeof fetch;
  getWsClientCount?: () => number;
  now?: () => number;
}

interface CachedMedia {
  body: Buffer;
  contentType: string;
  lastModified: string | null;
}

const DEFAULT_MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB cap for proxied camera snapshots
const DEFAULT_MEDIA_TIMEOUT_MS = 8_000;
/** Strict raster image allowlist (explicitly excludes image/svg+xml to prevent XSS on API origin). */
const ALLOWED_SNAPSHOT_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

function computeDataMode(
  requestedDemo: boolean,
  statuses: Array<'ok' | 'degraded' | 'offline' | 'demo'>,
): 'demo' | 'mixed' | 'live' {
  const demoCount = statuses.filter((s) => s === 'demo').length;
  const liveCount = statuses.filter((s) => s === 'ok' || s === 'degraded').length;
  if (demoCount > 0 && liveCount > 0) return 'mixed';
  if (requestedDemo || demoCount > 0) return 'demo';
  return 'live';
}

/**
 * Parses a comma-separated `west,south,east,north` WGS84 bounding box query string.
 * Rejects empty segments (e.g. `,,,`) and invalid coordinates; supports antimeridian wrap (`west > east`).
 */
export function parseBboxQuery(raw?: string): BoundingBox | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  const rawParts = raw.split(',').map((s) => s.trim());
  if (rawParts.length !== 4 || rawParts.some((s) => s === '')) {
    return 'invalid';
  }
  const parts = rawParts.map((s) => Number(s));
  if (parts.some((n) => !Number.isFinite(n))) {
    return 'invalid';
  }
  const parsed = boundingBoxSchema.safeParse(parts);
  return parsed.success ? parsed.data : 'invalid';
}

function extractQueryFilters(
  queryRecord: Record<string, string>,
  filterDefs: readonly LayerFilterDefinition[],
): FilterValues {
  const filters: FilterValues = {};
  for (const def of filterDefs) {
    const raw = queryRecord[def.id];
    if (raw === undefined || raw === '') continue;
    if (def.type === 'range') {
      const num = Number(raw);
      if (Number.isFinite(num)) {
        filters[def.id] = num;
      }
    } else if (def.type === 'boolean') {
      if (raw === 'true' || raw === '1') filters[def.id] = true;
      else if (raw === 'false' || raw === '0') filters[def.id] = false;
    } else {
      filters[def.id] = raw;
    }
  }
  return filters;
}

function buildMediaHeaders(
  contentType: string,
  refreshSeconds: number,
  lastModified: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': `public, max-age=${refreshSeconds}`,
  };
  if (lastModified) {
    headers['Last-Modified'] = lastModified;
    const ms = Date.parse(lastModified);
    if (!Number.isNaN(ms)) {
      headers['X-Image-Updated'] = new Date(ms).toISOString();
    }
  }
  return headers;
}

/**
 * Creates the Hono BFF HTTP application with CORS, TTL snapshot caching,
 * IP-pinned streaming SSRF-guarded camera snapshot proxying, strict input validation,
 * and provider error isolation.
 */
export function createApp(
  registry: ProviderRegistry,
  env: AppEnv,
  options: CreateAppOptions = {},
): Hono {
  const app = new Hono();
  const snapshotCache = new TtlCache<EntityCollection>(1000, 200);
  const wayback = createWaybackService({
    demoMode: env.DEMO_MODE,
    fetchFn: options.waybackFetchFn,
    onWarn: (message) => registry.getContext().logger.warn(message),
  });
  const geocoder = createGeocodeService({
    demoMode: env.DEMO_MODE,
    fetchFn: options.geocodeFetchFn,
  });
  const mediaCache = new TtlCache<CachedMedia>(30_000, 50);
  const allowedOrigins = parseAllowedOrigins(env.CORS_ORIGIN);
  const mediaMaxBytes = options.mediaMaxBytes ?? DEFAULT_MAX_MEDIA_BYTES;
  const mediaTimeoutMs = options.mediaTimeoutMs ?? DEFAULT_MEDIA_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const startedAtMs = now();
  const httpRequestsByClass: Record<'2xx' | '3xx' | '4xx' | '5xx', number> = {
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
  };
  const rateLimiter = createRateLimiter({
    maxRequests: env.RATE_LIMIT_MAX,
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    trustProxy: env.TRUST_PROXY,
    now,
  });

  app.onError((err, c) => {
    registry.getContext().logger.error('Unhandled HTTP error', {
      path: c.req.path,
      error: err.message,
    });
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.use(
    '/api/*',
    cors({
      origin: allowedOrigins,
      allowMethods: ['GET', 'OPTIONS'],
      exposeHeaders: [
        'Last-Modified',
        'X-Image-Updated',
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset',
        'Retry-After',
      ],
    }),
  );

  // HTTP telemetry counter & baseline security header for all API routes
  app.use('/api/*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
    const status = c.res.status;
    if (status >= 500) httpRequestsByClass['5xx'] += 1;
    else if (status >= 400) httpRequestsByClass['4xx'] += 1;
    else if (status >= 300) httpRequestsByClass['3xx'] += 1;
    else httpRequestsByClass['2xx'] += 1;
  });

  app.use('/api/*', rateLimiter.middleware);

  app.get('/api/metrics', async (c) => {
    if (!env.METRICS_ENABLED) {
      return c.json({ error: 'Metrics endpoint is disabled' }, 404);
    }
    const expectedToken = env.METRICS_TOKEN?.trim();
    if (
      expectedToken &&
      !verifyBearerToken(c.req.header('authorization'), expectedToken)
    ) {
      c.header('WWW-Authenticate', 'Bearer realm="openargos-metrics"');
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const layers = await registry.listDescriptors();
    const dataMode = computeDataMode(
      env.DEMO_MODE,
      layers.map((l) => l.health.status),
    );
    const rl = rateLimiter.getStats();
    const metricsInput = {
      startedAtMs,
      nowMs: now(),
      demoMode: dataMode !== 'live',
      dataMode,
      httpRequestsByClass,
      rateLimitedTotal: rl.rateLimitedTotal,
      rateLimitActiveBuckets: rl.activeBuckets,
      wsClientsConnected: options.getWsClientCount?.() ?? 0,
      snapshotCacheEntries: snapshotCache.size,
      mediaCacheEntries: mediaCache.size,
      layers,
    };

    c.header('Cache-Control', 'no-store');
    const accept = c.req.header('accept') ?? '';
    if (c.req.query('format') === 'json' || accept.includes('application/json')) {
      return c.json(buildJsonMetrics(metricsInput));
    }
    return c.text(renderPrometheusMetrics(metricsInput), 200, {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
    });
  });

  app.get('/api/wayback/releases', async (c) => c.json(await wayback.getCatalog()));

  app.get('/api/geocode', async (c) => {
    const query = geocodeQuerySchema.safeParse(c.req.query('q'));
    if (!query.success) {
      return c.json({ error: 'Invalid q parameter. Expected 2 to 120 characters.' }, 400);
    }
    try {
      return c.json(await geocoder.search(query.data));
    } catch (err) {
      if (err instanceof GeocodeBusyError) {
        return c.json({ error: err.message }, 429);
      }
      // The query itself is not logged: it may describe what someone is investigating.
      registry.getContext().logger.warn('Geocoder request failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      return c.json({ error: 'Geocoder unavailable' }, timedOut ? 504 : 502);
    }
  });

  app.get('/api/health', async (c) => {
    const layers = await registry.listDescriptors();
    const dataMode = computeDataMode(
      env.DEMO_MODE,
      layers.map((l) => l.health.status),
    );
    const effectiveDemoMode = dataMode !== 'live';
    return c.json({
      status: 'ok',
      service: 'openargos-api',
      demoMode: effectiveDemoMode,
      dataMode,
      timestamp: new Date().toISOString(),
      providers: layers.map((l) => ({
        id: l.id,
        status: l.health.status,
        entityCount: l.health.entityCount,
        message: l.health.message,
      })),
    });
  });

  app.get('/api/layers', async (c) => {
    const layers = await registry.listDescriptors();
    const dataMode = computeDataMode(
      env.DEMO_MODE,
      layers.map((l) => l.health.status),
    );
    const effectiveDemoMode = dataMode !== 'live';
    return c.json({
      demoMode: effectiveDemoMode,
      dataMode,
      layers,
    });
  });

  app.get('/api/layers/:layerId/snapshot', async (c) => {
    const layerId = c.req.param('layerId');
    const provider = registry.get(layerId);
    if (!provider) {
      return c.json({ error: `Unknown layer: ${layerId}` }, 404);
    }

    const bboxRaw = c.req.query('bbox');
    const bbox = parseBboxQuery(bboxRaw);
    if (bbox === 'invalid') {
      return c.json(
        { error: 'Invalid bbox parameter. Expected west,south,east,north in WGS84.' },
        400,
      );
    }

    const limitParam = c.req.query('limit');
    const limit = limitParam !== undefined ? Number(limitParam) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      return c.json({ error: 'Invalid limit parameter.' }, 400);
    }

    const filters = extractQueryFilters(c.req.query(), provider.filters);
    const cacheKey = JSON.stringify({ layerId, bbox, limit, filters });

    try {
      let snapshot = snapshotCache.get(cacheKey);
      if (!snapshot) {
        snapshot = await provider.fetchSnapshot(
          { bbox, limit, filters },
          registry.getContext(),
        );
        snapshotCache.set(cacheKey, snapshot);
      }

      const health = await provider.healthCheck();
      return c.json({
        layerId,
        demoMode: env.DEMO_MODE || health.status === 'demo',
        timestamp: new Date().toISOString(),
        data: snapshot,
      });
    } catch (err) {
      registry.getContext().logger.error('Snapshot fetch failed', {
        layerId,
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: `Upstream provider error for layer ${layerId}` }, 502);
    }
  });

  app.get('/api/layers/:layerId/entities/:entityId', async (c) => {
    const layerId = c.req.param('layerId');
    const entityId = c.req.param('entityId');
    const provider = registry.get(layerId);
    if (!provider) {
      return c.json({ error: `Unknown layer: ${layerId}` }, 404);
    }
    if (!provider.fetchEntityDetail) {
      return c.json({ error: `Layer ${layerId} does not support entity detail.` }, 400);
    }

    try {
      const entity = await provider.fetchEntityDetail(entityId, registry.getContext());
      if (!entity) {
        return c.json({ error: `Entity ${entityId} not found in ${layerId}` }, 404);
      }
      return c.json({ layerId, entity });
    } catch (err) {
      registry.getContext().logger.error('Entity detail fetch failed', {
        layerId,
        entityId,
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: `Upstream provider error for layer ${layerId}` }, 502);
    }
  });

  /**
   * IP-pinned, streaming-capped, SSRF-guarded snapshot media proxy strictly keyed by camera ID.
   * Never accepts arbitrary user-supplied URLs; forwards authentic `Last-Modified` / `X-Capture-Timestamp`.
   */
  app.get('/api/layers/public-cameras/media/:cameraId', async (c) => {
    const cameraId = c.req.param('cameraId');
    const provider = registry.get('public-cameras');
    if (!(provider instanceof PublicCamerasProvider)) {
      return c.json({ error: 'Public cameras provider not registered' }, 404);
    }

    const cam = provider.getCameraNode(cameraId);
    if (!cam) {
      return c.json({ error: `Camera not found: ${cameraId}` }, 404);
    }

    if (cam.metadata.streamFormat !== 'snapshot' || !cam.metadata.streamUrl) {
      return c.json(
        { error: `Camera ${cameraId} does not expose a proxied snapshot stream` },
        400,
      );
    }

    const cached = mediaCache.get(cameraId);
    if (cached) {
      return new Response(new Uint8Array(cached.body), {
        status: 200,
        headers: buildMediaHeaders(
          cached.contentType,
          cam.metadata.refreshSeconds,
          cached.lastModified,
        ),
      });
    }

    try {
      let status: number;
      let contentType: string;
      let lastModified: string | null;
      let body: Buffer;

      if (options.fetchFn) {
        const pinned = await assertSafePublicUrl(cam.metadata.streamUrl, {
          allowHttp: false,
          ...options.safeUrlOptions,
        });
        const upstream = await options.fetchFn(pinned.url.toString(), {
          headers: { Accept: 'image/*', 'User-Agent': APP_USER_AGENT },
          redirect: 'error',
          signal: AbortSignal.timeout(mediaTimeoutMs),
        });
        status = upstream.status;
        contentType =
          (upstream.headers.get('content-type') ?? '')
            .split(';')[0]
            ?.trim()
            .toLowerCase() ?? '';
        lastModified = upstream.headers.get('last-modified');
        if (status >= 200 && status < 300) {
          body = await readLimitedResponseBody(upstream, mediaMaxBytes);
        } else {
          body = Buffer.alloc(0);
        }
      } else {
        const pinnedRes = await fetchPinnedHttpsMedia(cam.metadata.streamUrl, {
          maxBytes: mediaMaxBytes,
          timeoutMs: mediaTimeoutMs,
          ...options.safeUrlOptions,
        });
        status = pinnedRes.status;
        contentType = pinnedRes.contentType;
        lastModified = pinnedRes.lastModified;
        body = pinnedRes.body;
      }

      if (status < 200 || status >= 300) {
        return c.json({ error: `Camera upstream returned HTTP ${status}` }, 502);
      }

      if (!contentType || !ALLOWED_SNAPSHOT_CONTENT_TYPES.has(contentType)) {
        return c.json(
          { error: `Unsupported or unsafe image content-type: ${contentType || 'none'}` },
          502,
        );
      }

      mediaCache.set(
        cameraId,
        { body, contentType, lastModified },
        cam.metadata.refreshSeconds * 1000,
      );

      return new Response(new Uint8Array(body), {
        status: 200,
        headers: buildMediaHeaders(
          contentType,
          cam.metadata.refreshSeconds,
          lastModified,
        ),
      });
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        registry.getContext().logger.warn('SSRF guard blocked camera media URL', {
          cameraId,
          error: err.message,
        });
        return c.json({ error: err.message }, 403);
      }
      if (err instanceof PayloadTooLargeError) {
        return c.json({ error: err.message }, 502);
      }
      if (
        err instanceof UpstreamTimeoutError ||
        (err instanceof Error && err.name === 'TimeoutError')
      ) {
        return c.json({ error: 'Camera upstream request timed out' }, 504);
      }

      registry.getContext().logger.error('Camera media proxy fetch failed', {
        cameraId,
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: 'Failed to fetch camera snapshot from upstream' }, 502);
    }
  });

  return app;
}
