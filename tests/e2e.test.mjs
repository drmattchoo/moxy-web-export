// End-to-end tests of index.html in headless Chromium (requirements T6, T7).
// The page runs either in demo mode or in normal mode with navigator.serial
// replaced by the simulated sensor; the folder picker is an in-memory fake.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  startServer, fakeFsInit, fakeSerialInit, readFiles, fillDetails, fixture, demoLog,
} from './helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const core = require('../src/core.js');

let server, base, browser;
before(async () => {
  ({ server, base } = await startServer());
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

const TODAY = new Date(2026, 10, 20, 12, 0, 0);   // 20 Nov 2026, local time

async function openPage({ query = '', serial = null, width = 1280, scheme = 'light', time = TODAY, fsInit = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e));
  await page.clock.install({ time });
  if (fsInit) await page.addInitScript(fakeFsInit);
  if (serial) await page.addInitScript(fakeSerialInit, serial);
  await page.goto(`${base}/index.html${query}`);
  return { page, context, errors };
}

const msg = (page, id) => page.locator(`#${id}`).innerText();

async function ready(page, details) {
  await fillDetails(page, details);
  await page.click('#btn-folder');
  await page.locator('#folder-some').waitFor();
}

async function connect(page) {
  await page.click('#btn-connect');
  await page.locator('#msg3.ok, #msg3.error').waitFor({ timeout: 30000 });
}

async function downloadAndWait(page) {
  await page.click('#btn-download');
  await page.locator('#results').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('#btn-open-raw').disabled);
}

const sensor = (extra = {}) => ({ sensor: { log: demoLog(), clockOffsetSeconds: 20, ...extra } });

test('unsupported browser shows only the message', async () => {
  const { page, context } = await openPage({ fsInit: false });
  await page.addInitScript(() => { delete window.showDirectoryPicker; });
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'serial', { get: () => undefined, configurable: true }); delete Navigator.prototype.serial; });
  await page.reload();
  assert.equal(await page.locator('#unsupported').innerText(), 'Open this page in Google Chrome or Microsoft Edge on a computer.');
  assert.ok(await page.locator('#app').isHidden());
  await context.close();
});

