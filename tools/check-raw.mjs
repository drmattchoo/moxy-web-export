#!/usr/bin/env node
// Check a saved raw_gd_*.txt file with the same code the page uses, and
// print the check report. Optionally write the export files.
//
//   node tools/check-raw.mjs raw_gd_20261120_101500.txt
//   node tools/check-raw.mjs raw.txt --date 2026-11-20 --year 2026 --info device_info_x.txt
//   node tools/check-raw.mjs raw.txt --out ./export-folder     (new folder only)
//   node tools/check-raw.mjs raw.txt --lines 28                 (print every line dated *-28 and its kind)
//
// Use this on real downloads from the lab's sensor (requirements T1, T2, 20.1).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../src/core.js');

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node tools/check-raw.mjs <raw file> [--date YYYY-MM-DD] [--year YYYY] [--info device_info.txt]\n' +
    '                    [--gap minutes] [--min-rows n] [--out new-folder] [--lines day-of-month]');
  process.exit(2);
}

const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!file) usage();
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

const bytes = new Uint8Array(fs.readFileSync(file));
const fromName = C.parseRawFileName(path.basename(file));
const ref = opt('date') ? C.parseDateText(opt('date')) : (fromName ? fromName.date : null);
if (!ref) usage('The file name has no download date: give --date YYYY-MM-DD.');
const year = Number(opt('year') || ref.year);
const info = opt('info') ? C.parseDeviceInfo(fs.readFileSync(opt('info'), 'utf8')) : {};
const firmware = info.firmware || `firmware unknown (re-processed ${path.basename(file)})`;
const options = {
  year,
  referenceDate: ref,
  clockOffsetSeconds: info.clockOffsetSeconds != null ? info.clockOffsetSeconds : null,
  gapMinutes: Number(opt('gap') || C.DEFAULTS.gapMinutes),
  minRows: Number(opt('min-rows') || C.DEFAULTS.minRows),
};
const a = C.analyse(bytes, options);
const sha = crypto.createHash('sha256').update(bytes).digest('hex');

if (opt('lines')) {
  // Every line whose text contains "-<day>," with its line number and kind:
  // for comparing, say, the 28 October lines with lines that export.
  const day = opt('lines');
  const lines = C.splitLines(C.bytesToLatin1(bytes));
  lines.forEach((l, i) => {
    if (l.includes(`-${day},`)) {
      const r = C.readLine(l);
      console.log(`${String(i + 1).padStart(7)}  ${r.kind.padEnd(9)} ${C.showLine(l)}${r.reason ? `   <- ${r.reason}` : ''}`);
    }
  });
  process.exit(0);
}

const out = opt('out');
const files = [];
let written = null;
if (out) {
  if (fs.existsSync(out)) usage(`${out} already exists. Nothing is overwritten: choose a new folder name.`);
  fs.mkdirSync(out, { recursive: true });
  const put = (name, data) => {
    const p = path.join(out, name);
    fs.writeFileSync(p, data, { flag: 'wx' });
    files.push({ name, bytes: fs.statSync(p).size });
    return fs.readFileSync(p);
  };
  const stamp = fromName ? fromName.stamp : C.stamp(new Date());
  const raw = put(path.basename(file), bytes);
  let sessionRows = 0;
  for (const s of a.sessions) sessionRows += C.countCsvRows(put(s.fileName, C.sessionCsv(s, firmware)).toString('utf8'));
  const all = C.countCsvRows(put(`all_rows_${stamp}.csv`, C.allRowsCsv(a, firmware)).toString('utf8'));
  written = { allRows: all, sessionRows, rawOk: Buffer.compare(raw, Buffer.from(bytes)) === 0 };
  const report = C.checkReport(a, { mode: 'file', firmware, sourceName: path.basename(file), sha256: sha, folder: out,
    createdAt: C.localIso(new Date()), download: null, written, clockOffsetSeconds: options.clockOffsetSeconds, files });
  put(`check_report_${stamp}.txt`, report);
}

process.stdout.write(C.checkReport(a, { mode: 'file', firmware, sourceName: path.basename(file), sha256: sha,
  folder: out || '(not written: use --out)', createdAt: C.localIso(new Date()), download: null, written,
  clockOffsetSeconds: options.clockOffsetSeconds, files }));
process.exit(C.accounting(a, written).ok ? 0 : 1);
