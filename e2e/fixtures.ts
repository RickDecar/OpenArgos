import { expect, test as base, type Page } from '@playwright/test';
import { stubExternalNetwork, type NetworkLog } from './stubs';

export const test = base.extend<{ network: NetworkLog; health: void }>({
  network: async ({ context }, use) => {
    await use(await stubExternalNetwork(context));
  },
  // Every test also fails on page errors, console errors and unstubbed requests.
  health: [
    async ({ page, network }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await use();
      expect(errors, 'page and console errors').toEqual([]);
      expect(network.unexpected, 'unstubbed external requests').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/**
 * Opens the app and waits for live data and the first basemap tiles. The flat
 * projection renders about three times faster in software, so tests use it
 * unless the globe itself is under test.
 */
export async function openApp(
  page: Page,
  query = '',
  { globe = false }: { globe?: boolean } = {},
): Promise<void> {
  const params = new URLSearchParams(query);
  if (!globe) params.set('proj', 'mercator');
  await page.goto(`/?${params.toString()}`);
  await expect(page.getByText(/LIVE WS|WS EN VIVO/)).toBeAttached();
  if (!query.includes('mode=wayback')) {
    await expect(page.getByTestId('globe-viewport')).toHaveAttribute(
      'data-tiles-loaded',
      'true',
    );
  }
}

/** Centre of the map canvas, where the permalink camera position is drawn. */
export async function mapCentre(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator('.maplibregl-canvas').first().boundingBox();
  if (!box) throw new Error('Map canvas is not visible');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Map tools load lazily on first use. The crosshair is set after their click
 * handler is registered, so a click made before it would be lost.
 */
export async function expectDrawingReady(page: Page): Promise<void> {
  await expect(page.locator('.maplibregl-canvas').first()).toHaveCSS(
    'cursor',
    'crosshair',
  );
}

export function urlParam(page: Page, name: string): string | null {
  return new URL(page.url()).searchParams.get(name);
}

/** Downloads through a header button and returns the file contents. */
export async function download(page: Page, button: string): Promise<Buffer> {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: button }).click(),
  ]);
  const chunks: Buffer[] = [];
  for await (const part of await file.createReadStream()) chunks.push(part as Buffer);
  return Buffer.concat(chunks);
}
