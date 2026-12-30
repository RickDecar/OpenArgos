import { defineConfig, devices } from '@playwright/test';

const API_URL = 'http://127.0.0.1:4000/api/health';
const WEB_URL = 'http://localhost:5173';

// Software WebGL by default, as on CI runners without a GPU. `E2E_GPU=1` uses the
// local GPU, which is several times faster on a developer machine.
const renderArgs = process.env.E2E_GPU
  ? ['--ignore-gpu-blocklist']
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

/**
 * End-to-end suite over the production build: DEMO BFF plus `vite preview`.
 * Both ports are fixed because the client talks to port 4000, so a running
 * `pnpm dev` must be stopped first (Playwright reports the busy port).
 */
export default defineConfig({
  testDir: './e2e',
  // Software WebGL is CPU-bound: parallel maps make each other time out.
  workers: 1,
  // Generous for software WebGL on busy runners, where the heaviest tests near 3 min.
  timeout: 300_000,
  expect: { timeout: 30_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: WEB_URL,
    viewport: { width: 1280, height: 720 },
    contextOptions: { reducedMotion: 'reduce' },
    // Tracing screenshots a continuously drawn map: only pay for it on a retry.
    trace: 'on-first-retry',
    serviceWorkers: 'block',
    launchOptions: { args: renderArgs },
  },
  webServer: [
    {
      command: 'node apps/api/dist/index.js',
      url: API_URL,
      env: { DEMO_MODE: 'true', API_PORT: '4000' },
      reuseExistingServer: false,
    },
    {
      command: 'node node_modules/vite/bin/vite.js preview --port 5173 --strictPort',
      cwd: 'apps/web',
      url: WEB_URL,
      reuseExistingServer: false,
    },
  ],
});
