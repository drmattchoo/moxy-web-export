/*
 * core.js: everything that turns the bytes of a Moxy `gd` download into
 * rows, sessions, files and the accounting check. Pure functions: no DOM,
 * no I/O, no clock. Used by the page (index.html), the command-line checker
 * (tools/check-raw.mjs) and the tests.
 *
 * The one rule this file exists to keep: every line of the raw download is
 * classified, and every line that looks like data is either a row in the
 * CSV files or listed as a line that could not be read. Nothing is dropped
 * without being counted and shown.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MoxyCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TOOL_NAME = 'Moxy Data Export';
  const VERSION = '2.1.1';
  const TOOL = `${TOOL_NAME} v${VERSION}`;

  // Kept word for word from moxy_dump.py v1.0 so files from either tool
  // are read the same way (requirements 8.3).
  const YEAR_COMMENT = "# year assumed from --year / today's date; device log stores mm-dd only";
  const CSV_HEADER = 'date,time,smo2_live,smo2_avg,thb,lap,extra';
  const ALL_ROWS_HEADER = CSV_HEADER + ',more_fields,session,raw_line';
  const FIELD_COUNT = 5;

  const DEFAULTS = Object.freeze({
    gapMinutes: 30,      // a longer gap between rows starts a new session
    minRows: 30,         // sessions with fewer rows are labelled "short"
    quietSeconds: 3,     // silence after the end prompt that ends a download
    silenceSeconds: 20,  // silence without an end prompt that ends a download
  });
  const CLOCK_LIMIT_SECONDS = 120;
  // A sensor clock that lost power restarts at 1 January 1970, so it reads
  // decades behind. Ten years behind or more counts as a reset clock.
  const CLOCK_RESET_SECONDS = 10 * 365 * 86400;

  const KINDS = ['data', 'rejected', 'header', 'other', 'delimiter', 'echo', 'prompt', 'blank'];
  const KIND_LABELS = {
    data: 'data rows',
    rejected: 'lines that could not be read',
    header: 'column header lines (mm-dd,hh:mm:ss,...)',
    other: 'other text (no digits, not data)',
    delimiter: 'delimiter lines (commas only)',
    echo: 'echoed command (gd)',
    prompt: 'prompt lines (>)',
    blank: 'blank lines',
  };

  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MAX_DAY = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  // ---- Text --------------------------------------------------------------

  // Python's str.strip() on ASCII text strips these characters.
  const PY_WS = '\\t\\n\\v\\f\\r\\x1c-\\x1f ';
  const PY_STRIP_RE = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, 'g');
  const pyStrip = (s) => s.replace(PY_STRIP_RE, '');

  // Whitespace first, then double quotes, exactly like moxy_dump.py's
  // f.strip().strip('"'), so rows match the reference script byte for byte.
  const trimField = (s) => pyStrip(s).replace(/^"+|"+$/g, '');

  // One character per byte, so line positions map straight back to bytes.
  function bytesToLatin1(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x2000) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
    }
    return out;
  }

  // Like Python's bytes.decode("ascii", errors="replace").
  const latin1ToAscii = (s) => s.replace(/[\x80-\xff]/g, '�');
  const decodeAscii = (bytes) => latin1ToAscii(bytesToLatin1(bytes));

  function latin1ToBytes(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
    return out;
  }

  // Lines are split where Python's str.splitlines() splits ASCII text, the
  // way moxy_dump.py reads the download. For a normal file (CR LF line
  // endings) the line numbers are the ones any text editor shows.
  const LINE_BREAK_RE = /\r\n|[\n\r\v\f\x1c\x1d\x1e]/;
  const ENDS_WITH_BREAK_RE = /(?:\r\n|[\n\r\v\f\x1c\x1d\x1e])$/;
  function splitLines(text) {
    if (text === '') return [];
    const parts = text.split(LINE_BREAK_RE);
    if (ENDS_WITH_BREAK_RE.test(text)) parts.pop();
    return parts;
  }

  // Printable form of a raw line for reports: control characters and bytes
  // outside ASCII are shown as \xNN so nothing is hidden.
  function showLine(latin, max = 200) {
    let s = '';
    for (const ch of latin) {
      const c = ch.charCodeAt(0);
      if (c === 9) s += '\\t';
      else if (c < 0x20 || c >= 0x7f) s += '\\x' + c.toString(16).padStart(2, '0');
      else s += ch;
    }
    return s.length > max ? s.slice(0, max) + ` ... (${s.length} characters)` : s;
  }

  // ---- Dates -------------------------------------------------------------

  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

  function isValidDate(year, month, day) {
    if (!(month >= 1 && month <= 12 && day >= 1)) return false;
    if (month === 2) return day <= (isLeap(year) ? 29 : 28);
    return day <= MAX_DAY[month];
  }

  const compareDates = (a, b) => (a.year - b.year) || (a.month - b.month) || (a.day - b.day);
  const dateText = (d) => `${pad(d.year, 4)}-${pad(d.month)}-${pad(d.day)}`;

  function addDays(d, n) {
    const x = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
    return { year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate() };
  }

  const localDateOf = (d) => ({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });

  function parseDateText(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const d = { year: +m[1], month: +m[2], day: +m[3] };
    return isValidDate(d.year, d.month, d.day) ? d : null;
  }

  function longDate(text) {
    const d = parseDateText(text);
    if (!d) return text;
    const wd = WEEKDAYS[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()];
    return `${wd} ${d.day} ${MONTHS[d.month - 1]} ${d.year}`;
  }

  // Rows dated after the cutoff are given the year before the year of
  // recording. The cutoff is the download date plus at least one day, more
  // if the sensor clock was ahead of the computer, so recent rows stamped
  // "tomorrow" by a fast sensor clock keep the right year (requirements 7.1).
  function allowanceDays(clockOffsetSeconds) {
    if (!(clockOffsetSeconds > 0)) return 1;
    return Math.max(1, Math.ceil(clockOffsetSeconds / 86400));
  }

  // ---- Reading one line ----------------------------------------------------

  const DATE_RE = /^(\d{1,2})-(\d{1,2})$/;
  const TIME_RE = /^(\d{1,2}):(\d{1,2}):(\d{1,2})$/;

  /*
   * Classify one line (Latin-1 text of its bytes). Returns
   *   { kind: 'blank' | 'delimiter' | 'prompt' | 'echo' | 'header' | 'other' }
   *   { kind: 'rejected', reason }
   *   { kind: 'data', month, day, h, mi, s, fields, stray, text }
   * Dates are checked against the calendar later, once the year is known.
   */
  function readLine(latin) {
    const t = pyStrip(latin1ToAscii(latin));
    if (t === '') return { kind: 'blank' };
    if (/^[, ]+$/.test(t)) return { kind: 'delimiter' };
    let u = t;
    let stray = false;
    if (u.startsWith('>')) {
      u = pyStrip(u.replace(/^>+/, ''));
      stray = true;
      if (u === '') return { kind: 'prompt' };
      if (/^[, ]+$/.test(u)) return { kind: 'delimiter' };
    }
    if (u === 'gd') return { kind: 'echo' };
    // The sensor sends a column header before the rows:
    // "mm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct".
    if (/^"?mm-dd"?\s*,\s*"?hh:mm:ss"?\s*(,|$)/i.test(u)) return { kind: 'header' };

    const parts = u.split(',');
    const dateField = trimField(parts[0]);
    const timeField = parts.length > 1 ? trimField(parts[1]) : '';
    const dm = DATE_RE.exec(dateField);
    const tm = TIME_RE.exec(timeField);
    if (!dm || !tm) {
      if (!/[0-9]/.test(u)) return { kind: 'other' };
      let reason;
      if (!dm) reason = `does not start with a month-day date (found "${shorten(dateField)}")`;
      else if (parts.length < 2) reason = 'has a date but no time';
      else reason = `the time "${shorten(timeField)}" is not hours:minutes:seconds`;
      return { kind: 'rejected', reason };
    }
    const month = +dm[1], day = +dm[2];
    const h = +tm[1], mi = +tm[2], s = +tm[3];
    if (month < 1 || month > 12 || day < 1 || day > MAX_DAY[month]) {
      return { kind: 'rejected', reason: `impossible date ${dateField} (month-day)` };
    }
    if (h > 23 || mi > 59 || s > 59) {
      return { kind: 'rejected', reason: `impossible time ${timeField}` };
    }
    const fields = parts.slice(2).map(trimField);
    return { kind: 'data', month, day, h, mi, s, fields, stray, text: u };
  }

  function shorten(s, n = 24) {
    return s.length > n ? s.slice(0, n) + '...' : s;
  }

  // ---- The whole download --------------------------------------------------

  /*
   * analyse(bytes, options) reads a raw `gd` download.
   * options:
   *   year            year of recording (number)
   *   referenceDate   {year, month, day}: the local date of the download
   *   clockOffsetSeconds  sensor minus computer, or null
   *   gapMinutes, minRows
   */
  function analyse(bytes, options) {
    const o = Object.assign({}, DEFAULTS, options);
    const year = Number(o.year);
    const cutoff = addDays(o.referenceDate, allowanceDays(o.clockOffsetSeconds));

    const latin = bytesToLatin1(bytes);
    const lines = splitLines(latin);
    const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
    const rows = [];
    const rejected = [];
    const other = [];
    const headers = [];
    const movedLines = [];
    const strayLines = [];
    const moreLines = [];
    const fewerLines = [];
    const dataTexts = [];

    lines.forEach((lineLatin, i) => {
      const line = i + 1;
      const r = readLine(lineLatin);
      if (r.kind === 'rejected') {
        counts.rejected++;
        rejected.push({ line, reason: r.reason, text: showLine(lineLatin) });
        return;
      }
      if (r.kind !== 'data') {
        counts[r.kind]++;
        if (r.kind === 'other') other.push({ line, text: showLine(lineLatin) });
        if (r.kind === 'header') headers.push({ line, text: showLine(lineLatin) });
        return;
      }
      let y = year;
      let moved = false;
      if (compareDates({ year: y, month: r.month, day: r.day }, cutoff) > 0) {
        y -= 1;
        moved = true;
      }
      if (!isValidDate(y, r.month, r.day)) {
        counts.rejected++;
        rejected.push({
          line,
          reason: `29 February does not exist in ${y}${moved ? ` (the date is after ${dateText(cutoff)}, so it was given the year before ${year})` : ''}. Check the year of recording.`,
          text: showLine(lineLatin),
        });
        return;
      }
      counts.data++;
      if (moved) movedLines.push(line);
      if (r.stray) strayLines.push(line);
      if (r.fields.length > FIELD_COUNT) moreLines.push(line);
      if (r.fields.length < FIELD_COUNT - 1) fewerLines.push(line);
      const fields = r.fields.slice(0, FIELD_COUNT);
      while (fields.length < FIELD_COUNT) fields.push('');
      rows.push({
        line,
        t: Date.UTC(y, r.month - 1, r.day, r.h, r.mi, r.s),
        date: `${pad(y, 4)}-${pad(r.month)}-${pad(r.day)}`,
        time: `${pad(r.h)}:${pad(r.mi)}:${pad(r.s)}`,
        fields,
        more: r.fields.slice(FIELD_COUNT),
        moved,
        session: 0,
      });
      dataTexts.push(r.text);
    });

    // Ring buffer: sort by time; Array.prototype.sort is stable, and ties
    // are broken by line number so duplicate timestamps keep file order.
    rows.sort((a, b) => a.t - b.t || a.line - b.line);
    let duplicates = 0;
    for (let i = 1; i < rows.length; i++) if (rows[i].t === rows[i - 1].t) duplicates++;

    const sessions = splitSessions(rows, o.gapMinutes, o.minRows);

    const perDay = new Map();
    for (const r of rows) perDay.set(r.date, (perDay.get(r.date) || 0) + 1);

    return {
      lineCount: lines.length,
      byteCount: bytes.length,
      counts,
      rows,
      sessions,
      perDay: [...perDay.entries()].map(([date, n]) => ({ date, rows: n })),
      rejected,
      other,
      headers,
      gaps: sessionGaps(sessions),
      movedLines,
      strayLines,
      moreLines,
      fewerLines,
      duplicates,
      dataTexts,
      settings: {
        year,
        referenceDate: dateText(o.referenceDate),
        cutoff: dateText(cutoff),
        clockOffsetSeconds: o.clockOffsetSeconds == null ? null : o.clockOffsetSeconds,
        gapMinutes: o.gapMinutes,
        minRows: o.minRows,
      },
    };
  }

  // Split sorted rows into sessions where consecutive rows are more than
  // gapMinutes apart. Every row is in exactly one session; sessions under
  // minRows rows are labelled short, never dropped.
  function splitSessions(rows, gapMinutes, minRows) {
    const gapMs = gapMinutes * 60000;
    const groups = [];
    let cur = [];
    for (const r of rows) {
      if (cur.length && r.t - cur[cur.length - 1].t > gapMs) {
        groups.push(cur);
        cur = [];
      }
      cur.push(r);
    }
    if (cur.length) groups.push(cur);

    const used = new Set();
    return groups.map((g, i) => {
      const first = g[0], last = g[g.length - 1];
      const short = g.length < minRows;
      for (const r of g) r.session = i + 1;
      let name = `session_${first.date}_${first.time.replace(/:/g, '')}${short ? '_short' : ''}`;
      if (used.has(name)) {
        let k = 2;
        while (used.has(`${name}_${k}`)) k++;
        name = `${name}_${k}`;
      }
      used.add(name);
      return {
        index: i + 1,
        rows: g,
        short,
        fileName: name + '.csv',
        start: `${first.date} ${first.time}`,
        end: `${last.date} ${last.time}`,
        startT: first.t,
        durationSeconds: Math.round((last.t - first.t) / 1000),
        firstSmo2: first.fields[0],
        lastSmo2: last.fields[0],
      };
    });
  }

  /*
   * Gaps inside sessions: times where the sensor holds no row although the
   * session goes on. Rows normally come every `interval` seconds (the median
   * spacing; 2 s on the lab's sensor). A gap is a spacing of more than twice
   * that. The real download of 20 November 2026 had 36 such gaps, and a
   * second read gave the same bytes, so they are in the sensor's memory.
   */
  function sessionGaps(sessions) {
    const steps = [];
    for (const s of sessions) {
      for (let i = 1; i < s.rows.length; i++) steps.push((s.rows[i].t - s.rows[i - 1].t) / 1000);
    }
    const positive = steps.filter((x) => x > 0).sort((a, b) => a - b);
    const interval = positive.length ? positive[Math.floor((positive.length - 1) / 2)] : null;
    const list = [];
    if (interval) {
      for (const s of sessions) {
        for (let i = 1; i < s.rows.length; i++) {
          const sec = (s.rows[i].t - s.rows[i - 1].t) / 1000;
          if (sec > 2 * interval) {
            list.push({ session: s.index, after: `${s.rows[i - 1].date} ${s.rows[i - 1].time}`, seconds: sec,
              missing: Math.round(sec / interval) - 1 });
          }
        }
      }
    }
    return { interval, list, missing: list.reduce((n, g) => n + g.missing, 0),
      longest: list.reduce((m, g) => Math.max(m, g.seconds), 0) };
  }

  // ---- Files ---------------------------------------------------------------

  const firmwareLine = (fw) => String(fw == null ? '' : fw).replace(/\r\n|\r|\n/g, ' | ');

  function csvHead(firmware) {
    return `# ${firmwareLine(firmware)} | ${TOOL}\n${YEAR_COMMENT}\n`;
  }

  const rowCsv = (r) => [r.date, r.time, ...r.fields].join(',');

  // Same layout as moxy_dump.py v1.0 session files.
  function sessionCsv(session, firmware) {
    let out = csvHead(firmware) + CSV_HEADER + '\n';
    for (const r of session.rows) out += rowCsv(r) + '\n';
    return out;
  }

  // Every row, sorted by time, with three extra columns: fields beyond the
  // fifth (joined with ";"), the session number and the raw-file line.
  function allRowsCsv(analysis, firmware) {
    const parts = [csvHead(firmware) + ALL_ROWS_HEADER + '\n'];
    for (const r of analysis.rows) {
      parts.push(`${rowCsv(r)},${r.more.join(';')},${r.session},${r.line}\n`);
    }
    return parts.join('');
  }

  // Data rows in a CSV this tool wrote: lines that are not comments, not
  // the header and not empty. Used to count rows read back from disk.
  function countCsvRows(text) {
    let n = 0;
    for (const line of text.split('\n')) {
      if (line === '' || line.startsWith('#') || line.startsWith('date,time,')) continue;
      n++;
    }
    return n;
  }

  function deviceInfoText(info) {
    const off = info.clockOffsetSeconds;
    return [
      `firmware: ${info.firmware}`,
      `device_clock: ${info.deviceClock}`,
      `battery: ${info.battery}`,
      `update_mode: ${info.updateMode}`,
      `port: ${info.port}`,
      `script: ${TOOL}`,
      `downloaded_at: ${info.downloadedAt}`,
      `computer_clock: ${info.computerClock}`,
      `clock_offset_seconds: ${off == null ? 'unknown' : (off > 0 ? '+' : '') + off}`,
    ].join('\n') + '\n';
  }

  // Read the fields this tool needs back from a saved device_info file.
  function parseDeviceInfo(text) {
    const out = {};
    let key = null;
    for (const line of String(text).split(/\r\n|\r|\n/)) {
      const m = /^([a-z_]+): ?(.*)$/.exec(line);
      if (m && ['firmware', 'device_clock', 'battery', 'update_mode', 'port', 'script',
        'downloaded_at', 'computer_clock', 'clock_offset_seconds'].includes(m[1])) {
        key = m[1];
        out[key] = m[2];
      } else if (key === 'firmware' && line !== '') {
        out.firmware += '\n' + line;   // firmware replies can span lines
      }
    }
    if (out.clock_offset_seconds != null) {
      const n = Number(out.clock_offset_seconds);
      out.clockOffsetSeconds = Number.isFinite(n) ? n : null;
    }
    return out;
  }

  // ---- Names and stamps ----------------------------------------------------

  const CODE_RE = /^[A-Za-z0-9-]+$/;
  const isValidCode = (s) => CODE_RE.test(String(s || ''));

  function folderName(details) {
    const base = `${details.date}_${details.study}_${details.participant}`;
    return details.demo ? `DEMO_${base}` : base;
  }

  const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

  // Local time without zone, like Python's datetime.now().isoformat()
  // to the second.
  const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

  // "raw_gd_20261120_101500.txt" -> { stamp, date: {year, month, day} }
  function parseRawFileName(name) {
    const m = /raw_gd_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(String(name || ''));
    if (!m) return null;
    const date = { year: +m[1], month: +m[2], day: +m[3] };
    if (!isValidDate(date.year, date.month, date.day)) return null;
    return { stamp: `${m[1]}${m[2]}${m[3]}_${m[4]}${m[5]}${m[6]}`, date };
  }

  const hex4 = (n) => (n == null ? 'unknown' : '0x' + Number(n).toString(16).padStart(4, '0'));
  function portLabel(info) {
    info = info || {};
    return `USB vendor ${hex4(info.usbVendorId)} product ${hex4(info.usbProductId)}`;
  }

  function formatDuration(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h) return `${h} h ${pad(m)} min`;
    if (m) return `${m} min ${pad(s)} s`;
    return `${s} s`;
  }

  const fmtInt = (n) => Number(n).toLocaleString('en-GB');

  // ---- Console replies and the sensor clock ------------------------------

  const endsWithPrompt = (text) => text.replace(/\s+$/, '').endsWith('>');

  // Remove the echoed command (only when the reply starts with it, on its
  // own line) and the trailing prompt, strip whitespace; then use \n line
  // endings. moxy_dump.py removed the first copy of the command anywhere,
  // which turned the battery reply "battery value: 964" into "ery value: 964".
  function cleanReply(text, command) {
    let s = text;
    if (command) {
      const esc = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`^[${PY_WS}>]*${esc}(?=[\\r\\n]|$)`), '');
    }
    s = pyStrip(s.replace(/>+$/, ''));
    s = pyStrip(s);
    return s.replace(/\r\n|\r/g, '\n');
  }

  /*
   * Read the sensor clock reply. The lab unit's format is not yet confirmed
   * (requirements 20.2), so several forms are accepted:
   *   "M-D h:m:s", "M-D,h:m:s", "YYYY-MM-DD hh:mm:ss", "MM/DD/YYYY hh:mm:ss".
   * The lab unit (firmware 2000195 v1.3) labels its reply
   * "yyyy-dd-mm hour:min:sec", e.g. "1970-1-1 0:15:34": when that label is
   * present the four-digit-year form is read as year-day-month.
   * A month-day reply takes its year from `now` (the previous year if that
   * would put it more than a day in the future). Returns a local Date or null.
   */
  function parseSensorClock(text, now) {
    const s = String(text || '');
    let m;
    let y, mo, d, hh, mi, ss;
    if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})[ ,T]+(\d{1,2}):(\d{1,2}):(\d{1,2})/.exec(s))) {
      [y, mo, d, hh, mi, ss] = m.slice(1).map(Number);
      if (/yyyy-dd-mm/i.test(s)) [mo, d] = [d, mo];
    } else if ((m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})[ ,T]+(\d{1,2}):(\d{1,2}):(\d{1,2})/.exec(s))) {
      [mo, d, y, hh, mi, ss] = m.slice(1).map(Number);
      if (y < 100) y += 2000;
    } else if ((m = /(\d{1,2})-(\d{1,2})[ ,T]+(\d{1,2}):(\d{1,2}):(\d{1,2})/.exec(s))) {
      [mo, d, hh, mi, ss] = m.slice(1).map(Number);
      y = now.getFullYear();
      if (compareDates({ year: y, month: mo, day: d }, addDays(localDateOf(now), 1)) > 0) y -= 1;
    } else {
      return null;
    }
    if (!isValidDate(y, mo, d) || hh > 23 || mi > 59 || ss > 59) return null;
    return new Date(y, mo - 1, d, hh, mi, ss);
  }

  // Sensor minus computer, whole seconds, or null if the reply is unreadable.
  function clockOffsetSeconds(reply, computerTime) {
    const sensor = parseSensorClock(reply, computerTime);
    return sensor ? Math.round((sensor.getTime() - computerTime.getTime()) / 1000) : null;
  }

  function describeOffset(off) {
    if (off == null) return 'unknown';
    const a = Math.abs(off);
    if (a < 1) return 'the sensor and the computer agree';
    const side = off < 0 ? 'behind' : 'ahead of';
    if (a < 60) return `the sensor is ${a} second${a === 1 ? '' : 's'} ${side} the computer`;
    if (a < 3600) return `the sensor is ${(a / 60).toFixed(1)} minutes ${side} the computer`;
    if (a < 86400) return `the sensor is ${(a / 3600).toFixed(1)} hours ${side} the computer`;
    return `the sensor is ${(a / 86400).toFixed(1)} days ${side} the computer`;
  }

  const clockOk = (off) => off != null && Math.abs(off) <= CLOCK_LIMIT_SECONDS;
  const clockReset = (off) => off != null && off <= -CLOCK_RESET_SECONDS;
  // A corrected start is given only for a clock that is off but still
  // running from a real date. After a reset, today's offset says nothing
  // about the clock when earlier sessions were recorded.
  const showCorrected = (off) => off != null && !clockOk(off) && !clockReset(off);

  // Sensor start time moved onto the computer's clock: start minus offset.
  function correctedStart(session, off) {
    const d = new Date(session.startT - off * 1000);
    return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }

  // ---- Accounting check (requirements C5) ---------------------------------

  /*
   * written: { allRows, sessionRows, verified } where the counts come from
   * reading the saved files back, or null before saving.
   */
  function accounting(analysis, written) {
    const c = analysis.counts;
    const lineSum = KINDS.reduce((n, k) => n + c[k], 0);
    const w = written || {};
    const sessionTotal = analysis.sessions.reduce((n, s) => n + s.rows.length, 0);
    const checks = [
      { label: 'Every line of the raw file is classified', ok: lineSum === analysis.lineCount,
        detail: `${fmtInt(lineSum)} of ${fmtInt(analysis.lineCount)} lines` },
      { label: 'Every data row is in a session', ok: sessionTotal === c.data,
        detail: `${fmtInt(sessionTotal)} of ${fmtInt(c.data)} rows` },
      { label: 'No lines that could not be read', ok: c.rejected === 0,
        detail: c.rejected ? `${fmtInt(c.rejected)} listed below` : 'none' },
    ];
    if (written) {
      checks.push(
        { label: 'Rows in the all-rows file (read back from disk)', ok: w.allRows === c.data,
          detail: `${w.allRows == null ? 'not saved' : fmtInt(w.allRows)} of ${fmtInt(c.data)}` },
        { label: 'Rows in the session files (read back from disk)', ok: w.sessionRows === c.data,
          detail: `${w.sessionRows == null ? 'not saved' : fmtInt(w.sessionRows)} of ${fmtInt(c.data)}` },
        { label: 'Raw file saved unchanged (read back from disk)', ok: w.rawOk === true,
          detail: w.rawOk ? `${fmtInt(analysis.byteCount)} bytes` : 'not confirmed' },
      );
    }
    const unaccounted = written
      ? Math.max(0, c.data - Math.min(w.allRows || 0, w.sessionRows || 0)) + Math.abs(analysis.lineCount - lineSum)
      : Math.abs(analysis.lineCount - lineSum) + Math.abs(c.data - sessionTotal);
    return {
      checks,
      lineSum,
      unaccounted,
      ok: checks.every((x) => x.ok),
      mismatch: checks.some((x) => !x.ok && x.label !== 'No lines that could not be read'),
    };
  }

  // Collapse sorted line numbers into "12-40, 57" style ranges.
  function lineRanges(lines, max = 40) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      let j = i;
      while (j + 1 < lines.length && lines[j + 1] === lines[j] + 1) j++;
      out.push(i === j ? String(lines[i]) : `${lines[i]}-${lines[j]}`);
      i = j;
    }
    if (out.length > max) return out.slice(0, max).join(', ') + `, and ${out.length - max} more ranges`;
    return out.join(', ');
  }

  // ---- Check report (requirements 8.2) --------------------------------------

  /*
   * ctx: { mode: 'sensor' | 'file' | 'demo', firmware, sourceName, sha256,
   *        folder, createdAt, download: {...} | null, written, settings,
   *        clockOffsetSeconds, files: [{name, bytes}] }
   */
  function checkReport(analysis, ctx) {
    const a = analysis;
    const acc = accounting(a, ctx.written || null);
    const L = [];
    const hr = (t) => { L.push(''); L.push(t); L.push('-'.repeat(t.length)); };
    const modeText = {
      sensor: 'downloaded from the sensor',
      demo: 'Demo mode: simulated sensor (not real data)',
      file: 'saved raw file checked again without the sensor',
    }[ctx.mode];
    L.push(`${TOOL}: check report${ctx.mode === 'demo' ? ' (Simulated sensor)' : ''}`);
    L.push('');
    L.push(`Source:        ${ctx.sourceName} (${fmtInt(a.byteCount)} bytes)`);
    if (ctx.sha256) L.push(`SHA-256:       ${ctx.sha256}`);
    L.push(`Mode:          ${modeText}`);
    L.push(`Firmware:      ${firmwareLine(ctx.firmware)}`);
    L.push(`Export folder: ${ctx.folder}`);
    L.push(`Report made:   ${ctx.createdAt}`);

    hr('Settings used');
    const s = a.settings;
    L.push(`Year of recording:        ${s.year}`);
    L.push(`Download date:            ${s.referenceDate}`);
    L.push(`Rows dated after ${s.cutoff} were given the year ${s.year - 1}.`);
    L.push(`Sensor clock offset:      ${s.clockOffsetSeconds == null ? 'unknown' : `${s.clockOffsetSeconds} s (${describeOffset(s.clockOffsetSeconds)})`}`);
    if (clockReset(s.clockOffsetSeconds)) {
      L.push('The sensor clock had been reset (it counts from 1 January 1970). No corrected start times are given.');
    }
    L.push(`New session after a gap of more than ${s.gapMinutes} minutes.`);
    L.push(`Sessions under ${s.minRows} rows are labelled short (and still exported).`);
    if (ctx.download && ctx.download.quietSeconds != null) {
      L.push(`Download ends ${ctx.download.quietSeconds} s after the end prompt, or after ${ctx.download.silenceSeconds} s of silence without it.`);
    }

    if (ctx.download) {
      const d = ctx.download;
      hr('Download');
      L.push(`Ended with the sensor's end prompt: ${d.endedWithPrompt ? 'yes' : 'NO'} (${d.reasonText})`);
      L.push(`Duration: ${(d.elapsedMs / 1000).toFixed(1)} s, ${fmtInt(a.byteCount)} bytes in ${fmtInt(d.chunkCount)} pieces.`);
      L.push(`Data arriving after an apparent end: ${d.afterEnd.length ? `${d.afterEnd.length} time(s); all of it was kept` : 'none'}`);
      for (const e of d.afterEnd) L.push(`  more data after byte ${fmtInt(e.atByte)}, ${(e.t / 1000).toFixed(1)} s into the download`);
      L.push(`Pauses longer than 1 s: ${d.pauses.length ? d.pauses.length : 'none'}`);
      for (const p of d.pauses) L.push(`  ${(p.ms / 1000).toFixed(1)} s pause after byte ${fmtInt(p.atByte)}`);
    }

    hr(`Accounting check: ${acc.ok ? 'PASSED' : 'FAILED'}`);
    L.push(`Lines in the raw file: ${fmtInt(a.lineCount)}`);
    for (const k of KINDS) L.push(`  ${fmtInt(a.counts[k]).padStart(9)}  ${KIND_LABELS[k]}`);
    L.push(`  ${fmtInt(acc.lineSum).padStart(9)}  total`);
    L.push('');
    for (const c of acc.checks) L.push(`${c.ok ? 'ok  ' : 'FAIL'}  ${c.label}: ${c.detail}`);
    L.push(`Unaccounted data rows: ${fmtInt(acc.unaccounted)}`);

    hr('Rows per calendar day');
    if (!a.perDay.length) L.push('No data rows.');
    for (const d of a.perDay) L.push(`  ${longDate(d.date).padEnd(18)} ${fmtInt(d.rows).padStart(8)}`);

    hr(`Sessions (${a.sessions.length})`);
    const off = ctx.clockOffsetSeconds;
    const corrected = showCorrected(off);
    for (const x of a.sessions) {
      L.push(`  ${String(x.index).padStart(3)}. ${x.start} to ${x.end}, ${formatDuration(x.durationSeconds)}, ` +
        `${fmtInt(x.rows.length)} rows, SmO2 ${x.firstSmo2} to ${x.lastSmo2}${x.short ? ', SHORT' : ''}` +
        `${corrected ? `, start on computer clock about ${correctedStart(x, off)}` : ''}`);
      L.push(`       ${x.fileName}`);
    }
    if (!a.sessions.length) L.push('No recordings were found.');

    hr(`Lines that could not be read (${a.rejected.length})`);
    if (!a.rejected.length) L.push('None.');
    for (const r of a.rejected) L.push(`  line ${r.line}: ${r.reason}\n      ${r.text}`);

    hr(`Other text in the download (${a.other.length})`);
    if (!a.other.length) L.push('None.');
    for (const r of a.other) L.push(`  line ${r.line}: ${r.text}`);

    if (a.headers.length) {
      hr('Column header from the sensor');
      for (const h of a.headers) L.push(`  line ${h.line}: ${h.text}`);
      L.push('  In the CSV files these columns are smo2_live, smo2_avg, thb, lap, extra.');
    }

    hr(`Gaps inside sessions (${a.gaps.list.length})`);
    if (a.gaps.interval) L.push(`Rows are normally ${a.gaps.interval} s apart. Listed: spacings over ${2 * a.gaps.interval} s, where the sensor holds no row.`);
    if (!a.gaps.list.length) L.push('None.');
    for (const g of a.gaps.list) L.push(`  session ${g.session}: ${formatDuration(Math.round(g.seconds))} after ${g.after} (about ${g.missing} rows not stored)`);

    hr(`Rows given the previous year (${a.movedLines.length})`);
    L.push(a.movedLines.length ? `  lines ${lineRanges(a.movedLines, 1000)}` : 'None.');

    hr('Other notes');
    L.push(`Rows with more than 5 fields after the time: ${a.moreLines.length}` +
      (a.moreLines.length ? ` (extra fields are in the all-rows file, column more_fields; lines ${lineRanges(a.moreLines)})` : ''));
    L.push(`Rows with fewer than 4 fields after the time: ${a.fewerLines.length}` +
      (a.fewerLines.length ? ` (lines ${lineRanges(a.fewerLines)})` : ''));
    L.push(`Rows after a stray ">": ${a.strayLines.length}` +
      (a.strayLines.length ? ` (lines ${lineRanges(a.strayLines)})` : ''));
    L.push(`Rows with the same timestamp as the row before: ${a.duplicates} (kept, in raw-file order)`);

    if (ctx.files && ctx.files.length) {
      hr('Files in this folder');
      for (const f of ctx.files) L.push(`  ${f.name} (${fmtInt(f.bytes)} bytes)`);
    }
    L.push('');
    L.push('Session times are the sensor clock times. Computer time is about sensor time minus clock_offset_seconds,');
    L.push('valid only if the sensor clock was not reset between recording and download.');
    return L.join('\n') + '\n';
  }

  return {
    TOOL_NAME, VERSION, TOOL, YEAR_COMMENT, CSV_HEADER, ALL_ROWS_HEADER, DEFAULTS,
    CLOCK_LIMIT_SECONDS, CLOCK_RESET_SECONDS, KINDS, KIND_LABELS,
    pyStrip, trimField, bytesToLatin1, latin1ToBytes, decodeAscii, splitLines, showLine,
    isValidDate, compareDates, addDays, dateText, localDateOf, parseDateText, longDate, allowanceDays,
    readLine, analyse, splitSessions,
    sessionCsv, allRowsCsv, countCsvRows, deviceInfoText, parseDeviceInfo, firmwareLine,
    isValidCode, folderName, stamp, localIso, parseRawFileName, portLabel, formatDuration, fmtInt,
    endsWithPrompt, cleanReply, parseSensorClock, clockOffsetSeconds, describeOffset, clockOk,
    clockReset, showCorrected, correctedStart, accounting, lineRanges, checkReport,
  };
});
