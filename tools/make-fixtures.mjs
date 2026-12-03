// Generate the synthetic raw `gd` downloads used by the tests and demo mode.
// Deterministic. Run from the repository root:  node tools/make-fixtures.mjs
//
// These are invented data (requirements T4). They do not replace real raw
// files from the lab's sensor (requirements T1): put those, when available,
// in tests/real/ (ignored by git) and run `node tools/check-raw.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// One log line in the sensor's own format: month-day, no year, no padding.
function line(t, i, style = 'plain') {
  const live = 55 + Math.round(12 * Math.sin(i / 9));
  const avg = 55 + Math.round(10 * Math.sin((i - 3) / 9));
  const thb = (12 + 0.4 * Math.cos(i / 7)).toFixed(2);
  const lap = String(Math.floor(i / 150));
  const stamp = `${t.getUTCMonth() + 1}-${t.getUTCDate()},${t.getUTCHours()}:${t.getUTCMinutes()}:${t.getUTCSeconds()}`;
  switch (style) {
    // The lab's sensor (real download, 20 November 2026): SmO2 Live, SmO2
    // Averaged (equal in update mode 2, "No Smooth"), THb, Lap, Session Ct.
    case 'real': return `${stamp},${live},${live},${thb},${lap},${861 + Math.floor(i / 150)}`;
    case 'extra': return `${stamp},${live},${avg},${thb},${lap},${i % 3}`;       // 5 fields
    case 'long': return `${stamp},${live},${avg},${thb},${lap},7,99`;             // 6 fields
    case 'few': return `${stamp},${live},${avg},${thb}`;                          // 3 fields
    case 'quoted': return ` ${stamp}, "${live}" ,${avg} , "${thb}",${lap}`;      // quotes, spaces
    case 'stray': return `>${stamp},${live},${avg},${thb},${lap}`;               // stray prompt
    default: return `${stamp},${live},${avg},${thb},${lap}`;
  }
}

// n rows from start (UTC fields used as the sensor's local time), every
// step seconds. styles maps (index % 50) to a style; gaps maps index to
// extra seconds before that row.
function session(start, n, { step = 2, styles = {}, gaps = {} } = {}) {
  const out = [];
  let t = start.getTime();
  for (let i = 0; i < n; i++) {
    if (gaps[i]) t += gaps[i] * 1000;
    out.push(line(new Date(t), i, styles[i % 50] || 'plain'));
    t += step * 1000;
  }
  return out;
}

const D = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi, s));
const HEADER = 'mm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct';
const REAL = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i, 'real']));
// Gaps of a few seconds to minutes inside a recording, as in the real file.
const HOLES = { 12: 19, 20: 13, 23: 4, 36: 384 - 2, 45: 30, 48: 115, 110: 8, 140: 36, 300: 209 };
const dump = (lines, { echo = true, prompt = true } = {}) =>
  (echo ? 'gd\r\n' : '') + lines.map((l) => l + '\r\n').join('') + (prompt ? '\r\n>' : '');

function write(rel, text) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.from(text, 'latin1'));
  console.log(`wrote ${rel} (${text.length} bytes)`);
}

// Demo mode: the real sensor's layout (header line, time order, gaps
// inside recordings), invented values. Includes a short recording on
// 28 October (requirements 14). The simulator adds the leading CR LF and
// the final prompt.
function demo() {
  const o = { styles: REAL, gaps: HOLES };
  const a = session(D(2026, 10, 27, 9, 5, 1), 540, o);
  const b = session(D(2026, 10, 27, 14, 20, 0), 420, o);
  const short = session(D(2026, 10, 28, 8, 0, 0), 24, { styles: REAL });
  const c = session(D(2026, 10, 28, 16, 2, 10), 450, o);
  const d = session(D(2026, 11, 18, 10, 30, 0), 600, o);
  const lines = [HEADER, ...a, ...b, ...short, ...c, ...d];
  write('src/demo-log.txt', lines.map((l) => l + '\r\n').join(''));
}

// The exact structure of the real download of 20 November 2026 (leading
// CR LF, column header, CR LF lines, blank line, ">"), with invented values.
// The real file itself holds study data and is not committed.
function realformat() {
  const a = session(D(2026, 10, 27, 9, 5, 49), 70, { styles: REAL, gaps: HOLES });
  const b = session(D(2026, 11, 18, 7, 45, 39), 535, { styles: REAL, gaps: HOLES });
  write('tests/fixtures/realformat.txt', '\r\n' + [HEADER, ...a, ...b].map((l) => l + '\r\n').join('') + '\r\n>');
}

