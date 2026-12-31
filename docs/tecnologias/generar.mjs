/* global console */
// Builds docs/Tecnologias_OpenArgos.pdf from tecnologias.html. Run from the repository root:
//   node docs/tecnologias/generar.mjs
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const source = pathToFileURL(path.resolve('docs/tecnologias/tecnologias.html')).href;
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(source, { waitUntil: 'networkidle' });
await page.pdf({
  path: 'docs/Tecnologias_OpenArgos.pdf',
  preferCSSPageSize: true,
  printBackground: true,
  outline: true,
  tagged: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate:
    '<div style="width:100%;font-size:8px;color:#667;text-align:center">OpenArgos v2.4.0 — Tecnologías y metodologías · <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
});
await browser.close();
console.log('docs/Tecnologias_OpenArgos.pdf');
