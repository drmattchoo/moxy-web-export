// Real downloads from the lab's sensor (requirements T1, T2). Put
// raw_gd_<stamp>.txt files (and, if you have them, the matching
// device_info_<stamp>.txt) in tests/real/. That folder is ignored by git:
// real recordings are study data and are never committed. With no files
// there, this test is skipped.
//
// For each file: every line is accounted for, no line is unreadable, and
// every row moxy_dump.py keeps is identical here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { root } from './helpers.mjs';

const require = createRequire(import.meta.url);
const C = require('../src/core.js');
const dir = path.join(root, 'tests/real');
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^raw_gd_\d{8}_\d{6}\.txt$/.test(f)) : [];

if (!files.length) test('real downloads (none in tests/real/)', { skip: true }, () => {});

for (const name of files) {
  test(`real download ${name}`, () => {
    const p = path.join(dir, name);
    const { date } = C.parseRawFileName(name);
    const infoPath = path.join(dir, name.replace('raw_gd_', 'device_info_'));
    const info = fs.existsSync(infoPath) ? C.parseDeviceInfo(fs.readFileSync(infoPath, 'utf8')) : {};
    const a = C.analyse(new Uint8Array(fs.readFileSync(p)), {
      year: date.year, referenceDate: date, clockOffsetSeconds: info.clockOffsetSeconds ?? null,
    });
    assert.deepEqual(a.rejected, [], 'no unreadable lines');
    const n = a.counts.data;
    assert.equal(C.accounting(a, { allRows: n, sessionRows: n, rawOk: true }).ok, true);

    const ref = JSON.parse(execFileSync('python3', ['-I', path.join(root, 'tests/parity_ref.py'), p,
      String(date.year), C.dateText(C.addDays(date, C.allowanceDays(info.clockOffsetSeconds))), 'x', 'x'], { encoding: 'utf8' }));
    const ours = a.rows.map((r) => [r.date, r.time, ...r.fields].join(','));
    const pool = new Map();
    for (const r of ours) pool.set(r, (pool.get(r) || 0) + 1);
    for (const r of ref.rows) {
      assert.ok(pool.get(r) > 0, `row from moxy_dump.py missing here: ${r}`);
      pool.set(r, pool.get(r) - 1);
    }
  });
}
