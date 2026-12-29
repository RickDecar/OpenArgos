import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  boundingBoxSchema,
  type BoundingBox,
  type EntityCollection,
  type FilterValues,
  type LayerFilterDefinition,
} from '@openargos/shared';
import { parseAllowedOrigins, type AppEnv } from './config/env.js';
import { TtlCache } from './cache/ttl-cache.js';
import type { ProviderRegistry } from './providers/registry.js';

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

/**
 * Creates the Hono BFF HTTP application with CORS, TTL snapshot caching,
 * strict input validation, and provider error isolation.
 */
export function createApp(registry: ProviderRegistry, env: AppEnv): Hono {
  const app = new Hono();
  const snapshotCache = new TtlCache<EntityCollection>(1000, 200);
  const allowedOrigins = parseAllowedOrigins(env.CORS_ORIGIN);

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
    }),
  );

  app.get('/api/health', async (c) => {
    const layers = await registry.listDescriptors();
    const effectiveDemoMode =
      env.DEMO_MODE || layers.some((l) => l.health.status === 'demo');
    return c.json({
      status: 'ok',
      service: 'openargos-api',
      demoMode: effectiveDemoMode,
      timestamp: new Date().toISOString(),
      providers: layers.map((l) => ({
        id: l.id,
        status: l.health.status,
        entityCount: l.health.entityCount,
      })),
    });
  });

  app.get('/api/layers', async (c) => {
    const layers = await registry.listDescriptors();
    const effectiveDemoMode =
      env.DEMO_MODE || layers.some((l) => l.health.status === 'demo');
    return c.json({
      demoMode: effectiveDemoMode,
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

  return app;
}
