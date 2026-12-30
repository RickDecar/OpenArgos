import { expect, openApp, test, urlParam } from './fixtures';

const TERRAIN_CREDIT = /DEM: © Mapzen/;

test('keyboard shortcuts switch modes and the permalink follows', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('2');
  await expect(page.getByText('Sun azimuth')).toBeVisible();
  await expect.poll(() => urlParam(page, 'mode')).toBe('chronolocation');
  await page.keyboard.press('3');
  await expect(page.getByRole('group', { name: 'Comparison mode' })).toBeVisible();
  await page.keyboard.press('1');
  await expect(page.getByRole('switch').first()).toBeVisible();
});

test('terrain is opt-in, credited, and paused for shadows', async ({ page, network }) => {
  await openApp(page, '?lat=46.5&lon=8&z=9');
  expect(network.elevation).toBe(0);
  await page.getByRole('button', { name: '3D Terrain' }).click();
  await expect.poll(() => network.elevation).toBeGreaterThan(0);
  await expect(page.getByRole('link', { name: /3D Terrain data/ })).toBeVisible();
  await expect.poll(() => urlParam(page, 'ter')).toBe('1');

  await page.keyboard.press('2');
  await expect(page.getByText(/3D terrain is paused/)).toBeVisible();
  await expect(page.getByText(TERRAIN_CREDIT)).toBeHidden();
  await page.keyboard.press('1');
  await expect(page.getByText(TERRAIN_CREDIT)).toBeVisible();
});

test('wayback keeps the imagery credit visible in every mode', async ({ page }) => {
  await openApp(page, '?mode=wayback&lat=40.4168&lon=-3.7038&z=14');
  const credit = page.getByTestId('wayback-attribution');
  const upperPane = page.getByTestId('wayback-after').locator('..');
  await expect(page.getByRole('slider', { name: 'Swipe position' })).toBeVisible();
  await expect(credit).toBeVisible();

  await page.getByRole('button', { name: 'Fade' }).click();
  await page.getByRole('slider', { name: 'Right release opacity' }).fill('0');
  await expect(upperPane).toHaveCSS('opacity', '0');
  await expect(credit).toBeVisible();
  await expect.poll(() => urlParam(page, 'wm')).toBe('fade');
  await expect.poll(() => urlParam(page, 'wo')).toBe('0');

  await page.getByRole('button', { name: 'Blink' }).click();
  // Reduced motion starts paused.
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(upperPane).toHaveCSS('opacity', '0');
  await expect(upperPane).toHaveCSS('opacity', '1');
  await expect(credit).toBeVisible();
});

test('restores mode and camera from a shared link', async ({ page }) => {
  await openApp(page, '?mode=chronolocation&lat=51.5074&lon=-0.1278&z=11');
  await expect(page.getByText('51.5074° N, 0.1278° W').first()).toBeVisible();
  await expect(page.getByText('Shadow length')).toBeVisible();
});