test('demo mode: full flow, labels everywhere, erase off', async () => {
  const { page, context, errors } = await openPage({ query: '?demo=1', time: new Date(2026, 11, 2, 10, 0, 0) });
  try {
    await page.getByText('Demo mode: simulated sensor').first().waitFor();
    assert.ok(await page.locator('#step2').evaluate((e) => e.classList.contains('locked')));
    await ready(page, { date: '2026-12-02' });
    assert.equal(await page.locator('#folder-name').innerText(), 'DEMO_2026-12-02_VO2-A_P007');
    await connect(page);
    assert.match(await msg(page, 'msg3'), /Connected to the simulated sensor/);
    assert.equal(await page.locator('#i-firmware').innerText(), 'Simulated sensor');
    assert.match(await page.locator('#clock-msg').innerText(), /more than 2 minutes/);
    await downloadAndWait(page);
    assert.match(await page.locator('#check-box h3').innerText(), /passed/);
    assert.match(await msg(page, 'msg4'), /all 2,034 data rows/);
    assert.equal(await page.locator('#t-sessions tbody tr').count(), 5);
    assert.match(await page.locator('#t-sessions').innerText(), /2026-10-28 08:00:00[\s\S]*short/);
    assert.match(await page.locator('#t-sessions thead').innerText(), /Start, corrected/);
    assert.match(await page.locator('#t-days').innerText(), /Wed 28 Oct 2026\s+474\s/);
    assert.match(await page.locator('#result-line').innerText(), /Saved 5 sessions \(2,034 rows\) to Moxy exports\/DEMO_2026-12-02_VO2-A_P007/);

    const files = await readFiles(page);
    const names = Object.keys(files).map((k) => k.split('/')[1]).sort();
    assert.ok(Object.keys(files).every((k) => k.startsWith('DEMO_2026-12-02_VO2-A_P007/')));
    assert.deepEqual(names.filter((n) => n.startsWith('session_')), [
      'session_2026-10-27_090501.csv', 'session_2026-10-27_142000.csv', 'session_2026-10-28_080000_short.csv',
      'session_2026-10-28_160210.csv', 'session_2026-11-18_103000.csv']);
    for (const [k, v] of Object.entries(files)) {
      const first = v.toString('latin1').split(/\r?\n/)[0];
      assert.match(first, /Simulated sensor/, `first line of ${k}`);
    }
    const raw = Object.entries(files).find(([k]) => k.includes('raw_gd_'))[1].toString('latin1');
    assert.equal(raw, 'Simulated sensor\r\n\r\n' + demoLog() + '\r\n>');

    await page.locator('#step6 summary').click();
    assert.ok(await page.locator('#btn-erase').isDisabled());
    assert.match(await page.locator('#erase-conditions').innerText(), /erase is turned off in demo mode/);
    assert.deepEqual(await page.evaluate(() => window.__fs.overwrites), []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('real path with simulated sensor: files match core, erase guarded and works once', async () => {
  const { page, context, errors } = await openPage({ serial: sensor() });
  try {
    await ready(page);
    await connect(page);
    assert.match(await msg(page, 'msg3'), /Sensor connected/);
    assert.match(await page.locator('#i-firmware').innerText(), /FW Part Number: 1234567 v1.3/);
    assert.match(await page.locator('#i-offset').innerText(), /20 seconds ahead/);
    // erase locked before a download
    await page.locator('#step6 summary').click();
    assert.ok(await page.locator('#btn-erase').isDisabled());
    await downloadAndWait(page);
    const files = await readFiles(page);
    const get = (re) => Object.entries(files).find(([k]) => re.test(k));
    const [rawKey, rawBuf] = get(/raw_gd_/);
    assert.ok(rawKey.startsWith('2026-11-20_VO2-A_P007/'));
    assert.equal(rawBuf.toString('latin1'), '\r\n' + demoLog() + '\r\n>');
    // every CSV matches what core produces from the same bytes
    const fw = 'FW Part Number: 1234567 v1.3\n LUT Part Number: SIM0000 v0.0.4';
    const a = core.analyse(new Uint8Array(rawBuf), { year: 2026, referenceDate: { year: 2026, month: 11, day: 20 }, clockOffsetSeconds: 20 });
    for (const s of a.sessions) assert.equal(get(new RegExp(s.fileName))[1].toString('utf8'), core.sessionCsv(s, fw));
    assert.equal(get(/all_rows_/)[1].toString('utf8'), core.allRowsCsv(a, fw));
    const info = get(/device_info_/)[1].toString('utf8').split('\n');
    assert.deepEqual(info.map((l) => l.split(':')[0]).slice(0, 9), ['firmware', ' LUT Part Number', 'device_clock', '2026-20-11 12', 'battery', 'battery state', 'update_mode', 'port', 'script']);
    assert.match(info.join('\n'), /clock_offset_seconds: \+20\n$/);
    assert.match(info.join('\n'), /port: USB vendor 0x16c0 product 0x0483/);
    const report = get(/check_report_/)[1].toString('utf8');
    assert.match(report, /Accounting check: PASSED/);
    assert.match(report, /Unaccounted data rows: 0/);

    // erase: needs the typed word
    const conds = await page.locator('#erase-conditions li.met').count();
    assert.equal(conds, 5);
    assert.ok(await page.locator('#btn-erase').isDisabled());
    await page.fill('#erase-word', 'erase');
    assert.ok(await page.locator('#btn-erase').isEnabled());
    await page.click('#btn-erase');
    await page.locator('#msg6.ok').waitFor({ timeout: 30000 });
    assert.match(await msg(page, 'msg6'), /Erase finished/);
    const sim = await page.evaluate(() => ({ erased: window.__serial.port.sensor.erased, commands: window.__serial.port.sensor.commands }));
    assert.ok(sim.erased);
    assert.ok(sim.commands.every((c) => ['', 'ver', 'time', 'batt', 'um', 'gd', 'exit', 'cd'].includes(c)), sim.commands.join());
    assert.equal(sim.commands.filter((c) => c === 'cd').length, 1);
    // the second gd (check read) came before cd
    assert.ok(sim.commands.lastIndexOf('gd') < sim.commands.indexOf('cd'));
    // locked again
    assert.ok(await page.locator('#btn-erase').isDisabled());
    assert.equal(await page.locator('#erase-conditions li.met').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('erase refuses when the sensor holds different rows; nothing erased', async () => {
  const { page, context } = await openPage({ serial: sensor() });
  try {
    await ready(page);
    await connect(page);
    await downloadAndWait(page);
    await page.evaluate(() => {
      const s = window.__serial.port.sensor;
      const extra = new TextEncoder().encode('11-19,9:0:0,50,50,12.00,0\r\n');
      const next = new Uint8Array(s.log.length + extra.length);
      next.set(s.log); next.set(extra, s.log.length);
      s.log = next;
    });
    await page.locator('#step6 summary').click();
    await page.fill('#erase-word', 'erase');
    await page.click('#btn-erase');
    await page.locator('#msg6.error').waitFor({ timeout: 30000 });
    assert.match(await msg(page, 'msg6'), /does not hold exactly the rows that were saved.*Nothing was erased/);
    assert.equal(await page.evaluate(() => window.__serial.port.sensor.erased), false);
    assert.ok(!(await page.evaluate(() => window.__serial.port.sensor.commands)).includes('cd'));
  } finally {
    await context.close();
  }
});

test('lines that could not be read: listed, red check, erase blocked', async () => {
  const { page, context } = await openPage({ serial: { sensor: { log: fixture('ringbuffer.txt'), clockOffsetSeconds: 0 } } });
  try {
    await ready(page);
    await connect(page);
    await downloadAndWait(page);
    assert.match(await msg(page, 'msg4'), /Some lines could not be read\. They are listed below and in the check report\. Do not erase the sensor; send the folder to the maintainer\./);
    assert.match(await page.locator('#check-box h3').innerText(), /failed/);
    assert.match(await page.locator('#res-problems').innerText(), /Lines that could not be read \(6\)/);
    assert.match(await page.locator('#res-problems').innerText(), /99-99,1:1:1/);
    // short 28 October recording exported
    assert.match(await page.locator('#t-sessions').innerText(), /2026-10-28 08:00:00/);
    const files = await readFiles(page);
    assert.ok(Object.keys(files).some((k) => k.endsWith('session_2026-10-28_080000_short.csv')));
    await page.locator('#step6 summary').click();
    assert.ok(await page.locator('#btn-erase').isDisabled());
    assert.ok(await page.locator('#erase-word').isDisabled());
  } finally {
    await context.close();
  }
});

test('messages: no port picked, policy, busy, no answer', async () => {
  for (const [opts, re] of [
    [{ pick: 'none', pickDelayMs: 900 }, /^No sensor selected\. Click Connect sensor and choose the Moxy\.$/],
    [{ pick: 'policy' }, /^Your computer's settings block this page from using the sensor\. Ask IT to allow it for this site\.$/],
    [{ busy: true }, /^The sensor is in use by another program\. Close GoldenCheetah or any virtual machine, then try again\.\n[\s\S]*close every other tab[\s\S]*Browser message: NetworkError: Failed to open serial port\./],
    [{ busy: true, info: {} }, /^The sensor is in use by another program\.[\s\S]*not a USB port/],
    [{ sensor: { silent: true } }, /^The sensor did not answer\. Unplug it, press its button once, plug it back in and try again\. Use a data cable, not a charge-only cable\.$/],
  ]) {
    const { page, context } = await openPage({ serial: opts });
    try {
      await ready(page);
      await page.click('#btn-connect');
      await page.locator('#msg3.error, #msg3 .error').first().waitFor({ timeout: 30000 });
      assert.match(await msg(page, 'msg3'), re);
    } finally {
      await context.close();
    }
  }
});

test('port briefly busy after a replug: connects on a retry', async () => {
  const { page, context } = await openPage({ serial: { ...sensor(), busyTimes: 1 } });
  try {
    await ready(page);
    await connect(page);
    assert.match(await msg(page, 'msg3'), /Sensor connected/);
    assert.match(await page.locator('#console').textContent(), /open attempt 1 failed: NetworkError/);
  } finally {
    await context.close();
  }
});

test('unplug during download: partial raw saved, messages, erase blocked', async () => {
  const { page, context } = await openPage({ serial: sensor({ unplugAt: 0.5 }) });
  try {
    await ready(page);
    await connect(page);
    await page.click('#btn-download');
    await page.locator('#results').waitFor({ timeout: 30000 });
    assert.match(await msg(page, 'msg3'), /^The sensor was unplugged\. Plug it back in and click Connect sensor\.$/);
    assert.match(await msg(page, 'msg4'), /The download stopped before the sensor said it had finished\. The files were saved, but do not erase the sensor\. Connect and download again\./);
    const files = await readFiles(page);
    const raw = Object.entries(files).find(([k]) => k.includes('raw_gd_'))[1];
    assert.ok(raw.length > 1000 && raw.length < demoLog().length);
    await page.locator('#step6 summary').click();
    assert.ok(await page.locator('#btn-erase').isDisabled());
  } finally {
    await context.close();
  }
});

test('early ">" and a pause mid-download: nothing lost, reported', async () => {
  const { page, context } = await openPage({ serial: sensor({ earlyPromptAt: 0.4, earlyPromptMs: 1500, pauseAt: 0.7, pauseMs: 5000 }) });
  try {
    await ready(page);
    await connect(page);
    await downloadAndWait(page);
    assert.match(await msg(page, 'msg4'), /all 2,034 data rows/);
    const text = await page.locator('#check-box').innerText();
    assert.match(text, /more data after an apparent end \(1 time\)/);
    assert.match(text, /paused 2 times/);
    assert.match(text, /started with a stray ">"/);
    const raw = Object.entries(await readFiles(page)).find(([k]) => k.includes('raw_gd_'))[1].toString('latin1');
    assert.equal(raw.replace('>', ''), '\r\n' + demoLog() + '\r\n>');
  } finally {
    await context.close();
  }
});

test('no end prompt: download ends after silence, files saved, erase blocked', async () => {
  const { page, context } = await openPage({ serial: { sensor: { log: fixture('noprompt.txt').slice(3), clockOffsetSeconds: 0, noEndPrompt: true } } });
  try {
    await ready(page);
    await page.locator('#step7 summary').click();
    await page.fill('#s-silence', '5');
    await page.locator('#s-silence').dispatchEvent('change');
    await connect(page);
    await downloadAndWait(page);
    assert.match(await msg(page, 'msg4'), /The download stopped before the sensor said it had finished/);
    assert.match(await page.locator('#result-line').innerText(), /Saved 1 session \(80 rows\)/);
  } finally {
    await context.close();
  }
});

test('folder exists, 0 sessions, folder permission lost, folder blocked by policy', async () => {
  const { page, context } = await openPage({ serial: { sensor: { log: '', clockOffsetSeconds: 0 } } });
  try {
    await ready(page);
    await connect(page);
    await downloadAndWait(page);
    assert.match(await msg(page, 'msg4'), /No recordings were found\. The raw file was saved; send it to the maintainer\. Do not erase the sensor\./);
    await page.click('#btn-download');
    await page.locator('#msg4.error').waitFor();
    assert.equal(await msg(page, 'msg4'), 'A folder with this name already exists. Change the participant code or date.');
    await page.evaluate(() => { window.__fs.permission = 'prompt'; });
    await page.fill('#f-part', 'P008');
    await page.click('#btn-download');
    await page.locator('#msg4.error').waitFor();
    assert.equal(await msg(page, 'msg4'), 'Allow access to the save folder again.');
    assert.ok(await page.locator('#btn-folder-allow').isVisible());
    await page.click('#btn-folder-allow');
    assert.match(await msg(page, 'msg2'), /Save folder ready/);
    await page.evaluate(() => { window.__fs.picker = 'policy'; });
    await page.click('#btn-folder-change');
    assert.equal(await msg(page, 'msg2'), "Your computer's settings block this page from saving files. Ask IT to allow it for this site.");
  } finally {
    await context.close();
  }
});

test('open a saved raw file: checked and exported without the sensor', async () => {
  const { page, context } = await openPage({ serial: sensor() });
  try {
    await ready(page);
    await page.setInputFiles('#raw-input', [
      { name: 'raw_gd_20261120_101500.txt', mimeType: 'text/plain', buffer: Buffer.from(fixture('ringbuffer.txt'), 'latin1') },
      { name: 'device_info_20261120_101500.txt', mimeType: 'text/plain', buffer: Buffer.from('firmware: Moxy FW 9\nSN 1\ndevice_clock: x\nbattery: b\nupdate_mode: u\nport: p\nscript: s\ndownloaded_at: d\ncomputer_clock: c\nclock_offset_seconds: -300\n') },
    ]);
    assert.equal(await page.locator('#r-date').inputValue(), '2026-11-20');
    await page.click('#btn-check-raw');
    await page.locator('#results').waitFor();
    assert.match(await page.locator('#res-source').innerText(), /Saved raw file raw_gd_20261120_101500\.txt/);
    assert.match(await page.locator('#t-sessions thead').innerText(), /Start, corrected/);
    const files = await readFiles(page);
    const keys = Object.keys(files);
    assert.ok(keys.every((k) => /^2026-11-20_VO2-A_P007_reprocessed_\d{8}_\d{6}\//.test(k)), keys.join());
    const raw = Object.entries(files).find(([k]) => k.endsWith('/raw_gd_20261120_101500.txt'))[1];
    assert.equal(raw.toString('latin1'), fixture('ringbuffer.txt'));
    const s = Object.entries(files).find(([k]) => k.endsWith('session_2026-10-27_090501.csv'))[1].toString();
    assert.match(s.split('\n')[0], /^# Moxy FW 9 \| SN 1 \| Moxy Data Export v/);
    // the erase guard ignores re-processed files
    await page.locator('#step6 summary').click();
    assert.equal(await page.locator('#erase-conditions li.met').count(), 0);
  } finally {
    await context.close();
  }
});

test('layout: no horizontal page scroll at 1280 and 400 px, light and dark', async () => {
  for (const width of [1280, 400]) {
    for (const scheme of ['light', 'dark']) {
      const { page, context } = await openPage({ query: '?demo=1&scenario=damaged', width, scheme, time: new Date(2026, 11, 2, 10, 0, 0) });
      try {
        await ready(page, { date: '2026-12-02' });
        await connect(page);
        await downloadAndWait(page);
        await page.locator('#step6 summary').click();
        await page.locator('#step7 summary').click();
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 0, `${width}px ${scheme}: page is ${over}px too wide`);
      } finally {
        await context.close();
      }
    }
  }
});
