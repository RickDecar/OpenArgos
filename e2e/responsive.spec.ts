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

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
]) {
  test(`fits ${viewport.width}x${viewport.height} with terrain credits`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openApp(page, '?lat=40.4&lon=-3.7&z=5&ter=1');
    const overflow = await page
      .locator('header')
      .evaluate((header) => header.scrollWidth - header.clientWidth);
    expect(overflow).toBe(0);

    // `trial` checks that nothing covers the button, without pressing it.
    await page.getByRole('button', { name: 'NYC 3D' }).click({ trial: true });

    const chip = page.getByRole('link', { name: /3D Terrain data/ });
    const coordinates = page.getByText(/° N, /).last().locator('..');
    const basemapCredit = page.locator('.maplibregl-ctrl-attrib').first();
    await expect(basemapCredit).toBeVisible();
    expect(await chip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(
      await overlap(chip, page.getByLabel('OSINT Layers Panel', { exact: true })),
    ).toBe(false);
    expect(await overlap(chip, basemapCredit)).toBe(false);
    expect(await overlap(coordinates, basemapCredit)).toBe(false);
  });
}
