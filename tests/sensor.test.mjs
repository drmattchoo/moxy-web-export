// The console protocol (src/sensor.js) against the simulated sensor
// (src/sim.js), in Node with short timings (requirements 4, T5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { demoLog } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { SensorLink, SERIAL_OPTIONS } = require('../src/sensor.js');
const { SimSensor, SimPort } = require('../src/sim.js');

const FAST = { wakeIdleMs: 300, replyIdleMs: 300, exitIdleMs: 200, eraseReplyIdleMs: 500, eraseWaitMs: 50, preCommandMs: 5, tickMs: 20, pauseReportMs: 400 };
const LOG = demoLog().slice(0, 6000);

async function linked(simOptions = {}, portOptions = {}) {
  const sensor = new SimSensor({ log: LOG, delayMin: 0, delayMax: 3, ...simOptions });
  const port = new SimPort(sensor, portOptions);
  const lines = [];
  const link = new SensorLink(port, { timing: FAST, log: (d, t) => lines.push(`${d} ${t}`) });
  await link.open();
  return { sensor, port, link, lines };
}

const dl = (link, o = {}) => link.download({ quietMs: 400, silenceMs: 1500, ...o });

test('opens 115200 8N1 with DTR and RTS, wakes, reads info, downloads every byte', async () => {
  const { sensor, port, link } = await linked();
  assert.deepEqual(port.openOptions, SERIAL_OPTIONS);
  assert.deepEqual(port.signals, { dataTerminalReady: true, requestToSend: true });
  assert.ok(await link.wake());
  assert.equal((await link.command('ver')).text, 'FW Part Number: 1234567 v1.3\n LUT Part Number: SIM0000 v0.0.4');
  assert.equal((await link.command('batt')).text, 'battery value: 1008\nbattery state: BATTERY_GOOD', 'no echo: nothing cut off');
  assert.match((await link.command('time')).text, /^yyyy-dd-mm hour:min:sec\n\d{4}-\d{1,2}-\d{1,2} \d{1,2}:\d{2}:\d{2}$/);
  const r = await dl(link);
  assert.equal(r.reason, 'prompt');
  assert.ok(r.endedWithPrompt);
  assert.equal(Buffer.from(r.bytes).toString('latin1'), `\r\n${LOG}\r\n>`);
  assert.ok(r.chunkCount > 5, 'arrives in pieces');
  await link.close();
  assert.deepEqual(sensor.commands, ['', 'ver', 'batt', 'time', 'gd', 'exit']);
});

test('only allowed commands can be sent; cd only through erase()', async () => {
  const { sensor, link } = await linked();
  for (const bad of ['cd', 'set time', 'rm', 'gd2', 'VER']) {
    await assert.rejects(link.send(bad), /not allowed|erase step/);
  }
  await assert.rejects(link.erase('yes'), /typed confirmation/);
  assert.deepEqual(sensor.commands, []);
  assert.equal(sensor.erased, false);
  await link.close();
});

test('an early ">" followed by more data does not end the download', async () => {
  const { link } = await linked({ earlyPromptAt: 0.5, earlyPromptMs: 250 });
  await link.wake();
  const r = await dl(link);
  assert.ok(r.endedWithPrompt);
  assert.equal(r.afterEnd.length, 1);
  assert.equal(Buffer.from(r.bytes).toString('latin1').replace('>', ''), `\r\n${LOG}\r\n>`);
  await link.close();
});

test('a pause without a prompt shorter than the silence limit does not end it', async () => {
  const { link } = await linked({ pauseAt: 0.3, pauseMs: 900 });
  await link.wake();
  const r = await dl(link);
  assert.ok(r.endedWithPrompt);
  assert.equal(r.bytes.length, LOG.length + 5);
  assert.ok(r.pauses.some((p) => p.ms >= 800));
});

test('no end prompt: ends after the silence limit, not complete', async () => {
  const { link } = await linked({ noEndPrompt: true });
  await link.wake();
  const r = await dl(link);
  assert.equal(r.reason, 'silence');
  assert.equal(r.endedWithPrompt, false);
  assert.equal(r.bytes.length, LOG.length + 2);
});

test('unplug mid-download: partial bytes returned, reason unplugged', async () => {
  const { link } = await linked({ unplugAt: 0.5 });
  await link.wake();
  const r = await dl(link);
  assert.equal(r.reason, 'unplugged');
  assert.ok(r.bytes.length > 100 && r.bytes.length < LOG.length);
  await assert.rejects(link.command('ver'), /closed|unplugged/);
});

test('stop button ends the download as not complete', async () => {
  const { link } = await linked({ delayMin: 20, delayMax: 30 });
  await link.wake();
  const stop = { requested: false };
  setTimeout(() => { stop.requested = true; }, 100);
  const r = await dl(link, { stop });
  assert.equal(r.reason, 'stopped');
  assert.ok(!r.endedWithPrompt);
  await link.close();
});

test('silent sensor: wake tries 5 times and gives up', async () => {
  const { sensor, link } = await linked({ silent: true });
  assert.equal(await link.wake(), false);
  assert.deepEqual(sensor.commands, ['', '', '', '', '']);
  await link.close();
});

test('busy port: open fails with code busy', async () => {
  const sensor = new SimSensor({ log: LOG });
  const link = new SensorLink(new SimPort(sensor, { busy: true }), { timing: FAST });
  await assert.rejects(link.open(), (e) => e.code === 'busy');
});

test('erase: wake, cd, wait, exit', async () => {
  const { sensor, link } = await linked();
  await link.wake();
  const r = await link.erase('erase');
  assert.equal(r.text, 'Memory cleared');
  assert.ok(sensor.erased);
  assert.deepEqual(sensor.commands, ['', '', 'cd', 'exit']);
  const again = await dl(link);
  assert.equal(Buffer.from(again.bytes).toString('latin1'), '\r\n\r\n>');
  await link.close();
});

test('open: retries while the port is briefly busy, then works', async () => {
  const sensor = new SimSensor({ log: LOG });
  const lines = [];
  const link = new SensorLink(new SimPort(sensor, { busyTimes: 2 }), { timing: { ...FAST, openRetryMs: 10 }, log: (d, t) => lines.push(t) });
  await link.open();
  assert.ok(await link.wake());
  assert.equal(lines.filter((l) => /open attempt \d failed: NetworkError/.test(l)).length, 2);
  assert.ok(lines.some((l) => /port chosen: USB vendor 0x16c0 product 0x0483/.test(l)));
  await link.close();
});

test('open: gives up after 3 tries with the browser message; notes a non-USB port', async () => {
  const sensor = new SimSensor({ log: LOG });
  const link = new SensorLink(new SimPort(sensor, { busy: true, info: {} }), { timing: { ...FAST, openRetryMs: 10 } });
  await assert.rejects(link.open(), (e) => e.code === 'busy' && /NetworkError: Failed to open serial port/.test(e.detail) && e.isUsb === false);
});

test('open: a port this page left open is closed and reopened', async () => {
  const sensor = new SimSensor({ log: LOG });
  const port = new SimPort(sensor);
  await port.open({ baudRate: 115200 });
  const link = new SensorLink(port, { timing: FAST });
  await link.open();
  assert.ok(await link.wake());
  await link.close();
});
