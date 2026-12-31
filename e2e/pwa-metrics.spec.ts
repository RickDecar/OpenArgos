import fs from 'node:fs';
import path from 'node:path';
import { expect, openApp, test } from './fixtures';

/** Reads the exact production CSP directive from deploy/Caddyfile (single source of truth - D2). */
function readCaddyfileCsp(): string {
  const caddyfile = fs.readFileSync(path.resolve('deploy/Caddyfile'), 'utf8');
  const match = /Content-Security-Policy\s+"([^"]+)"/.exec(caddyfile);
  if (!match?.[1]) {
    throw new Error('Could not find Content-Security-Policy header in deploy/Caddyfile');
  }
  return match[1];
}

test('serves PWA manifest/icons/sw with build-hashed precache, exposes Prometheus & JSON metrics, emits rate-limit headers, and enforces deploy/Caddyfile CSP with zero violations', async ({
  page,
  request,
}) => {
  // 1. Static PWA assets served cleanly by production web server (with build-injected precache list)
  const manifestRes = await request.get('/manifest.webmanifest');
  expect(manifestRes.status()).toBe(200);
  const manifest = (await manifestRes.json()) as {
    short_name: string;
    icons: Array<{ src: string }>;
  };
  expect(manifest.short_name).toBe('OpenArgos');
  for (const icon of manifest.icons) {
    const iconRes = await request.get(icon.src);
    expect(iconRes.status()).toBe(200);
  }
  const swRes = await request.get('/sw.js');
  expect(swRes.status()).toBe(200);
  const swText = await swRes.text();
  expect(swText).toMatch(/openargos-shell-2\.4\.0-[0-9a-f]{10}/);
  expect(swText).toContain('/assets/index-');

  // 2. BFF rate-limit headers on normal API call
  const layersRes = await request.get('http://127.0.0.1:4000/api/layers');
  expect(layersRes.status()).toBe(200);
  expect(Number(layersRes.headers()['x-ratelimit-limit'])).toBeGreaterThan(0);

  // 3. Enforce deploy/Caddyfile CSP in real Chromium and assert zero violations (D2)
  const prodCsp = readCaddyfileCsp();
  expect(prodCsp).toContain("frame-ancestors 'none'");
  expect(prodCsp).toContain("object-src 'none'");
  const browserCsp = prodCsp
    .replace(/;\s*frame-ancestors\s+[^;]+/i, '')
    .replace(
      "connect-src 'self'",
      "connect-src 'self' http://localhost:4000 ws://localhost:4000 http://127.0.0.1:4000 ws://127.0.0.1:4000",
    );

  await page.addInitScript((cspContent: string) => {
    const w = window as unknown as { __cspViolations?: string[]; __cspActive?: boolean };
    w.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__cspViolations?.push(`${e.violatedDirective}: ${e.blockedURI}`);
    });
    const inject = () => {
      if (w.__cspActive || !document.head) return;
      const meta = document.createElement('meta');
      meta.httpEquiv = 'Content-Security-Policy';
      meta.content = cspContent;
      document.head.prepend(meta);
      w.__cspActive = true;
    };
    const obs = new MutationObserver(() => {
      inject();
      if (w.__cspActive) obs.disconnect();
    });
    obs.observe(document, { childList: true, subtree: true });
    inject();
  }, browserCsp);

  await openApp(page, '?ter=1');
  await expect(page.getByText('24 / 24 tracked', { exact: true })).toBeVisible();

  // Exercise Sun & Shadow + Wayback under the production CSP as well
  await page.keyboard.press('2');
  await expect(
    page.getByRole('region', { name: 'Sun and shadow chronolocation' }),
  ).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.getByTestId('wayback-before')).toBeVisible();
  await page.keyboard.press('1');

  const cspResult = await page.evaluate(() => {
    const w = window as unknown as { __cspViolations?: string[]; __cspActive?: boolean };
    return { active: Boolean(w.__cspActive), violations: w.__cspViolations ?? [] };
  });
  expect(cspResult.active).toBe(true);
  expect(cspResult.violations).toEqual([]);

  // 4. BFF Prometheus & JSON diagnostics metrics
  const promRes = await request.get('http://127.0.0.1:4000/api/metrics');
  expect(promRes.status()).toBe(200);
  const promText = await promRes.text();
  expect(promText).toContain('openargos_info{version="2.4.0"');
  expect(promText).toContain('openargos_ws_clients_connected');
  expect(promText).toContain(
    'openargos_provider_entities{provider="osm-submarine-cables"',
  );

  const jsonRes = await request.get('http://127.0.0.1:4000/api/metrics?format=json');
  expect(jsonRes.status()).toBe(200);
  const jsonMetrics = (await jsonRes.json()) as {
    version: string;
    providers: Array<{ id: string }>;
  };
  expect(jsonMetrics.version).toBe('2.4.0');
  expect(jsonMetrics.providers).toHaveLength(8);

  // 5. Honest OFFLINE badge appears when browser loses connectivity
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByTestId('offline-badge')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByTestId('offline-badge')).toBeHidden();
});

test('renders full OpenArgos UI after first-visit Service Worker install and offline reload (I1)', async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: 'http://localhost:5173',
    serviceWorkers: 'allow',
  });
  const page = await context.newPage();

  try {
    await page.goto('/?proj=mercator');
    await expect(
      page.locator('header').getByText('OPENARGOS', { exact: true }),
    ).toBeVisible();

    // Wait for SW install (precaching all entry + lazy local-tool JS/CSS) + activate + claim
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            if (!('serviceWorker' in navigator)) return false;
            await navigator.serviceWorker.ready;
            return Boolean(navigator.serviceWorker.controller);
          }),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Go completely offline and reload the page: #root must render full interactive UI from SW cache
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });

    await expect(
      page.locator('header').getByText('OPENARGOS', { exact: true }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('offline-badge')).toBeVisible();

    // Local analyst workspace panel works offline
    await page.keyboard.press('w');
    await expect(
      page.getByRole('region', { name: 'Workspace, local imports and sessions' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // Lazy-loaded Sun & Shadow chronolocation works completely offline (I2)
    await page.keyboard.press('2');
    const sunPanel = page.getByRole('region', {
      name: 'Sun and shadow chronolocation',
    });
    await expect(sunPanel).toBeVisible({ timeout: 15_000 });
    await expect(sunPanel.getByText('Sun azimuth', { exact: true })).toBeVisible();

    // Lazy-loaded Geodesic Ruler works completely offline and measures clicked points (I2)
    await page.keyboard.press('1');
    await page.keyboard.press('m');
    const ruler = page.getByRole('region', { name: 'Distance measurement' });
    await expect(ruler).toBeVisible();
    const canvas = page.locator('[data-testid="globe-viewport"] canvas');
    await expect
      .poll(() => canvas.evaluate((el) => (el as HTMLElement).style.cursor), {
        timeout: 15_000,
      })
      .toBe('crosshair');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Globe canvas bounding box unavailable');
    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.5);
    await expect(ruler.locator('ol li')).toHaveCount(1);
  } finally {
    await context.close();
  }
});
