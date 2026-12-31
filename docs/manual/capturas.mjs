/* global console, process, Buffer */
// Screenshots for the manual. Needs: pnpm build, API on :4000 (DEMO_MODE) and web preview on :5173.
// Run from the repository root: node docs/manual/capturas.mjs
import { chromium } from '@playwright/test';

const OUT = 'docs/manual/img';
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist'] });
const context = await browser.newContext({
  viewport: { width: 1280, height: 760 },
  locale: 'es-ES',
});
const page = await context.newPage();

async function open(query) {
  await page.goto(`http://localhost:5173/?${query}`);
  await page.waitForTimeout(3000);
  const lang = page.getByRole('button', { name: /switch language/i });
  if (await lang.count()) await lang.first().click();
  await page.waitForTimeout(6000);
}
async function shot(name, action) {
  try {
    if (action) await action();
    if (only && only !== 'extra' && only !== name) return;
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 82 });
    console.log('ok', name);
  } catch (error) {
    console.log('FALLA', name, error.message.split('\n')[0]);
  }
}
const canvas = () => page.locator('.maplibregl-canvas').first();
async function clickAt(fx, fy) {
  const box = await canvas().boundingBox();
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.waitForTimeout(600);
}

// Optional argument: 'extra' (second block only) or the name of a single screenshot to save.
const only = process.argv[2];
if (only !== 'extra') {
  await open('lat=40&lon=0&z=3.2');
  await shot('globo');
  await shot('atajos', () => page.keyboard.press('?'));
  await page.keyboard.press('Escape');
  await shot('busqueda', async () => {
    await page.keyboard.press('/');
    await page.getByRole('textbox', { name: /lugar|place/i }).fill('Gibraltar');
  });
  await page.keyboard.press('Escape');
  await shot('regla', async () => {
    await page.keyboard.press('m');
    await page.waitForTimeout(1000);
    await clickAt(0.4, 0.45);
    await clickAt(0.55, 0.55);
    await clickAt(0.68, 0.42);
  });
  await page.keyboard.press('m');
  await shot('anotaciones', async () => {
    await page.keyboard.press('a');
    await page.getByRole('button', { name: /dibujar área/i }).click();
    await clickAt(0.4, 0.4);
    await clickAt(0.6, 0.42);
    await clickAt(0.52, 0.62);
  });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await shot('temporal', () => page.keyboard.press('t'));
  await page.keyboard.press('t');

  await open('lat=40.4168&lon=-3.7038&z=16&p=55&proj=mercator');
  await shot('edificios');
  await open('lat=40.4168&lon=-3.7038&z=16&proj=mercator&mode=chronolocation');
  await shot('sol', async () => {
    await clickAt(0.5, 0.55);
  });
  await open('lat=25.0805&lon=55.1403&z=13&mode=wayback');
  await shot('wayback', () => page.waitForTimeout(5000));
}
await open('lat=40.4168&lon=-3.7038&z=16&proj=mercator');
await shot('inspector', () => page.mouse.click(640, 393));
await shot('camara', () =>
  page.getByRole('button', { name: /abrir cámara en vivo/i }).click(),
);
await page.keyboard.press('Escape');
await open('lat=40.42&lon=-3.70&z=12&proj=mercator');
await shot('importacion', async () => {
  await page.keyboard.press('w');
  const feature = (name, coordinates, type) => ({
    type: 'Feature',
    properties: { name },
    geometry: { type, coordinates },
  });
  const data = {
    type: 'FeatureCollection',
    features: [
      feature('Punto de observación A', [-3.71, 40.425], 'Point'),
      feature(
        'Recorrido de ejemplo',
        [
          [-3.73, 40.41],
          [-3.7, 40.43],
          [-3.67, 40.42],
        ],
        'LineString',
      ),
    ],
  };
  await page.locator('input[type=file]').setInputFiles({
    name: 'ejemplo.geojson',
    mimeType: 'application/geo+json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await page.getByPlaceholder('Nombre de investigación…').fill('Caso de ejemplo');
  await page.getByRole('button', { name: 'Guardar' }).click();
});
await browser.close();
