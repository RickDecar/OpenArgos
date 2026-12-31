import crypto from 'node:crypto';
import { APP_VERSION, type LayerDescriptor } from '@openargos/shared';

export interface MetricsSnapshotInput {
  startedAtMs: number;
  nowMs: number;
  demoMode: boolean;
  dataMode: 'demo' | 'mixed' | 'live';
  httpRequestsByClass: Record<'2xx' | '3xx' | '4xx' | '5xx', number>;
  rateLimitedTotal: number;
  rateLimitActiveBuckets: number;
  wsClientsConnected: number;
  snapshotCacheEntries: number;
  mediaCacheEntries: number;
  layers: readonly LayerDescriptor[];
}

export interface JsonMetricsPayload {
  service: string;
  version: string;
  timestamp: string;
  uptimeSeconds: number;
  demoMode: boolean;
  dataMode: 'demo' | 'mixed' | 'live';
  http: {
    requestsByClass: Record<'2xx' | '3xx' | '4xx' | '5xx', number>;
    rateLimitedTotal: number;
    rateLimitActiveBuckets: number;
  };
  websocket: {
    clientsConnected: number;
  };
  caches: {
    snapshotEntries: number;
    mediaEntries: number;
  };
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  providers: Array<{
    id: string;
    category: string;
    status: LayerDescriptor['health']['status'];
    entityCount: number;
  }>;
}

const ALL_STATUSES: readonly LayerDescriptor['health']['status'][] = [
  'ok',
  'degraded',
  'offline',
  'demo',
];

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

/** Constant-time Bearer token verification via SHA-256 digest comparison. */
export function verifyBearerToken(
  authorizationHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authorizationHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match?.[1]) return false;
  const providedDigest = crypto.createHash('sha256').update(match[1]).digest();
  const expectedDigest = crypto.createHash('sha256').update(expectedToken).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

/** Builds structured JSON diagnostics payload (zero secrets, zero PII). */
export function buildJsonMetrics(input: MetricsSnapshotInput): JsonMetricsPayload {
  const mem = process.memoryUsage();
  const uptimeSeconds = Math.max(0, Math.floor((input.nowMs - input.startedAtMs) / 1000));
  return {
    service: 'openargos-api',
    version: APP_VERSION,
    timestamp: new Date(input.nowMs).toISOString(),
    uptimeSeconds,
    demoMode: input.demoMode,
    dataMode: input.dataMode,
    http: {
      requestsByClass: { ...input.httpRequestsByClass },
      rateLimitedTotal: input.rateLimitedTotal,
      rateLimitActiveBuckets: input.rateLimitActiveBuckets,
    },
    websocket: {
      clientsConnected: input.wsClientsConnected,
    },
    caches: {
      snapshotEntries: input.snapshotCacheEntries,
      mediaEntries: input.mediaCacheEntries,
    },
    memory: {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
    },
    providers: input.layers.map((l) => ({
      id: l.id,
      category: l.category,
      status: l.health.status,
      entityCount: l.health.entityCount,
    })),
  };
}

/** Renders Prometheus text exposition format (version 0.0.4) with zero external deps. */
export function renderPrometheusMetrics(input: MetricsSnapshotInput): string {
  const data = buildJsonMetrics(input);
  const lines: string[] = [
    '# HELP openargos_info OpenArgos BFF build and mode metadata.',
    '# TYPE openargos_info gauge',
    `openargos_info{version="${escapePromLabel(data.version)}",data_mode="${data.dataMode}"} 1`,
    '# HELP openargos_uptime_seconds Process uptime in seconds.',
    '# TYPE openargos_uptime_seconds gauge',
    `openargos_uptime_seconds ${data.uptimeSeconds}`,
    '# HELP openargos_http_requests_total Total HTTP API requests by status class.',
    '# TYPE openargos_http_requests_total counter',
    ...(['2xx', '3xx', '4xx', '5xx'] as const).map(
      (cls) =>
        `openargos_http_requests_total{status_class="${cls}"} ${data.http.requestsByClass[cls]}`,
    ),
    '# HELP openargos_http_rate_limited_total Total HTTP requests rejected with 429.',
    '# TYPE openargos_http_rate_limited_total counter',
    `openargos_http_rate_limited_total ${data.http.rateLimitedTotal}`,
    '# HELP openargos_rate_limit_active_buckets Active per-IP rate-limit buckets in memory.',
    '# TYPE openargos_rate_limit_active_buckets gauge',
    `openargos_rate_limit_active_buckets ${data.http.rateLimitActiveBuckets}`,
    '# HELP openargos_ws_clients_connected Currently connected WebSocket clients.',
    '# TYPE openargos_ws_clients_connected gauge',
    `openargos_ws_clients_connected ${data.websocket.clientsConnected}`,
    '# HELP openargos_cache_entries Active entries stored in BFF TTL caches.',
    '# TYPE openargos_cache_entries gauge',
    `openargos_cache_entries{cache="snapshot"} ${data.caches.snapshotEntries}`,
    `openargos_cache_entries{cache="media"} ${data.caches.mediaEntries}`,
    '# HELP openargos_process_memory_rss_bytes Resident set size memory in bytes.',
    '# TYPE openargos_process_memory_rss_bytes gauge',
    `openargos_process_memory_rss_bytes ${data.memory.rssBytes}`,
    '# HELP openargos_process_heap_used_bytes V8 heap used in bytes.',
    '# TYPE openargos_process_heap_used_bytes gauge',
    `openargos_process_heap_used_bytes ${data.memory.heapUsedBytes}`,
    '# HELP openargos_provider_entities Tracked entities per OSINT layer provider.',
    '# TYPE openargos_provider_entities gauge',
    ...data.providers.map(
      (p) =>
        `openargos_provider_entities{provider="${escapePromLabel(p.id)}",category="${escapePromLabel(p.category)}"} ${p.entityCount}`,
    ),
    '# HELP openargos_provider_status Provider health status (1 for active status).',
    '# TYPE openargos_provider_status gauge',
    ...data.providers.flatMap((p) =>
      ALL_STATUSES.map(
        (st) =>
          `openargos_provider_status{provider="${escapePromLabel(p.id)}",status="${st}"} ${p.status === st ? 1 : 0}`,
      ),
    ),
    '',
  ];
  return lines.join('\n');
}
