// Unit tests for src/core.js on synthetic data (requirements T4, R1-R4, C2-C6, 7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture } from './helpers.mjs';

const require = createRequire(import.meta.url);
const C = require('../src/core.js');

const bytes = (s) => C.latin1ToBytes(s);
const run = (text, opts = {}) => C.analyse(bytes(text), {
  year: 2026, referenceDate: { year: 2026, month: 11, day: 20 }, ...opts,
});
const csvRows = (a) => a.rows.map((r) => [r.date, r.time, ...r.fields].join(','));

test('every line is classified and the kinds add up (C2)', () => {
  for (const [name, year, ref] of [
    ['realformat.txt', 2026, { year: 2026, month: 11, day: 20 }],
    ['ringbuffer.txt', 2026, { year: 2026, month: 11, day: 20 }],
    ['rollover.txt', 2027, { year: 2027, month: 1, day: 2 }],
    ['edgecases.txt', 2026, { year: 2026, month: 11, day: 20 }],
    ['nodata.txt', 2026, { year: 2026, month: 11, day: 20 }],
    ['noprompt.txt', 2026, { year: 2026, month: 11, day: 20 }],
  ]) {
    const a = C.analyse(bytes(fixture(name)), { year, referenceDate: ref });
    const sum = C.KINDS.reduce((n, k) => n + a.counts[k], 0);
    assert.equal(sum, a.lineCount, name);
    assert.equal(a.rows.length, a.counts.data, name);
    assert.equal(a.sessions.reduce((n, s) => n + s.rows.length, 0), a.counts.data, name);
    assert.equal(a.rejected.length, a.counts.rejected, name);
  }
});

test('line kinds', () => {
  const k = (s) => C.readLine(s).kind;
  assert.equal(k(''), 'blank');
  assert.equal(k('  \t'), 'blank');
  assert.equal(k(',,,,,'), 'delimiter');
  assert.equal(k(' ,,,,,'), 'delimiter');
  assert.equal(k('>'), 'prompt');
  assert.equal(k(' >> '), 'prompt');
  assert.equal(k('gd'), 'echo');
  assert.equal(k('>gd'), 'echo');
  assert.equal(k('ERR'), 'other');
  assert.equal(k('mm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct'), 'header');
  assert.equal(k('Moxy 2'), 'rejected');
  assert.equal(k('10-27,9:5:3,61,62,12.31,0'), 'data');
});

test('tolerant reading of data lines (R1, R2)', () => {
  const r = (s) => C.readLine(s);
  assert.deepEqual(r('10-27,9:5:3,61,62,12.31,0').fields, ['61', '62', '12.31', '0']);
  assert.deepEqual(r('  10-27 , 9:5:3 , 61 ,"62", " 12.31",0  ').fields, ['61', '62', ' 12.31', '0']);
  assert.deepEqual(r('"10-27","9:5:3","61"').fields, ['61']);
  const stray = r('> 10-27,9:5:3,61,62,12.31,0');
  assert.equal(stray.kind, 'data');
  assert.ok(stray.stray);
  assert.deepEqual(r('10-27,9:5:3').fields, []);
  assert.deepEqual(r('10-27,9:5:3,1,2,3,4,5,6,7').fields, ['1', '2', '3', '4', '5', '6', '7']);
  // numbers are kept as written, not converted
  assert.deepEqual(r('10-27,9:5:3,061,62.0,12.310,0').fields, ['061', '62.0', '12.310', '0']);
});

