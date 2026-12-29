import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadEnv,
  loadRootDotenv,
  parseAllowedOrigins,
  resolveRootEnvPath,
} from '../config/env.js';

describe('env configuration', () => {
  it('parses valid DEMO_MODE boolean strings and defaults to true', () => {
    expect(loadEnv({}).DEMO_MODE).toBe(true);
    expect(loadEnv({ DEMO_MODE: 'true' }).DEMO_MODE).toBe(true);
    expect(loadEnv({ DEMO_MODE: '1' }).DEMO_MODE).toBe(true);
    expect(loadEnv({ DEMO_MODE: 'false' }).DEMO_MODE).toBe(false);
    expect(loadEnv({ DEMO_MODE: '0' }).DEMO_MODE).toBe(false);
  });

  it('rejects typos or ambiguous strings in DEMO_MODE instead of silently coercing to false', () => {
    expect(() => loadEnv({ DEMO_MODE: 'ture' })).toThrow();
    expect(() => loadEnv({ DEMO_MODE: 'yes' })).toThrow();
    expect(() => loadEnv({ DEMO_MODE: 'enabled' })).toThrow();
  });

  it('resolves monorepo root .env path and loads variables from an explicit file', () => {
    expect(path.basename(resolveRootEnvPath())).toBe('.env');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openargos-env-'));
    const tmpEnvFile = path.join(tmpDir, '.env');
    fs.writeFileSync(tmpEnvFile, 'OPENARGOS_TEST_PORT_SAMPLE=4555\n');

    try {
      delete process.env.OPENARGOS_TEST_PORT_SAMPLE;
      const loaded = loadRootDotenv(tmpEnvFile);
      expect(loaded).toBe(true);
      expect(process.env.OPENARGOS_TEST_PORT_SAMPLE).toBe('4555');
    } finally {
      delete process.env.OPENARGOS_TEST_PORT_SAMPLE;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('includes both localhost and 127.0.0.1 in default CORS_ORIGIN (R3)', () => {
    const origins = parseAllowedOrigins(loadEnv({}).CORS_ORIGIN);
    expect(origins).toContain('http://localhost:5173');
    expect(origins).toContain('http://127.0.0.1:5173');
  });

  it('splits comma-separated CORS origins cleanly', () => {
    expect(parseAllowedOrigins('http://localhost:5173, https://openargos.org ')).toEqual([
      'http://localhost:5173',
      'https://openargos.org',
    ]);
  });
});