// Out-of-order ring buffer with every awkward case. "Today" in the tests
// is 2026-11-20, year of recording 2026.
function ringbuffer() {
  const old = session(D(2026, 12, 20, 18, 0, 0), 40);                 // after today: 2025
  const a = session(D(2026, 10, 27, 9, 5, 1), 90, { styles: { 3: 'extra', 7: 'few' } });
  const b = session(D(2026, 10, 27, 14, 20, 0), 60, { styles: { 1: 'extra', 4: 'quoted', 6: 'long', 9: 'few' } });
  const short = session(D(2026, 10, 28, 8, 0, 0), 12);                 // under 30 rows
  // Gaps of exactly 30:00 and 29:59 stay inside one session.
  const c = session(D(2026, 10, 28, 16, 0, 0), 60, { gaps: { 20: 30 * 60 - 2, 40: 30 * 60 - 3 } });
  const e = session(D(2026, 11, 18, 10, 0, 0), 45);
  const dup = ['11-18,10:0:20,61,60,12.10,0', '11-18,10:0:20,62,60,12.11,0'];   // duplicate timestamps
  const garbage = ['Moxy log v2', 'ERR', '', '1-1', '10-27,9:5', '99-99,1:1:1,1,1,1,1',
    '\x00\x01junk', '10/27/2026,09:05:01,1,2,3,4', '--', 'a-b,c:d:e,1'];
  const lines = [...b.slice(25), ',,,,,', ...short, ' ,,,,,', ...garbage.slice(0, 5), ...c,
    ',,,,,', ...old, ' ,,,,,', ...garbage.slice(5), ...a, ',,,,,', ...e, ...dup, ',,,,,', ...b.slice(0, 25)];
  write('tests/fixtures/ringbuffer.txt', dump(lines));
}

// Year handling: New Year inside one session, dates after "today", and
// impossible dates and times. Tests use today = 2027-01-02, year 2027.
function rollover() {
  const ny = session(D(2026, 12, 31, 23, 58, 0), 120);
  const future = session(D(2026, 10, 30, 7, 0, 0), 35);       // 10-30: after today in 2027 -> 2026
  const tomorrow = session(D(2027, 1, 3, 8, 0, 0), 5);         // within the one-day allowance
  const bad = ['2-30,10:0:0,50,50,12.00,0', '13-1,10:0:0,50,50,12.00,0', '0-5,10:0:0,50,50,12.00,0',
    '1-1,25:0:0,50,50,12.00,0', '1-1,10:60:0,50,50,12.00,0', '1-1,10:0:61,50,50,12.00,0',
    '2-29,10:0:0,50,50,12.00,0'];
  const lines = [...ny.slice(60), ',,,,,', ...future, ...bad, ...tomorrow, ' ,,,,,', ...ny.slice(0, 60)];
  write('tests/fixtures/rollover.txt', dump(lines));
}

// Field-level and byte-level oddities. Today 2026-11-20, year 2026.
function edgecases() {
  const s = session(D(2026, 10, 20, 10, 1, 0), 40);
  const lines = [
    '10-20,10:0:0,55,52,12.40,0',
    '10-20,10:0:2," 48",50,12.00,0',
    '10-20,10:0:4,48 ,"50" ,12.00,0',
    '10-20,10:0:6,a"b,50,12.00,0,""',
    '10-20,10:0:8,48,50,12.00,0,caf\xe9',
    '10-20,10:0:10,48,50,12.00,0\t',
    '\x1f10-20,10:0:12,48,50,12.00,0',
    '10-20,10:0:14,,,,',
    '10-20,10:0:16,48,50,12.00,0\f10-20,10:0:18,47,50,12.00,0',
    '10-20,10:0:20,48,50,12.00,0\x1c10-20,10:0:22,47,50,12.00,0',
    '10-20,10:0:24,48,50,12.00,0\r10-20,10:0:26,47,50,12.00,0',
    '\t ,, , ,,',
    '>10-20,10:0:28,48,50,12.00,0',
    '> 10-20,10:0:30,48,50,12.00,0',
    '"10-20","10:0:32","48","50","12.00","0"',
    '10-20 , 10:0:34 ,48,50,12.00,0',
    '10-20,10:0:36',
    '10-20,10:0:38,48,50,12.00,0,1,2,3,4',
    '\xff\xfe\xfd',
    '>',
    '>>gd',
    ...s,
  ];
  write('tests/fixtures/edgecases.txt', dump(lines));
}

// No data at all: echo and prompt only (0 sessions).
function nodata() {
  write('tests/fixtures/nodata.txt', 'gd\r\n,,,,,\r\n\r\n>');
}

// Plain, clean download with LF-only line endings and no trailing prompt
// (as if the download stopped early).
function noprompt() {
  const s = session(D(2026, 11, 19, 15, 0, 0), 80);
  write('tests/fixtures/noprompt.txt', 'gd\n' + s.map((l) => l + '\n').join(''));
}

demo();
realformat();
ringbuffer();
rollover();
edgecases();
nodata();
noprompt();
