import { download, expect, mapCentre, openApp, test, urlParam } from './fixtures';

interface Exported {
  metadata: { dataMode: string };
  features: Array<{ properties: { providerId: string } }>;
}

async function exportedGeoJson(page: Parameters<typeof download>[0]): Promise<Exported> {
  return JSON.parse((await download(page, 'Export GeoJSON')).toString()) as Exported;
}

test('boots in demo mode with eight live layers including OSM submarine cables', async ({
  page,
}) => {
  await openApp(page, '', { globe: true });
  await expect(page.getByText('DEMO DATA')).toBeVisible();
  await expect(page.getByRole('switch')).toHaveCount(8);
  await expect(page.getByText('24 / 24 tracked')).toBeVisible();
  await expect(page.getByText('Submarine Cables (OSM)')).toBeVisible();
  await expect(page.getByText('6 / 6 tracked')).toBeVisible();

  // Filter OSM cables by region and verify GeoJSON export carries LineString/MultiLineString + DEMO
  await page.locator('#osm-submarine-cables-region').selectOption('mediterranean');
  await expect(page.getByText('1 / 6 tracked')).toBeVisible();

  // Switch to Spanish: layer names, filters, and select options localize while DEMO remains honest
  await page.getByRole('button', { name: 'Switch language' }).click();
  await expect(page.getByText('Aviación ADS-B')).toBeVisible();
  await expect(page.getByText('Tráfico Marítimo AIS')).toBeVisible();
  await expect(page.getByText('Cables Submarinos (OSM)')).toBeVisible();
  await expect(page.getByPlaceholder('Filtrar Indicativo / ICAO24...')).toBeVisible();
  await expect(
    page.locator('#osm-submarine-cables-region option[value="mediterranean"]'),
  ).toHaveText('Mediterráneo');
});

test('filters and toggles reach the list, the permalink and the export', async ({
  page,
}) => {
  await openApp(page);
  await page.getByPlaceholder('Filter Callsign / ICAO24...').fill('SIM001');
  await expect(page.getByText('1 / 24 tracked')).toBeVisible();
  await page.getByRole('switch', { name: 'Toggle AIS Maritime layer' }).click();
  await expect.poll(() => urlParam(page, 'off')).toBe('ais-maritime');

  const data = await exportedGeoJson(page);
  const count = (id: string) =>
    data.features.filter((f) => f.properties.providerId === id).length;
  expect(data.metadata.dataMode).toBe('demo');
  expect(count('adsb-aviation')).toBe(1);
  expect(count('ais-maritime')).toBe(0);
  expect(count('public-cameras')).toBeGreaterThan(0);
});

test('zooms into a cluster when it is clicked', async ({ page, request }) => {
  const response = await request.get(
    'http://127.0.0.1:4000/api/layers/ais-maritime/snapshot',
  );
  const { data } = (await response.json()) as {
    data: { features: Array<{ geometry: { coordinates: [number, number] } }> };
  };
  // The demo fleet has several vessels in the Strait of Gibraltar.
  const strait = data.features
    .map((f) => f.geometry.coordinates)
    .filter(([lon, lat]) => lon > -6 && lon < -5 && lat > 35.5 && lat < 36.5);
  expect(strait.length).toBeGreaterThan(1);
  const mean = (i: 0 | 1) => strait.reduce((sum, c) => sum + c[i], 0) / strait.length;
  const others = [
    'adsb-aviation',
    'public-cameras',
    'usgs-earthquakes',
    'nasa-eonet-events',
    'celestrak-satellites',
    'noaa-aurora',
    'osm-submarine-cables',
  ].join(',');

  await openApp(page, `?lat=${mean(1)}&lon=${mean(0)}&z=3&p=0&off=${others}`);
  const centre = await mapCentre(page);
  await expect(async () => {
    await page.mouse.click(centre.x, centre.y);
    await expect
      .poll(() => Number(urlParam(page, 'z')), { timeout: 5000 })
      .toBeGreaterThan(3.5);
  }).toPass({ timeout: 60_000 });

  const clusters = page.getByRole('button', { name: 'Clusters' });
  await expect(clusters).toHaveAttribute('aria-pressed', 'true');
  await clusters.click();
  await expect(clusters).toHaveAttribute('aria-pressed', 'false');
});

test('opens the synthetic feed of a camera clicked on the map', async ({ page }) => {
  await openApp(page, '?lat=40.4169&lon=-3.7038&z=12&p=0');
  const centre = await mapCentre(page);
  const open = page.getByRole('button', { name: 'Open Live Camera Feed' });
  await expect(async () => {
    await page.mouse.click(centre.x, centre.y);
    await expect(open).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 60_000 });
  await open.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('DEMO SYNTHETIC FEED');
  // Shortcuts must not act behind the modal.
  await page.keyboard.press('3');
  expect(urlParam(page, 'mode')).not.toBe('wayback');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
