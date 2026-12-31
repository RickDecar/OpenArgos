import type { Context, MiddlewareHandler } from 'hono';

export interface RateLimitOptions {
  /** Maximum requests allowed per IP per window (`0` disables rate limiting). */
  maxRequests: number;
  /** Window duration in milliseconds. */
  windowMs: number;
  /**
   * Only when `true` (behind a trusted single reverse proxy like Caddy) reads the
   * rightmost IP appended to `X-Forwarded-For` / `X-Real-IP`. Defaults to `false`
   * so untrusted clients cannot spoof headers to bypass rate limits.
   */
  trustProxy: boolean;
  /** Hard cap on tracked IP buckets to prevent memory-exhaustion DoS. */
  maxBuckets?: number;
  /** Paths exempted from rate limiting (e.g. health checks and metrics scrapes). */
  exemptPaths?: readonly string[];
  /** Custom clock for deterministic unit tests. */
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

export interface RateLimiterHandle {
  middleware: MiddlewareHandler;
  getStats: () => { activeBuckets: number; rateLimitedTotal: number };
  reset: () => void;
}

const DEFAULT_MAX_BUCKETS = 10_000;
const DEFAULT_EXEMPT_PATHS = ['/api/health', '/api/metrics'] as const;

/** Extracts client IP safely, ignoring proxy headers unless `trustProxy` is explicitly enabled. */
export function resolveClientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const parts = xff
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      // Rightmost entry is appended by the trusted reverse proxy (immune to client-prepended spoofed IPs)
      const proxySeen = parts[parts.length - 1];
      if (proxySeen) return proxySeen.slice(0, 64);
    }
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) return realIp.slice(0, 64);
  }

  const incoming = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming;
  const remote = incoming?.socket?.remoteAddress?.trim();
  return remote ? remote.slice(0, 64) : 'direct';
}

/**
 * Bounded fixed-window per-IP rate limiter middleware for the OpenArgos BFF.
 * Protects public deployments against abuse while remaining immune to IP-flood OOM.
 */
export function createRateLimiter(options: RateLimitOptions): RateLimiterHandle {
  const maxRequests = options.maxRequests;
  const windowMs = options.windowMs;
  const trustProxy = options.trustProxy;
  const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;
  const exempt = new Set(options.exemptPaths ?? DEFAULT_EXEMPT_PATHS);
  const now = options.now ?? (() => Date.now());

  const buckets = new Map<string, Bucket>();
  let rateLimitedTotal = 0;

  function pruneExpired(currentMs: number): void {
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAtMs <= currentMs) {
        buckets.delete(key);
      }
    }
  }

  const middleware: MiddlewareHandler = async (c, next) => {
    if (maxRequests <= 0 || c.req.method === 'OPTIONS' || exempt.has(c.req.path)) {
      await next();
      return;
    }

    const currentMs = now();
    const ip = resolveClientIp(c, trustProxy);
    let bucket = buckets.get(ip);

    if (!bucket || bucket.resetAtMs <= currentMs) {
      if (!bucket && buckets.size >= maxBuckets) {
        pruneExpired(currentMs);
        while (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      bucket = { count: 0, resetAtMs: currentMs + windowMs };
      buckets.set(ip, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    const resetSec = Math.ceil(bucket.resetAtMs / 1000);

    c.header('X-RateLimit-Limit', String(maxRequests));
    c.header('X-RateLimit-Remaining', String(remaining));
    c.header('X-RateLimit-Reset', String(resetSec));

    if (bucket.count > maxRequests) {
      rateLimitedTotal += 1;
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAtMs - currentMs) / 1000));
      c.header('Retry-After', String(retryAfterSec));
      return c.json(
        {
          error: 'Too many requests. Please slow down and retry shortly.',
          retryAfterSeconds: retryAfterSec,
        },
        429,
      );
    }

    await next();
  };

  return {
    middleware,
    getStats: () => ({
      activeBuckets: buckets.size,
      rateLimitedTotal,
    }),
    reset: () => {
      buckets.clear();
      rateLimitedTotal = 0;
    },
  };
}
