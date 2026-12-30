import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  envDir: path.resolve(currentDir, '../..'),
  resolve: {
    alias: {
      '@openargos/shared': path.resolve(currentDir, '../../packages/shared/src/index.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    // Role queries over the full panel can pass 5 s on a cold or slow machine.
    testTimeout: 20_000,
    setupFiles: ['./src/test/setup.ts'],
  },
});
