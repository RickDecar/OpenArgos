import type { Locator } from '@playwright/test';
import { expect, openApp, test } from './fixtures';

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Element is not visible');
  return rect;
}

async function overlap(a: Locator, b: Locator): Promise<boolean> {
  const [first, second] = [await box(a), await box(b)];
  return (
    first.x < second.x + second.width &&
    second.x < first.x + first.width &&
    first.y < second.y + second.height &&
    second.y < first.y + first.height
  );
}

const SAMPLE_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>Gibraltar Crane</name>
      <description>Local analyst waypoint</description>
      <Point><coordinates>-5.35,36.14,0</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Channel Track</name>
      <LineString><coordinates>-5.40,36.10 -5.30,36.16</coordinates></LineString>
    </Placemark>
  </Document>
</kml>`;

test('imports KML locally with zero network requests, saves/restores sessions with Merge/Replace guard, and round-trips investigation bundle', async ({
  page,
}) => {
  await openApp(page);
  await expect(page.getByText('24 / 24 tracked')).toBeVisible();

  // Open Workspace panel via keyboard shortcut W
  await page.keyboard.press('w');
  const panel = page.getByRole('region', {
    name: 'Workspace, local imports and sessions',
  });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('100% browser-local');

  // Track every network request during local file import: must be ZERO uploads / API / external calls (D4)
  const importRequests: Array<{ method: string; url: string }> = [];
  const onRequest = (req: { method: () => string; url: () => string }) => {
    const url = req.url();
    if (!url.startsWith('data:') && !url.startsWith('blob:')) {
      importRequests.push({ method: req.method(), url });
    }
  };
  page.on('request', onRequest);

  await page.getByTestId('workspace-file-input').setInputFiles({
    name: 'gibraltar.kml',
    mimeType: 'application/vnd.google-earth.kml+xml',
    buffer: Buffer.from(SAMPLE_KML, 'utf-8'),
  });

  await expect(page.getByTestId('workspace-imported-list')).toContainText('gibraltar');
  await expect(page.getByTestId('workspace-imported-list')).toContainText('2 features');
  page.off('request', onRequest);

  // Only static lazy local overlay chunk or basemap tiles after flyTo are permitted — zero API/upload/external calls
  const unexpectedRequests = importRequests.filter(
    ({ method, url }) =>
      method !== 'GET' ||
      (!url.includes('tiles.openfreemap.org') &&
        !url.includes('elevation-tiles') &&
        !/^http:\/\/localhost:\d+\/assets\/importedOverlay-[^/]+\.js$/.test(url)),
  );
  expect(unexpectedRequests).toEqual([]);

  // Save a named session in localStorage
  await panel.getByLabel('Session name').fill('Gibraltar Watch');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('workspace-sessions-list')).toContainText(
    'Gibraltar Watch',
  );

  // Export investigation bundle (.json)
  const [bundleDownload] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export bundle' }).click(),
  ]);
  const bundlePath = await bundleDownload.path();
  expect(bundlePath).not.toBeNull();

  // Reload page: session persists in localStorage
  await openApp(page);
  await page.keyboard.press('w');
  await expect(page.getByTestId('workspace-sessions-list')).toContainText(
    'Gibraltar Watch',
  );

  // Load saved session cleanly on empty workspace
  await page
    .getByTestId('workspace-sessions-list')
    .getByRole('button', { name: 'Load' })
    .click();
  await expect(page.getByTestId('workspace-imported-list')).toContainText('gibraltar');

  // Loading again when local layers exist triggers Merge/Replace confirmation (D3)
  await page
    .getByTestId('workspace-sessions-list')
    .getByRole('button', { name: 'Load' })
    .click();
  await expect(page.getByTestId('workspace-restore-confirm')).toBeVisible();
  await page
    .getByTestId('workspace-restore-confirm')
    .getByRole('button', { name: 'Merge' })
    .click();
  await expect(page.getByTestId('workspace-restore-confirm')).not.toBeVisible();
  await expect(page.getByTestId('workspace-imported-list')).toContainText('gibraltar');

  // Importing an invalid bundle is atomic: shows error and keeps existing layer intact (D3/D4)
  await page.getByTestId('workspace-file-input').setInputFiles({
    name: 'corrupt-bundle.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      '{"type":"openargos-investigation-bundle","schemaVersion":1,"__proto__":{"x":1}}',
      'utf-8',
    ),
  });
  await expect(page.getByTestId('workspace-error')).toBeVisible();
  await expect(page.getByTestId('workspace-imported-list')).toContainText('gibraltar');

  // Re-importing the valid exported bundle triggers confirm dialog and applies cleanly
  await page.getByTestId('workspace-file-input').setInputFiles(bundlePath!);
  await expect(page.getByTestId('workspace-restore-confirm')).toBeVisible();
  await page
    .getByTestId('workspace-restore-confirm')
    .getByRole('button', { name: 'Replace' })
    .click();
  await expect(page.getByTestId('workspace-imported-list')).toContainText('gibraltar');
});

test('localizes workspace panel in Spanish and fits 1440x900, 1024x768, and 390x844 without overlaps', async ({
  page,
}) => {
  await openApp(page, '?lat=40.4&lon=-3.7&z=5&ter=1');
  await page.getByRole('button', { name: 'Switch language' }).click();
  await page.keyboard.press('w');
  const panel = page.getByRole('region', {
    name: 'Espacio de trabajo, importaciones y sesiones',
  });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Importaciones y Sesiones');

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const overflow = await page
      .locator('header')
      .evaluate((header) => header.scrollWidth - header.clientWidth);
    expect(overflow).toBe(0);

    const chip = page.getByRole('link', { name: /3D Terrain data/ });
    const coordinates = page.getByText(/° N, /).last().locator('..');
    const basemapCredit = page.locator('.maplibregl-ctrl-attrib').first();

    expect(await overlap(panel, chip)).toBe(false);
    expect(await overlap(panel, coordinates)).toBe(false);
    expect(await overlap(panel, basemapCredit)).toBe(false);

    if (viewport.width < 768) {
      await page.keyboard.press('Escape');
      await page.keyboard.press('w');
      await expect(panel).toBeVisible();
      const expandLayers = page.getByRole('button', {
        name: 'Expandir panel de capas OSINT',
      });
      expect(await overlap(panel, expandLayers)).toBe(false);
    } else {
      const layerPanel = page.getByLabel('OSINT Layers Panel', { exact: true });
      expect(await overlap(panel, layerPanel)).toBe(false);
    }
  }
});
