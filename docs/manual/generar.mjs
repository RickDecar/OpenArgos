/* global console */
// Builds docs/Manual_OpenArgos.pdf from manual.html. Run from the repository root:
//   node docs/manual/generar.mjs
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const source = pathToFileURL(path.resolve('docs/manual/manual.html')).href;
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(source, { waitUntil: 'networkidle' });
await page.pdf({
  path: 'docs/Manual_OpenArgos.pdf',
  preferCSSPageSize: true,
  printBackground: true,
  outline: true,
  tagged: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate:
    '<div style="width:100%;font-size:8px;color:#667;text-align:center">OpenArgos v2.4.0 — Manual de uso · <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
});
await browser.close();
console.log('docs/Manual_OpenArgos.pdf');
