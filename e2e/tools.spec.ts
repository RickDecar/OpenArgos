import {
  download,
  expect,
  expectDrawingReady,
  mapCentre,
  openApp,
  test,
  urlParam,
} from './fixtures';

test('flies to typed coordinates and to an offline place result', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('/');
  const input = page.getByRole('textbox', { name: 'Place or coordinates' });
  await input.fill('48.8584, 2.2945');
  await input.press('Enter');
  await expect.poll(() => urlParam(page, 'lat')).toBe('48.8584');

  await page.getByRole('button', { name: 'Search place or coordinates' }).click();
  const dialog = page.getByRole('dialog', { name: 'Place search' });
  if (!(await dialog.isVisible())) {
    await page.getByRole('button', { name: 'Search place or coordinates' }).click();
  }
  await input.fill('Madrid');
  await input.press('Enter');
  await expect(dialog).toContainText('[DEMO]');
  await dialog.getByRole('listitem').first().getByRole('button').click();
  await expect.poll(() => urlParam(page, 'lat')).toMatch(/^40\./);
});

test('measures a distance and puts the points in the permalink', async ({ page }) => {
  await openApp(page, '?lat=40&lon=0&z=5&p=0');
  await page.keyboard.press('m');
  const panel = page.getByRole('region', { name: 'Distance measurement' });
  const { x, y } = await mapCentre(page);
  await expectDrawingReady(page);
  await page.mouse.click(x - 120, y);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.mouse.click(x + 120, y);
  await expect(panel).toContainText(/1\. [\d.,]+ km/);
  await expect.poll(() => urlParam(page, 'm')?.split(';').length).toBe(2);
});

test('draws an area that survives a reload and is exported', async ({ page }) => {
  await openApp(page, '?lat=40&lon=0&z=5&p=0');
  await page.keyboard.press('a');
  await page.getByRole('button', { name: 'Draw area' }).click();
  await expectDrawingReady(page);
  const { x, y } = await mapCentre(page);
  const save = page.getByRole('button', { name: 'Save' });
  const corners = [
    [-100, -80],
    [100, -80],
    [100, 80],
  ] as const;
  for (const [index, [dx, dy]] of corners.entries()) {
    await page.mouse.click(x + dx, y + dy);
    await expect(page.getByText(`(min 3): ${index + 1}`)).toBeVisible();
  }
  await page.getByRole('textbox', { name: 'Area name' }).fill('E2E zone');
  await save.click();

  await openApp(page, '?lat=40&lon=0&z=5&p=0');
  await page.keyboard.press('a');
  await expect(page.getByRole('button', { name: 'Delete E2E zone' })).toBeVisible();
  const data = JSON.parse((await download(page, 'Export GeoJSON')).toString()) as {
    features: Array<{ geometry: { type: string }; properties: { title?: string } }>;
  };
  const area = data.features.find((f) => f.properties.title === 'E2E zone');
  expect(area?.geometry.type).toBe('Polygon');
  await page.getByRole('button', { name: 'Delete E2E zone' }).click();
  await expect(page.getByText('Nothing yet.')).toBeVisible();
});

test('a single Escape closes only the topmost layer', async ({ page }) => {
  await openApp(page);
  const annotations = page.getByRole('region', { name: 'Annotations', exact: true });
  const search = page.getByRole('dialog', { name: 'Place search' });
  await page.keyboard.press('a');
  await page.keyboard.press('/');
  await expect(search).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(annotations).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(annotations).toBeHidden();
});

test('the shortcuts help traps focus and blocks background keys', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
  const close = help.getByRole('button', { name: 'Close shortcuts help' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('3');
  await page.keyboard.press('m');
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  expect(urlParam(page, 'mode')).not.toBe('wayback');
  await expect(page.getByRole('region', { name: 'Distance measurement' })).toBeHidden();
});

test('switches to Spanish and remembers it', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Switch language' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await openApp(page, '?mode=chronolocation');
  await expect(page.getByText('Acimut solar')).toBeVisible();
  await expect(page.getByText('DEMO · SIMULADO')).toBeVisible();
});

test('captures a PNG snapshot with map content', async ({ page }) => {
  await openApp(page, '', { globe: true });
  await expect(page.getByText('24 / 24 tracked')).toBeVisible();
  // Entity symbols are drawn a little after their data arrives.
  await expect(async () => {
    const png = await download(page, 'Capture PNG snapshot');
    const image = await page.evaluate(async (base64) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      // The middle of the map: no badge and no footer text.
      const { data } = context.getImageData(
        bitmap.width * 0.25,
        bitmap.height * 0.2,
        bitmap.width * 0.5,
        bitmap.height * 0.5,
      );
      const colours = new Set<number>();
      for (let i = 0; i < data.length; i += 4) {
        colours.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
      }
      return { width: bitmap.width, colours: colours.size };
    }, png.toString('base64'));
    expect(image.width).toBeGreaterThan(1000);
    expect(image.colours).toBeGreaterThan(5);
  }).toPass({ timeout: 60_000 });
});
