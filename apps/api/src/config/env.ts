import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { boundingBoxSchema, type BoundingBox } from '@openargos/shared';

const strictBooleanSchema = z.preprocess(
  (val) => {
    if (val === undefined || val === '') return undefined;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') return true;
      if (normalized === 'false' || normalized === '0') return false;
    }
    return val;
  },
  z.boolean({
    invalid_type_error: 'Expected boolean string ("true", "false", "1", or "0")',
  }),
);

const optionalBboxEnvSchema = z
  .string()
  .optional()
  .transform((raw): BoundingBox | undefined => {
    if (!raw || raw.trim() === '') return undefined;
    const parts = raw.split(',').map((s) => s.trim());
    if (parts.length !== 4 || parts.some((s) => s === '')) {
      throw new Error(
        'Expected 4 comma-separated WGS84 coordinates (west,south,east,north)',
      );
    }
    const nums = parts.map(Number);
    return boundingBoxSchema.parse(nums);
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DEMO_MODE: strictBooleanSchema.default(true),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173,http://127.0.0.1:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // Milestone 2 live public OSINT feed configuration (all optional when DEMO_MODE=true)
  ADSB_SOURCE: z.enum(['auto', 'opensky', 'adsblol']).default('auto'),
  ADSB_DEFAULT_BBOX: optionalBboxEnvSchema,
  OPENSKY_CLIENT_ID: z.string().optional(),
  OPENSKY_CLIENT_SECRET: z.string().optional(),
  AISSTREAM_API_KEY: z.string().optional(),
  CAMERAS_CATALOG_PATH: z.string().optional(),
  CELESTRAK_CACHE_PATH: z.string().optional(),
  OSM_CABLES_CACHE_PATH: z.string().optional(),

  // Milestone 12.4 production hardening & observability settings
  TRUST_PROXY: strictBooleanSchema.default(false),
  RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(100_000).default(240),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  METRICS_ENABLED: strictBooleanSchema.default(true),
  METRICS_TOKEN: z.string().optional(),
});

/** Validated runtime configuration for the OpenArgos BFF server. */
export type AppEnv = z.infer<typeof envSchema>;

/** Resolves the monorepo root directory regardless of `process.cwd()`. */
export function resolveMonorepoRoot(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../../..');
}

/** Resolves a relative path against the monorepo root (or returns absolute paths untouched). */
export function resolveFromMonorepoRoot(filePath: string): string {
  return path.isAbsolute(filePath)
    ? filePath
    : path.resolve(resolveMonorepoRoot(), filePath);
}

/** Resolves the monorepo root `.env` path regardless of process working directory. */
export function resolveRootEnvPath(): string {
  return path.resolve(resolveMonorepoRoot(), '.env');
}

/**
 * Loads environment variables from the monorepo root `.env` (if present),
 * without overriding variables already explicitly provided by the host process.
 */
export function loadRootDotenv(envFilePath = resolveRootEnvPath()): boolean {
  if (!fs.existsSync(envFilePath)) return false;
  const result = dotenv.config({ path: envFilePath, override: false });
  return !result.error;
}

/** Parses and validates `AppEnv` from the given environment record (strictly failing on typos). */
export function loadEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  return envSchema.parse(raw);
}

/** Parses comma-separated `CORS_ORIGIN` into normalized origin strings. */
export function parseAllowedOrigins(corsOrigin: string): string[] {
  return corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
