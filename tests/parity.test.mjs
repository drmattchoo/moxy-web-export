// Compatibility with moxy_dump.py v1.0 (requirements T3): for every row both
// tools keep, the CSV rows are identical; rows the script drops still appear
// in this tool's output (as rows, or listed as lines that could not be read).
//
// One deliberate difference (requirements 7.1): this tool gives a row dated
// up to one day after the download (more if the sensor clock is ahead) the
// current year; the script gives it the year before. The script is
// therefore run with "today" = the download date + 1 day, which makes the
// two rules identical, and the difference is tested separately in core.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { root, fixture } from './helpers.mjs';

const require = createRequire(import.meta.url);
const C = require('../src/core.js');
const FW = 'FW Part Number: 1234567 v1.3\n LUT Part Number: SIM0000 v0.0.4';

function reference(file, year, cutoff) {
  const out = execFileSync('python3', ['-I', path.join(root, 'tests/parity_ref.py'),
    path.join(root, file), String(year), cutoff, FW, C.TOOL], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return JSON.parse(out);
}

const CASES = [
  ['src/demo-log.txt', 2026, { year: 2026, month: 12, day: 2 }],
  ['tests/fixtures/realformat.txt', 2026, { year: 2026, month: 11, day: 20 }],
  ['tests/fixtures/ringbuffer.txt', 2026, { year: 2026, month: 11, day: 20 }],
  ['tests/fixtures/rollover.txt', 2027, { year: 2027, month: 1, day: 2 }],
  ['tests/fixtures/edgecases.txt', 2026, { year: 2026, month: 11, day: 20 }],
  ['tests/fixtures/noprompt.txt', 2026, { year: 2026, month: 11, day: 20 }],
  ['tests/fixtures/nodata.txt', 2026, { year: 2026, month: 11, day: 20 }],
];

for (const [file, year, ref] of CASES) {
  test(`parity with moxy_dump.py: ${file}`, () => {
    const a = C.analyse(new Uint8Array(require('node:fs').readFileSync(path.join(root, file))), { year, referenceDate: ref });
    const ours = a.rows.map((r) => [r.date, r.time, ...r.fields].join(','));
    const theirs = reference(file, year, C.dateText(C.addDays(ref, 1)));

    // 1. every row the script keeps is in our output, identical
    const pool = new Map();
    for (const r of ours) pool.set(r, (pool.get(r) || 0) + 1);
    for (const r of theirs.rows) {
      assert.ok(pool.get(r) > 0, `row kept by moxy_dump.py missing or different here: ${r}`);
      pool.set(r, pool.get(r) - 1);
    }
    // 2. nothing the script drops is lost here: every line is a row,
    //    listed as unreadable, or a non-data line (accounting)
    assert.equal(C.KINDS.reduce((n, k) => n + a.counts[k], 0), a.lineCount);
    assert.ok(a.counts.data >= theirs.rows.length);

    // 3. session files the script writes are byte-identical here when both
    //    tools put the same rows in that session
    const mine = Object.fromEntries(a.sessions.map((s) => [s.fileName, C.sessionCsv(s, FW)]));
    for (const [name, text] of Object.entries(theirs.files)) {
      assert.ok(mine[name], `session file ${name} written by moxy_dump.py is missing here`);
      if (C.countCsvRows(mine[name]) === C.countCsvRows(text)) assert.equal(mine[name], text, name);
      else assert.ok(C.countCsvRows(mine[name]) > C.countCsvRows(text), `${name}: fewer rows here`);
    }
  });
}

test('the known problem: moxy_dump.py drops the short 28 October recording; this tool keeps it', () => {
  const ref = { year: 2026, month: 12, day: 2 };
  const theirs = reference('src/demo-log.txt', 2026, '2026-12-03');
  assert.ok(!Object.keys(theirs.files).some((n) => n.startsWith('session_2026-10-28_0800')));
  const a = C.analyse(C.latin1ToBytes(fixture('../../src/demo-log.txt')), { year: 2026, referenceDate: ref });
  const s = a.sessions.find((x) => x.fileName === 'session_2026-10-28_080000_short.csv');
  assert.ok(s);
  assert.equal(s.rows.length, 24);
});