test('impossible dates and times are rejected with a reason (R3)', () => {
  const a = run('2-30,1:0:0,1\r\n13-1,1:0:0,1\r\n0-1,1:0:0,1\r\n1-0,1:0:0,1\r\n4-31,1:0:0,1\r\n1-1,25:0:0,1\r\n1-1,24:0:0,1\r\n1-1,1:60:0,1\r\n1-1,1:0:60,1\r\n');
  assert.equal(a.counts.data, 0);
  assert.equal(a.counts.rejected, 9);
  assert.deepEqual(a.rejected.map((x) => x.line), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.match(a.rejected[0].reason, /impossible date 2-30/);
  assert.match(a.rejected[5].reason, /impossible time 25:0:0/);
});

test('lines that look like data but cannot be read are never skipped (C4)', () => {
  const a = run('gd\r\n10-27,9:5\r\n10/27/2026,09:05:01,1\r\n1O-27,9:5:3,1\r\n10-27;9:5:3;1\r\ncaf\xe9 1\r\n>');
  assert.equal(a.counts.rejected, 5);
  assert.deepEqual(a.rejected.map((x) => x.line), [2, 3, 4, 5, 6]);
  assert.equal(a.rejected[4].text, 'caf\\xe9 1');
});

test('ring buffer is sorted by time; duplicate timestamps keep file order (R4)', () => {
  const a = run('10-28,8:0:2,b,0,0,0\r\n10-28,8:0:0,a,0,0,0\r\n10-27,9:0:0,z,0,0,0\r\n10-28,8:0:2,c,0,0,0\r\n');
  assert.deepEqual(a.rows.map((r) => r.fields[0]), ['z', 'a', 'b', 'c']);
  assert.equal(a.duplicates, 1);
});

test('non-padded dates and times are zero-padded in the output', () => {
  const a = run('1-2,3:4:5,1,2,3,4\r\n');
  assert.deepEqual(csvRows(a), ['2026-01-02,03:04:05,1,2,3,4,']);
});

test('4, 5 and more fields; extra fields kept in the all-rows file', () => {
  const a = run('10-1,1:0:0,1,2,3,4\r\n10-1,1:0:2,1,2,3,4,5\r\n10-1,1:0:4,1,2,3,4,5,6,7\r\n10-1,1:0:6,1,2\r\n');
  assert.deepEqual(csvRows(a), [
    '2026-10-01,01:00:00,1,2,3,4,', '2026-10-01,01:00:02,1,2,3,4,5',
    '2026-10-01,01:00:04,1,2,3,4,5', '2026-10-01,01:00:06,1,2,,,']);
  assert.deepEqual(a.moreLines, [3]);
  assert.deepEqual(a.fewerLines, [4]);
  const all = C.allRowsCsv(a, 'FW').split('\n');
  assert.equal(all[2], C.ALL_ROWS_HEADER);
  assert.equal(all[5], '2026-10-01,01:00:04,1,2,3,4,5,6;7,1,3');
});

test('year: later than the download date gets the year before, counted (7.1)', () => {
  const a = run('11-20,9:0:0,1\r\n11-21,9:0:0,1\r\n11-22,9:0:0,1\r\n12-31,9:0:0,1\r\n');
  assert.deepEqual(a.rows.map((r) => r.date), ['2025-11-22', '2025-12-31', '2026-11-20', '2026-11-21']);
  assert.deepEqual(a.movedLines, [3, 4]);
  assert.equal(a.settings.cutoff, '2026-11-21');
});

test('year: a sensor clock ahead of the computer widens the allowance', () => {
  const a = run('11-22,9:0:0,1\r\n11-23,9:0:0,1\r\n', { clockOffsetSeconds: 2 * 86400 });
  assert.deepEqual(a.rows.map((r) => r.date), ['2025-11-23', '2026-11-22']);
  assert.equal(C.allowanceDays(null), 1);
  assert.equal(C.allowanceDays(-500), 1);
  assert.equal(C.allowanceDays(3600), 1);
  assert.equal(C.allowanceDays(86401), 2);
});

test('year: session across New Year stays one session', () => {
  const a = C.analyse(bytes(fixture('rollover.txt')), { year: 2027, referenceDate: { year: 2027, month: 1, day: 2 } });
  const ny = a.sessions.find((s) => s.start === '2026-12-31 23:58:00');
  assert.ok(ny);
  assert.equal(ny.rows.length, 120);
  assert.equal(ny.end, '2027-01-01 00:01:58');
  assert.ok(a.sessions.some((s) => s.start === '2027-01-03 08:00:00'), 'tomorrow keeps this year');
  assert.ok(a.sessions.some((s) => s.start === '2026-10-30 07:00:00'), 'future month-day moved back');
});

test('29 February: kept in a leap year, reported otherwise, never dropped', () => {
  assert.deepEqual(csvRows(C.analyse(bytes('2-29,1:0:0,1\r\n'), { year: 2028, referenceDate: { year: 2028, month: 3, day: 1 } })),
    ['2028-02-29,01:00:00,1,,,,']);
  const a = run('2-29,1:0:0,1\r\n');
  assert.equal(a.counts.rejected, 1);
  assert.match(a.rejected[0].reason, /29 February does not exist in 2026/);
  // non-leap year of recording, but the date is moved back into a leap year
  const b = C.analyse(bytes('2-29,1:0:0,1\r\n'), { year: 2025, referenceDate: { year: 2025, month: 1, day: 10 } });
  assert.deepEqual(csvRows(b), ['2024-02-29,01:00:00,1,,,,']);
});

test('sessions: split on gaps over 30 minutes; exactly 30 stays; short ones kept (7.2)', () => {
  const a = C.analyse(bytes(fixture('ringbuffer.txt')), { year: 2026, referenceDate: { year: 2026, month: 11, day: 20 } });
  const byStart = Object.fromEntries(a.sessions.map((s) => [s.start, s]));
  assert.equal(byStart['2026-10-28 16:00:00'].rows.length, 60, 'gaps of 30:00 and 29:59 stay inside');
  const short = byStart['2026-10-28 08:00:00'];
  assert.equal(short.rows.length, 12);
  assert.ok(short.short);
  assert.equal(short.fileName, 'session_2026-10-28_080000_short.csv');
  assert.equal(a.perDay.find((d) => d.date === '2026-10-28').rows, 72, 'rows per day (C6)');
  const g = C.analyse(bytes('1-1,1:0:0,1\r\n1-1,1:30:0,1\r\n1-1,2:0:1,1\r\n'), { year: 2026, referenceDate: { year: 2026, month: 2, day: 1 }, minRows: 1 });
  assert.deepEqual(g.sessions.map((s) => s.rows.length), [2, 1]);
});

test('field and byte edge cases', () => {
  const a = C.analyse(bytes(fixture('edgecases.txt')), { year: 2026, referenceDate: { year: 2026, month: 11, day: 20 } });
  const rows = csvRows(a);
  assert.ok(rows.includes('2026-10-20,10:00:08,48,50,12.00,0,caf�'));
  assert.ok(rows.includes('2026-10-20,10:00:06,a"b,50,12.00,0,'));
  assert.ok(rows.includes('2026-10-20,10:00:18,47,50,12.00,0,'), 'form feed splits lines like Python');
  assert.ok(rows.includes('2026-10-20,10:00:28,48,50,12.00,0,'), 'stray > read');
  assert.ok(rows.includes('2026-10-20,10:00:32,48,50,12.00,0,'), 'quoted date and time');
  assert.ok(rows.includes('2026-10-20,10:00:36,,,,,'), 'no fields');
  assert.equal(a.counts.rejected, 0);
  assert.deepEqual(a.other.map((o) => o.text), ['\\xff\\xfe\\xfd']);
});

test('splitLines matches Python str.splitlines', () => {
  assert.deepEqual(C.splitLines(''), []);
  assert.deepEqual(C.splitLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(C.splitLines('a\rb\nc'), ['a', 'b', 'c']);
  assert.deepEqual(C.splitLines('\r\n'), ['']);
  assert.deepEqual(C.splitLines('a\r\r\nb'), ['a', '', 'b']);
  assert.deepEqual(C.splitLines('a\fb\x1cc\x1dd\x1ee\vf'), ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('accounting check (C5) and the check report', () => {
  const a = C.analyse(bytes(fixture('ringbuffer.txt')), { year: 2026, referenceDate: { year: 2026, month: 11, day: 20 } });
  const good = { allRows: a.counts.data, sessionRows: a.counts.data, rawOk: true };
  let acc = C.accounting(a, good);
  assert.equal(acc.ok, false, 'rejected lines fail the check');
  assert.equal(acc.mismatch, false);
  assert.equal(acc.unaccounted, 0);
  acc = C.accounting(a, { ...good, sessionRows: a.counts.data - 1 });
  assert.equal(acc.mismatch, true);
  assert.equal(acc.unaccounted, 1);
  const clean = C.analyse(bytes(fixture('noprompt.txt')), { year: 2026, referenceDate: { year: 2026, month: 11, day: 20 } });
  assert.equal(C.accounting(clean, { allRows: 80, sessionRows: 80, rawOk: true }).ok, true);

  const report = C.checkReport(a, { mode: 'sensor', firmware: 'FW 1\r\nSN 2', sourceName: 'raw_gd_x.txt', folder: 'f', createdAt: 't', written: good, clockOffsetSeconds: -400, download: null, files: [] });
  assert.match(report, /^Moxy Data Export v[\d.]+: check report\n/);
  assert.match(report, /Accounting check: FAILED/);
  assert.match(report, /Firmware: +FW 1 \| SN 2/);
  assert.match(report, /line 158: impossible date 99-99/);
  assert.match(report, /Wed 28 Oct 2026 +72/);
  assert.match(report, /Rows given the previous year \(40\)/);
  assert.match(report, /start on computer clock about 2026-10-27 09:11:41/);
  assert.match(report, /session_2026-10-28_080000_short\.csv/);
});

test('session CSV format matches moxy_dump.py (8.3)', () => {
  const a = run('10-27,9:5:1,62,62,12.33,0\r\n');
  assert.equal(C.sessionCsv(a.sessions[0], 'FW 2.1\r\nSN 1'),
    `# FW 2.1 | SN 1 | ${C.TOOL}\n# year assumed from --year / today's date; device log stores mm-dd only\n` +
    'date,time,smo2_live,smo2_avg,thb,lap,extra\n2026-10-27,09:05:01,62,62,12.33,0,\n');
  assert.equal(C.countCsvRows(C.sessionCsv(a.sessions[0], 'x')), 1);
});

test('names, stamps and device info', () => {
  assert.equal(C.folderName({ date: '2026-11-20', study: 'S-1', participant: 'P7' }), '2026-11-20_S-1_P7');
  assert.equal(C.folderName({ date: '2026-11-20', study: 'S', participant: 'P', demo: true }), 'DEMO_2026-11-20_S_P');
  assert.ok(C.isValidCode('AB-12'));
  for (const bad of ['', 'a b', 'a_b', 'José', 'a/b', '..']) assert.ok(!C.isValidCode(bad), bad);
  assert.equal(C.stamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102_030405');
  assert.deepEqual(C.parseRawFileName('raw_gd_20261120_101500.txt'), { stamp: '20261120_101500', date: { year: 2026, month: 11, day: 20 } });
  assert.equal(C.parseRawFileName('notes.txt'), null);
  const text = C.deviceInfoText({ firmware: 'FW\nSN 1', deviceClock: '11-20 9:0:0', battery: 'b', updateMode: 'u', port: 'p', downloadedAt: 'd', computerClock: 'c', clockOffsetSeconds: -191 });
  assert.deepEqual(text.split('\n').map((l) => l.split(':')[0]), ['firmware', 'SN 1', 'device_clock', 'battery', 'update_mode', 'port', 'script', 'downloaded_at', 'computer_clock', 'clock_offset_seconds', '']);
  const back = C.parseDeviceInfo(text);
  assert.equal(back.firmware, 'FW\nSN 1');
  assert.equal(back.clockOffsetSeconds, -191);
  assert.match(C.deviceInfoText({ clockOffsetSeconds: null }), /clock_offset_seconds: unknown/);
  assert.match(C.deviceInfoText({ clockOffsetSeconds: 5 }), /clock_offset_seconds: \+5/);
});

test('sensor clock reply (12)', () => {
  const now = new Date(2026, 10, 20, 10, 0, 0);
  assert.equal(C.clockOffsetSeconds('11-20 9:56:50', now), -190);
  assert.equal(C.clockOffsetSeconds('time\r\n2026-11-20 10:00:30', now), 30);
  assert.equal(C.clockOffsetSeconds('11/20/2026 10:01:00', now), 60);
  assert.equal(C.clockOffsetSeconds('RTC not set', now), null);
  assert.equal(C.describeOffset(-192), 'the sensor is 3.2 minutes behind the computer');
  assert.equal(C.describeOffset(12), 'the sensor is 12 seconds ahead of the computer');
  assert.ok(C.clockOk(120));
  assert.ok(!C.clockOk(121));
  assert.equal(C.cleanReply('ver\r\nFW 1\r\nSN 2\r\n>', 'ver'), 'FW 1\nSN 2');
  // the lab's sensor does not echo; a reply starting with the command's letters is kept whole
  assert.equal(C.cleanReply('\r\nbattery value: 1008\r\nbattery state: BATTERY_GOOD\r\n>', 'batt'), 'battery value: 1008\nbattery state: BATTERY_GOOD');
  // The 20 November 2026 reading "2026-11-20" is not a date when read as
  // labelled (year-day-month: month 20), so it counts as unreadable and is
  // shown raw for comparison by eye. See README, "Seen in real downloads".
  const pc = new Date(2026, 10, 20, 15, 26, 3);
  assert.equal(C.clockOffsetSeconds('yyyy-dd-mm hour:min:sec\n2026-11-20 8:56:16', pc), null);
  assert.equal(C.describeOffset(-23388), 'the sensor is 6.5 hours behind the computer');
});

test('real layout: header line, no echo, 5 fields, gaps inside sessions', () => {
  const a = C.analyse(bytes(fixture('realformat.txt')), { year: 2026, referenceDate: { year: 2026, month: 11, day: 20 } });
  assert.equal(a.counts.header, 1);
  assert.equal(a.counts.rejected, 0);
  assert.equal(a.counts.data, 605);
  assert.deepEqual(a.sessions.map((s) => s.rows.length), [70, 535]);
  assert.equal(C.accounting(a, { allRows: 605, sessionRows: 605, rawOk: true }).ok, true);
  assert.equal(a.gaps.interval, 2);
  assert.ok(a.gaps.list.length > 5);
  assert.equal(a.gaps.list[0].after, '2026-10-27 09:06:11');
  const report = C.checkReport(a, { mode: 'file', firmware: 'x', sourceName: 'r', folder: 'f', createdAt: 't', written: null, files: [] });
  assert.match(report, /Column header from the sensor\n-+\n  line 2: mm-dd,hh:mm:ss,SmO2 Live/);
  assert.match(report, /Gaps inside sessions \(\d+\)/);
});

test('real sensor replies (firmware 2000195 v1.3, 3 December 2026)', () => {
  // No echo: the command text inside the reply must not be removed.
  assert.equal(C.cleanReply('battery value: 964\r\nbattery state: BATTERY_OK\r\n>', 'batt'),
    'battery value: 964\nbattery state: BATTERY_OK');
  assert.equal(C.cleanReply('> batt\r\nbattery value: 964\r\n>', 'batt'), 'battery value: 964');
  // The clock reply is labelled yyyy-dd-mm: 2026-3-12 is 3 December.
  const now = new Date(2026, 11, 3, 13, 38, 0);
  assert.equal(C.clockOffsetSeconds('yyyy-dd-mm hour:min:sec\r\n2026-3-12 13:37:50', now), -10);
  assert.equal(C.clockOffsetSeconds('2026-12-03 13:37:50', now), -10);
  // A reset clock: about 15 minutes after power-up it reads 1970-1-1 0:15:34.
  const off = C.clockOffsetSeconds('yyyy-dd-mm hour:min:sec\r\n1970-1-1 0:15:34', now);
  assert.ok(C.clockReset(off));
  assert.ok(!C.showCorrected(off));
  assert.ok(!C.clockReset(-190));
  assert.ok(C.showCorrected(-190));
  assert.ok(!C.showCorrected(30));
  assert.ok(!C.clockReset(null));
});

test('the sensor column header line is counted, not rejected', () => {
  assert.equal(C.readLine('mm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct').kind, 'header');
  assert.equal(C.readLine('>mm-dd,hh:mm:ss,SmO2 Live').kind, 'header');
  const raw = 'gd\r\nmm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct\r\n' +
    '10-27,9:5:49,78,78,12.31,0\r\n10-27,9:5:51,77,78,12.30,0\r\n>';
  const a = C.analyse(C.latin1ToBytes(raw), { year: 2026, referenceDate: { year: 2026, month: 12, day: 3 }, clockOffsetSeconds: null });
  assert.equal(a.counts.header, 1);
  assert.equal(a.counts.rejected, 0);
  assert.equal(a.counts.data, 2);
  assert.equal(C.KINDS.reduce((n, k) => n + a.counts[k], 0), a.lineCount);
});

test('check report after a clock reset gives no corrected times', () => {
  const raw = 'mm-dd,hh:mm:ss,SmO2 Live\r\n10-27,9:5:49,78,78,12.31,0\r\n';
  const off = -1796304147;
  const a = C.analyse(C.latin1ToBytes(raw), { year: 2026, referenceDate: { year: 2026, month: 12, day: 3 }, clockOffsetSeconds: off });
  const rep = C.checkReport(a, { mode: 'file', sourceName: 'x', folder: 'f', createdAt: 'now', clockOffsetSeconds: off });
  assert.match(rep, /had been reset/);
  assert.doesNotMatch(rep, /start on computer clock/);
});
