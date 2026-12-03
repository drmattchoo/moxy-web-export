// Build the user manual: screenshots of the page with the simulated sensor
// into docs/img/, then docs/manual.html printed to
// docs/Moxy-Data-Export-User-Manual.pdf. Needs Playwright with Chromium.
//   node tools/build-manual.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, fakeFsInit, fakeSerialInit, fillDetails, demoLog, fixture, root } from '../tests/helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const C = require('../src/core.js');
const img = path.join(root, 'docs/img');
fs.mkdirSync(img, { recursive: true });

const { server, base } = await startServer();
const browser = await chromium.launch();
const TIME = new Date(2026, 11, 2, 10, 0, 0);

async function open(query, serial) {
  const context = await browser.newContext({ viewport: { width: 900, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await context.newPage();
  await page.clock.install({ time: TIME });
  await page.addInitScript(fakeFsInit);
  if (serial) await page.addInitScript(fakeSerialInit, serial);
  await page.goto(`${base}/index.html${query}`);
  await page.addStyleTag({ content: '.demo-banner{position:static}' });
  return { context, page };
}
const shot = (page, sel, name) => page.locator(sel).screenshot({ path: path.join(img, name), animations: 'disabled' });
async function connectAndDownload(page) {
  await page.click('#btn-connect');
  await page.locator('#msg3.ok').waitFor({ timeout: 30000 });
  await page.click('#btn-download');
  await page.locator('#results').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('#btn-open-raw').disabled);
}

try {
  // Demo flow: steps 1 to 5
  let { context, page } = await open('?demo=1');
  await fillDetails(page, { date: '2026-12-02' });
  await shot(page, '#step1', '01-details.png');
  await page.click('#btn-folder');
  await shot(page, '#step2', '02-folder.png');
  await page.click('#btn-connect');
  await page.locator('#msg3.ok').waitFor();
  await page.locator('#step3 .reprocess').evaluate((e) => { e.style.display = 'none'; });
  await shot(page, '#step3', '03-connect.png');
  await page.click('#btn-download');
  await page.locator('#results').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('#btn-open-raw').disabled);
  await shot(page, '#step4', '04-download.png');
  await shot(page, '#step5', '05-result.png');
  await context.close();

  // Damaged lines
  ({ context, page } = await open('?demo=1&scenario=damaged'));
  await fillDetails(page, { date: '2026-12-02' });
  await page.click('#btn-folder');
  await connectAndDownload(page);
  await page.evaluate(() => { const r = document.querySelector('#results'); [...r.children].slice(2, 6).forEach((x) => { x.style.display = 'none'; }); });
  await shot(page, '#step4', '06-check-failed.png');
  await context.close();

  // Erase panel (normal path, simulated port)
  ({ context, page } = await open('', { sensor: { log: demoLog(), clockOffsetSeconds: 20 } }));
  await fillDetails(page, { date: '2026-12-02' });
  await page.click('#btn-folder');
  await connectAndDownload(page);
  await page.locator('#step6 summary').click();
  await page.fill('#erase-word', 'erase');
  await shot(page, '#step6', '07-erase.png');
  await context.close();

  // Open a saved raw file
  ({ context, page } = await open(''));
  await fillDetails(page, { date: '2026-12-02' });
  await page.click('#btn-folder');
  await page.setInputFiles('#raw-input', [
    { name: 'raw_gd_20261120_101500.txt', mimeType: 'text/plain', buffer: Buffer.from(fixture('ringbuffer.txt'), 'latin1') },
    { name: 'device_info_20261120_101500.txt', mimeType: 'text/plain', buffer: Buffer.from('firmware: Moxy\nclock_offset_seconds: 12\n') },
  ]);
  await shot(page, '#step3 .reprocess', '09-reprocess.png');
  await context.close();

  // PDF
  const fonts = [['Atkinson Hyperlegible', 400, 'atkinson-400'], ['Atkinson Hyperlegible', 700, 'atkinson-700'],
    ['IBM Plex Mono', 400, 'plexmono-400']].map(([f, w, file]) =>
    `@font-face{font-family:"${f}";font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(path.join(root, 'tools/fonts', file + '.woff2')).toString('base64')}) format("woff2");}`).join('\n');
  const context2 = await browser.newContext();
  const doc = await context2.newPage();
  await doc.goto(`${base}/docs/manual.html`);
  await doc.addStyleTag({ content: fonts });
  await doc.evaluate((v) => document.querySelectorAll('.ver').forEach((e) => { e.textContent = v; }), C.VERSION);
  await doc.evaluate(() => document.fonts.ready);
  await doc.waitForFunction(() => [...document.images].every((i) => i.complete));
  await doc.pdf({ path: path.join(root, 'docs/Moxy-Data-Export-User-Manual.pdf'), format: 'A4', printBackground: true, preferCSSPageSize: true });
  await context2.close();
  console.log('wrote docs/img/*.png and docs/Moxy-Data-Export-User-Manual.pdf');
} finally {
  await browser.close();
  server.close();
}
