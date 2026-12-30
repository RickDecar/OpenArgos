import type { Locator } from '@playwright/test';
import { download, expect, openApp, test, urlParam } from './fixtures';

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

test('timeline opens via T, enters playback without WS overwrite, exports playback GeoJSON, and returns to LIVE', async ({
  page,
}) => {
  await openApp(page);
  await expect(page.getByText('24 / 24 tracked')).toBeVisible();

  // Open Timeline via keyboard shortcut 't'
  await page.keyboard.press('t');
  const panel = page.getByRole('region', { name: 'Timeline and playback' });
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('timeline-mode-badge')).toHaveText('LIVE');
  await expect(page.getByTestId('timeline-coverage')).toContainText('Available data:');

  // Switch window to 6h and step back into PLAYBACK
  await panel.getByRole('button', { name: '6h' }).click();
  await panel.getByRole('button', { name: 'Step back 30 seconds' }).click();
  await expect(page.getByTestId('timeline-mode-badge')).toHaveText('PLAYBACK');
  await expect.poll(() => urlParam(page, 'tw')).toBe('6h');
  await expect.poll(() => urlParam(page, 'tp')).not.toBeNull();
  const pinnedTp = urlParam(page, 'tp');

  // Wait past a live DEMO WS tick (2s): playback cursor must NOT be overwritten
  await page.waitForTimeout(2500);
  expect(urlParam(page, 'tp')).toBe(pinnedTp);
  await expect(page.getByTestId('timeline-mode-badge')).toHaveText('PLAYBACK');

  // Exported GeoJSON carries playback timestamp and window metadata
  const exported = JSON.parse((await download(page, 'Export GeoJSON')).toString()) as {
    metadata: {
      dataMode: string;
      timeline?: { mode: string; window: string; at: string };
    };
  };
  expect(exported.metadata.dataMode).toBe('demo');
  expect(exported.metadata.timeline).toEqual({
    mode: 'playback',
    window: '6h',
    at: pinnedTp,
  });

  // One click returns to LIVE and clears `tp` from permalink
  await panel.getByRole('button', { name: 'Return to LIVE' }).click();
  await expect(page.getByTestId('timeline-mode-badge')).toHaveText('LIVE');
  await expect.poll(() => urlParam(page, 'tp')).toBeNull();

  // Shared permalink pointing outside session coverage displays explicit notice (D3)
  await openApp(page, '?tp=2025-01-01T00:00:00.000Z');
  await expect(page.getByTestId('timeline-out-of-coverage')).toBeVisible();
});

test('localizes timeline in Spanish and fits 1440x900, 1024x768, and 390x844 without overlaps', async ({
  page,
}) => {
  await openApp(page, '?lat=40.4&lon=-3.7&z=5&ter=1');
  await page.getByRole('button', { name: 'Switch language' }).click();
  await page.keyboard.press('t');
  const panel = page.getByRole('region', { name: 'Línea temporal y reproducción' });
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('timeline-mode-badge')).toHaveText('EN DIRECTO');

  await panel.getByRole('button', { name: 'Retroceder 30 segundos' }).click();
  await expect(page.getByTestId('timeline-mode-badge')).toHaveText('PASADO');
  await expect(panel.getByRole('button', { name: 'Volver a LIVE' })).toBeVisible();
  await expect(page.getByTestId('timeline-coverage')).toContainText('Cobertura real:');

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
      // Simulate real mobile user opening Timeline (auto-collapses LayerPanel)
      await page.keyboard.press('Escape');
      await page.keyboard.press('t');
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
