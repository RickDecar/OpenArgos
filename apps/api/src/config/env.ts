import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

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

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DEMO_MODE: strictBooleanSchema.default(true),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173,http://127.0.0.1:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  OPENSKY_USERNAME: z.string().optional(),
  OPENSKY_PASSWORD: z.string().optional(),
  AISSTREAM_API_KEY: z.string().optional(),
});

/** Validated runtime configuration for the OpenArgos BFF server. */
export type AppEnv = z.infer<typeof envSchema>;

/** Resolves the monorepo root `.env` path regardless of process working directory. */
export function resolveRootEnvPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../../../.env');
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
