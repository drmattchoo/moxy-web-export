/*
 * app.js: the page. Uses MoxyCore (core.js), MoxySensor (sensor.js) and
 * MoxySim (sim.js, demo mode only). Requirements section 10 describes the
 * flow; section 13 the messages, which are used word for word.
 */
(function () {
  'use strict';
  const C = window.MoxyCore;
  const S = window.MoxySensor;
  const Sim = window.MoxySim;
  const $ = (id) => document.getElementById(id);

  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo') === '1';
  const SCENARIO = DEMO ? (params.get('scenario') || '') : '';

  const MSG = {
    unsupported: 'Open this page in Google Chrome or Microsoft Edge on a computer.',
    noPort: 'No sensor selected. Click Connect sensor and choose the Moxy.',
    busy: 'The sensor is in use by another program. Close GoldenCheetah or any virtual machine, then try again.',
    noAnswer: 'The sensor did not answer. Unplug it, press its button once, plug it back in and try again. Use a data cable, not a charge-only cable.',
    unplugged: 'The sensor was unplugged. Plug it back in and click Connect sensor.',
    noEndPrompt: 'The download stopped before the sensor said it had finished. The files were saved, but do not erase the sensor. Connect and download again.',
    checkFailed: 'Some lines could not be read. They are listed below and in the check report. Do not erase the sensor; send the folder to the maintainer.',
    noSessions: 'No recordings were found. The raw file was saved; send it to the maintainer. Do not erase the sensor.',
    folderExists: 'A folder with this name already exists. Change the participant code or date.',
    folderPermission: 'Allow access to the save folder again.',
    serialBlocked: "Your computer's settings block this page from using the sensor. Ask IT to allow it for this site.",
    folderBlocked: "Your computer's settings block this page from saving files. Ask IT to allow it for this site.",
    writeMismatch: 'The saved files do not hold every data row. Do not erase the sensor; send the folder to the maintainer.',
  };

  // ---- Browser support (requirements P2) ---------------------------------

  const hasFolder = typeof window.showDirectoryPicker === 'function';
  const hasSerial = DEMO || ('serial' in navigator && navigator.serial);
  if (!hasFolder || !hasSerial) {
    $('unsupported').hidden = false;
    return;
  }
  $('app').hidden = false;
  $('version').textContent = 'v' + C.VERSION;
  $('footer-version').textContent = C.TOOL;
  if (DEMO) {
    $('demo-banner').hidden = false;
    document.title = 'Demo mode: Moxy Data Export';
  }

  // ---- State -----------------------------------------------------------------

  const st = {
    dir: null,         // FileSystemDirectoryHandle of the parent save folder
    dirOk: false,      // readwrite permission granted
    port: null,
    link: null,        // SensorLink
    connected: false,
    sensor: null,      // what the sensor said on connect
    busy: null,        // 'connect' | 'download' | 'save' | 'erase' | 'check'
    stop: null,
    unsaved: false,    // bytes received but not yet saved
    rawFile: null,     // a saved raw file opened for re-processing
    last: null,        // last sensor export, for the erase guard
    saved: null,       // last export of any kind, for step 5
    fallback: null,    // { name, bytes } if saving to the folder failed
    consoleLines: [],
  };

  // ---- Small helpers -----------------------------------------------------------

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return e;
  }

  // Show one or more messages: say(target, 'error', text) or
  // say(target, [['warn', text], ['ok', text2]]).
  function say(target, kind, text) {
    const box = typeof target === 'string' ? $(target) : target;
    const items = Array.isArray(kind) ? kind : (kind ? [[kind, text]] : []);
    box.textContent = '';
    box.className = 'msg';
    if (items.length === 1) {
      box.classList.add(items[0][0]);
      box.textContent = items[0][1];
      box.setAttribute('role', items[0][0] === 'error' ? 'alert' : 'status');
      return;
    }
    for (const [k, t] of items) box.append(el('p', { class: 'msg ' + k }, t));
  }

  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const enc = new TextEncoder();

  function clog(dir, text) {
    const d = new Date();
    const line = `${C.localIso(d)}.${pad(d.getMilliseconds(), 3)} ${dir} ${text}`;
    st.consoleLines.push(line);
    const pre = $('console');
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4;
    pre.append(line + '\n');
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  }
  clog('--', `${C.TOOL} console log${DEMO ? ' (Simulated sensor, demo mode)' : ''}`);

  function downloadBlob(name, bytes) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain' }));
    const a = el('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function sha256(bytes) {
    try {
      const h = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) {
      return null;
    }
  }

  const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  // ---- Settings (Advanced) -------------------------------------------------

  const SETTINGS = [
    ['gapMinutes', 's-gap', 1, 1440],
    ['minRows', 's-min', 1, 100000],
    ['quietSeconds', 's-quiet', 1, 60],
    ['silenceSeconds', 's-silence', 5, 300],
  ];
  const settings = Object.assign({}, C.DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem('moxy-settings') || '{}');
    for (const [k, , lo, hi] of SETTINGS) {
      if (Number.isFinite(saved[k]) && saved[k] >= lo && saved[k] <= hi) settings[k] = saved[k];
    }
  } catch (e) { /* defaults */ }

  function showSettings() {
    for (const [k, id] of SETTINGS) {
      $(id).value = settings[k];
      $(id).removeAttribute('aria-invalid');
    }
  }
  for (const [k, id, lo, hi] of SETTINGS) {
    $(id).addEventListener('change', () => {
      const v = Number($(id).value);
      if (Number.isInteger(v) && v >= lo && v <= hi) {
        settings[k] = v;
        $(id).removeAttribute('aria-invalid');
        try { localStorage.setItem('moxy-settings', JSON.stringify(settings)); } catch (e) { /* not kept */ }
      } else {
        $(id).setAttribute('aria-invalid', 'true');
      }
    });
  }
  $('btn-defaults').addEventListener('click', () => {
    Object.assign(settings, C.DEFAULTS);
    try { localStorage.removeItem('moxy-settings'); } catch (e) { /* ignore */ }
    showSettings();
  });
  showSettings();

  // ---- Step 1: session details -------------------------------------------------

  const now0 = new Date();
  $('f-date').value = C.dateText(C.localDateOf(now0));
  $('f-year').value = String(now0.getFullYear());

  function readForm(showErrors) {
    const date = $('f-date').value;
    const yearText = $('f-year').value.trim();
    const study = $('f-study').value.trim();
    const participant = $('f-part').value.trim();
    const year = Number(yearText);
    const problems = [];
    const mark = (id, bad) => { if (showErrors || $(id).value) $(id).setAttribute('aria-invalid', bad ? 'true' : 'false'); };
    const dateOk = !!C.parseDateText(date);
    const yearOk = /^\d{4}$/.test(yearText) && year >= 2000 && year <= 2100;
    const studyOk = C.isValidCode(study);
    const partOk = C.isValidCode(participant);
    mark('f-date', !dateOk); mark('f-year', !yearOk); mark('f-study', !studyOk); mark('f-part', !partOk);
    if (!dateOk) problems.push('Enter the session date.');
    if (!yearOk) problems.push('Enter the year of recording (four digits).');
    if (study && !studyOk) problems.push('Study code: letters, numbers and hyphens only.');
    if (participant && !partOk) problems.push('Participant code: letters, numbers and hyphens only.');
    if (!study || !participant) problems.push('Enter the study code and the participant code.');
    return { date, year, study, participant, valid: problems.length === 0, problems };
  }

  function onFormInput() {
    const f = readForm(false);
    $('folder-name').textContent = f.valid ? C.folderName({ ...f, demo: DEMO }) : '(fill in the details)';
    const typed = $('f-study').value || $('f-part').value;
    if (f.valid) say('msg1', 'ok', 'Details complete.');
    else if (typed) say('msg1', 'warn', f.problems.join(' '));
    else say('msg1');
    update();
  }
  for (const id of ['f-date', 'f-year', 'f-study', 'f-part']) $(id).addEventListener('input', onFormInput);
  $('details').addEventListener('submit', (e) => e.preventDefault());

  // ---- Step 2: save folder -------------------------------------------------------

  const db = {
    open() {
      return new Promise((resolve, reject) => {
        const r = indexedDB.open('moxy-data-export', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },
    async get(key) {
      const d = await db.open();
      return new Promise((resolve, reject) => {
        const r = d.transaction('kv').objectStore('kv').get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },
    async set(key, value) {
      const d = await db.open();
      return new Promise((resolve, reject) => {
        const t = d.transaction('kv', 'readwrite');
        t.objectStore('kv').put(value, key);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
    },
  };

  async function permission(handle, ask) {
    const opts = { mode: 'readwrite' };
    try {
      let p = await handle.queryPermission(opts);
      if (p !== 'granted' && ask) p = await handle.requestPermission(opts);
      return p === 'granted';
    } catch (e) {
      if (e && e.name === 'SecurityError') say('msg2', 'error', MSG.folderBlocked);
      return false;
    }
  }

  function showFolder() {
    $('folder-none').hidden = !!st.dir;
    $('folder-some').hidden = !st.dir;
    if (st.dir) $('folder-label').textContent = st.dir.name;
    $('folder-allow-row').hidden = !st.dir || st.dirOk;
    if (st.dir && !st.dirOk) say('msg2', 'warn', MSG.folderPermission);
    else if (st.dir) say('msg2', 'ok', 'Save folder ready.');
    update();
  }

  async function chooseFolder() {
    try {
      const h = await window.showDirectoryPicker({ id: 'moxy-data-export', mode: 'readwrite' });
      st.dir = h;
      st.dirOk = await permission(h, true);
      try { await db.set('folder', h); } catch (e) { /* not remembered; still usable now */ }
      showFolder();
    } catch (e) {
      if (e && e.name === 'AbortError') say('msg2', 'info', 'No folder chosen.');
      else if (e && e.name === 'SecurityError') say('msg2', 'error', MSG.folderBlocked);
      else say('msg2', 'error', `The folder could not be opened (${e && e.name}). Choose another folder.`);
    }
  }
  $('btn-folder').addEventListener('click', chooseFolder);
  $('btn-folder-change').addEventListener('click', chooseFolder);
  $('btn-folder-allow').addEventListener('click', async () => {
    st.dirOk = await permission(st.dir, true);
    showFolder();
  });

  (async () => {
    try {
      const h = await db.get('folder');
      if (h && h.kind === 'directory' && !st.dir) {
        st.dir = h;
        st.dirOk = await permission(h, false);
        showFolder();
      }
    } catch (e) { /* nothing remembered */ }
  })();

  // Before any write: is the folder still usable?
  async function folderReady(msgId) {
    if (!st.dir) return false;
    st.dirOk = await permission(st.dir, false);
    if (!st.dirOk) {
      showFolder();
      say(msgId, 'error', MSG.folderPermission);
      return false;
    }
    return true;
  }

  async function exists(dir, name) {
    try {
      await dir.getDirectoryHandle(name);
      return true;
    } catch (e) {
      if (e && e.name === 'NotFoundError') return false;
      if (e && e.name === 'TypeMismatchError') return true;   // a file has that name
      throw e;
    }
  }

  // Create a file that must not exist yet, write it, and read it back.
  async function writeNew(dir, name, data) {
    let there = true;
    try {
      await dir.getFileHandle(name);
    } catch (e) {
      if (e && e.name === 'NotFoundError') there = false;
      else throw e;
    }
    if (there) throw new Error(`${name} already exists and was not overwritten`);
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(bytes);
    await w.close();
    const back = new Uint8Array(await (await fh.getFile()).arrayBuffer());
    return { name, bytes: back.length, back };
  }

  // ---- Serial access -----------------------------------------------------

  function demoSerial() {
    const sensor = {
      log: window.MOXY_DEMO_LOG || '',
      firmware: 'Simulated sensor',
      banner: 'Simulated sensor',
      clockOffsetSeconds: -190,
      battery: 'Battery 3.98 V (87%)',
      updateMode: 'Update mode 2 (2 s)',
    };
    const o = { sensor };
    switch (SCENARIO) {
      case 'nopick': o.pick = 'none'; break;
      case 'policy': o.pick = 'policy'; break;
      case 'busy': o.busy = true; break;
      case 'silent': sensor.silent = true; break;
      case 'pause': sensor.pauseAt = 0.5; sensor.pauseMs = 6000; break;
      case 'early': sensor.earlyPromptAt = 0.4; sensor.earlyPromptMs = 1500; break;
      case 'unplug': sensor.unplugAt = 0.5; break;
      case 'clockok': sensor.clockOffsetSeconds = 25; break;
      case 'clockbad': sensor.timeReply = 'RTC not set'; break;
      case 'empty': sensor.log = ''; break;
      case 'damaged':
        sensor.log = sensor.log.replace('10-28,8:0:10,', '1O-28,8:0:10,').replace('10-28,8:0:20,', '10-28,8:0,')
          .replace('10-28,8:0:30,', '2-30,8:0:30,');
        break;
      default: break;
    }
    return new Sim.SimSerial(o);
  }
  const serialApi = DEMO ? demoSerial() : navigator.serial;
  if (DEMO) window.__demoSerial = serialApi;   // for tests and the manual's screenshots

  serialApi.addEventListener('disconnect', (e) => {
    if (st.port && e && e.target === st.port) onUnplugged();
  });

  function onUnplugged() {
    if (!st.connected && !st.link) return;
    st.connected = false;
    st.link = null;
    st.port = null;
    clog('--', 'sensor unplugged');
    say('msg3', 'error', MSG.unplugged);
    $('btn-disconnect').hidden = true;
    update();
  }

  function sensorErrorText(e) {
    const code = e && e.code;
    if (code === 'unplugged') return MSG.unplugged;
    if (code === 'busy') return MSG.busy;
    if (code === 'policy') return MSG.serialBlocked;
    if (code === 'no-answer') return MSG.noAnswer;
    return `Something went wrong talking to the sensor (${e && (e.message || e.name)}). Unplug it, plug it back in and click Connect sensor.`;
  }

  // ---- Step 3: connect -------------------------------------------------------

  function showSensorInfo() {
    const s = st.sensor;
    $('sensor-info').hidden = !s;
    if (!s) { say('clock-msg'); return; }
    $('i-firmware').textContent = s.firmware || '(no reply)';
    $('i-clock').textContent = s.deviceClock || '(no reply)';
    $('i-pc').textContent = s.computerClock.replace('T', ' ');
    $('i-batt').textContent = s.battery || '(no reply)';
    $('i-um').textContent = s.updateMode || '(no reply)';
    const off = s.clockOffsetSeconds;
    const od = $('i-offset');
    od.textContent = off == null ? 'unknown' : `${C.describeOffset(off)} (${off > 0 ? '+' : ''}${off} s)`;
    od.className = off == null ? '' : (C.clockOk(off) ? 'good' : 'bad');
    if (off == null) {
      say('clock-msg', 'warn', `The sensor clock reply could not be read. The sensor replied: "${s.clockRaw.replace(/\s+/g, ' ').trim() || '(nothing)'}". ` +
        'Compare the sensor clock with the computer clock by eye and note the difference on the paper session log.');
    } else if (C.clockReset(off)) {
      say('clock-msg', 'error', `The sensor clock has been reset: it reads ${s.deviceClock.split('\n').pop()}, counting from 1 January 1970. ` +
        'Recordings already on the sensor keep the dates and times the clock showed when they were made; they are not corrected. ' +
        'New recordings will be dated 1 January until the clock is set. Download first, then set the sensor clock with Moxy\'s own set-up software and connect again to check it.');
    } else if (!C.clockOk(off)) {
      say('clock-msg', 'error', `The sensor clock is more than 2 minutes off: ${C.describeOffset(off)}. ` +
        'Session times in the files are the sensor\'s times and are not changed. Download first; the difference is saved with the files. ' +
        'Then reset the sensor clock with Moxy\'s own set-up software and connect again to check it.');
    } else {
      say('clock-msg', 'ok', 'The sensor clock is within 2 minutes of the computer clock.');
    }
  }

  async function connect() {
    if (st.busy) return;
    st.busy = 'connect';
    update();
    say('msg3', DEMO ? 'info' : null, 'Demo mode: the port picker does not open. Connecting to the simulated sensor.');
    st.sensor = null;
    showSensorInfo();
    const t0 = performance.now();
    let port;
    try {
      port = await serialApi.requestPort();
    } catch (e) {
      st.busy = null;
      const quick = performance.now() - t0 < 400;
      if (e && e.name === 'SecurityError') say('msg3', 'error', MSG.serialBlocked);
      else if (e && e.name === 'NotFoundError' && quick && !DEMO) say('msg3', 'error', MSG.serialBlocked);
      else say('msg3', 'error', MSG.noPort);
      clog('--', `port picker: ${e && e.name}: ${e && e.message}`);
      update();
      return;
    }
    const link = new S.SensorLink(port, { log: clog });
    try {
      await link.open();
    } catch (e) {
      st.busy = null;
      clog('--', `could not open the port: ${e && (e.detail || e.message)}`);
      if (e.code === 'policy') say('msg3', 'error', MSG.serialBlocked);
      else if (!e.isUsb) {
        say('msg3', [['error', MSG.busy],
          ['warn', 'The port you chose is not a USB port, so it is probably not the Moxy. Click Connect sensor again and choose the Moxy: ' +
            'on a Mac its name contains "usbserial"; on Windows it is "USB Serial Port (COM...)".']]);
      } else {
        say('msg3', [['error', MSG.busy],
          ['info', 'If nothing else is open: close every other tab or window that shows this page (including older versions of it), ' +
            'unplug the sensor for 5 seconds, plug it back in and click Connect sensor again. If it still fails, restart the computer: ' +
            `a program that stopped responding can keep the port. Then save the console log (step 7) for the maintainer. Browser message: ${e.detail || e.message}`]]);
      }
      update();
      return;
    }
    st.port = port;
    st.link = link;
    try {
      say('msg3', 'info', 'Waking the sensor...');
      if (!(await link.wake())) {
        say('msg3', 'error', MSG.noAnswer);
        await link.close();
        st.link = null;
        st.port = null;
        return;
      }
      say('msg3', 'info', 'Reading firmware, clock, battery and update mode...');
      const ver = await link.command('ver');
      const time = await link.command('time');
      const pcTime = new Date(time.at);
      const batt = await link.command('batt');
      const um = await link.command('um');
      st.sensor = {
        firmware: ver.text,
        deviceClock: time.text,
        clockRaw: time.raw,
        battery: batt.text,
        updateMode: um.text,
        port: DEMO ? 'simulated sensor (demo mode)' : C.portLabel(port.getInfo ? port.getInfo() : null),
        computerClock: C.localIso(pcTime),
        clockOffsetSeconds: C.clockOffsetSeconds(time.text, pcTime),
      };
      st.connected = true;
      $('btn-disconnect').hidden = false;
      say('msg3', 'ok', DEMO ? 'Connected to the simulated sensor (demo mode).' : 'Sensor connected.');
      showSensorInfo();
    } catch (e) {
      say('msg3', 'error', sensorErrorText(e));
      try { await link.close(); } catch (x) { /* gone */ }
      st.link = null;
      st.port = null;
      st.connected = false;
    } finally {
      st.busy = null;
      update();
    }
  }
  $('btn-connect').addEventListener('click', connect);

  async function disconnect() {
    if (st.busy) return;
    const link = st.link;
    st.connected = false;
    st.link = null;
    st.port = null;
    $('btn-disconnect').hidden = true;
    if (link) await link.close();
    say('msg3', 'info', 'Sensor disconnected. You can unplug it.');
    update();
  }
  $('btn-disconnect').addEventListener('click', disconnect);

  // ---- Step 4: download ------------------------------------------------------

  async function download() {
    if (st.busy || !st.connected || !st.link) return;
    const f = readForm(true);
    if (!f.valid) { say('msg4', 'error', f.problems.join(' ')); return; }
    const folder = C.folderName({ ...f, demo: DEMO });
    clearResults();
    if (!(await folderReady('msg4'))) return;
    if (await exists(st.dir, folder)) { say('msg4', 'error', MSG.folderExists); return; }

    const startedAt = new Date();
    const stamp = C.stamp(startedAt);
    st.busy = 'download';
    st.unsaved = true;
    st.stop = { requested: false };
    $('btn-stop').hidden = false;
    $('progress').hidden = false;
    $('progress').textContent = 'Asking the sensor for its data...';
    say('msg4', 'info', 'Downloading. Keep the sensor plugged in and this page open.');
    update();
    let dl;
    try {
      dl = await st.link.download({
        quietMs: settings.quietSeconds * 1000,
        silenceMs: settings.silenceSeconds * 1000,
        stop: st.stop,
        onProgress: (n, ms) => {
          $('progress').textContent = `${C.fmtInt(n)} bytes received (${Math.round(ms / 1000)} s)`;
        },
      });
    } catch (e) {
      st.busy = null;
      st.unsaved = false;
      $('btn-stop').hidden = true;
      say('msg4', 'error', sensorErrorText(e));
      if (e && e.code === 'unplugged') onUnplugged();
      update();
      return;
    }
    $('btn-stop').hidden = true;
    $('progress').textContent = `${C.fmtInt(dl.bytes.length)} bytes received in ${(dl.elapsedMs / 1000).toFixed(1)} s. Saving...`;
    if (dl.reason === 'unplugged') onUnplugged();
    else {
      try { await st.link.exit(); } catch (e) { /* the files matter more */ }
    }
    const s = st.sensor;
    await exportFiles({
      mode: DEMO ? 'demo' : 'sensor',
      bytes: dl.bytes,
      stamp,
      folder,
      details: f,
      firmware: s.firmware,
      rawName: `raw_gd_${stamp}.txt`,
      deviceInfo: C.deviceInfoText({
        firmware: s.firmware, deviceClock: s.deviceClock, battery: s.battery, updateMode: s.updateMode,
        port: s.port, downloadedAt: C.localIso(startedAt), computerClock: s.computerClock,
        clockOffsetSeconds: s.clockOffsetSeconds,
      }),
      download: dl,
      referenceDate: C.localDateOf(startedAt),
      clockOffsetSeconds: s.clockOffsetSeconds,
      sourceText: `${DEMO ? 'Simulated sensor (demo mode)' : 'Downloaded from the sensor'} at ${C.localIso(startedAt).replace('T', ' ')}`,
    });
  }
  $('btn-download').addEventListener('click', download);
  $('btn-stop').addEventListener('click', () => {
    if (st.stop) st.stop.requested = true;
    $('btn-stop').disabled = true;
  });

  /*
   * Write the export folder. Order: raw file first (so the bytes are safe
   * whatever happens next), device info, session files, all-rows file,
   * console log, check report. Every file is read back; the accounting
   * check uses the counts read back from disk.
   */
  async function exportFiles(job) {
    st.busy = 'save';
    update();
    const written = { allRows: null, sessionRows: null, rawOk: false };
    const files = [];
    const problems = [];
    let dir;
    try {
      dir = await st.dir.getDirectoryHandle(job.folder, { create: true });
    } catch (e) {
      clog('--', `could not create the folder ${job.folder}: ${e && e.name}: ${e && e.message}`);
      st.fallback = { name: job.rawName, bytes: job.bytes };
      $('fallback-row').hidden = false;
      say('msg4', 'error', e && e.name === 'SecurityError' ? MSG.folderBlocked
        : `The export folder could not be made (${e && e.name}). ${MSG.folderPermission} Use the button below to keep the raw file.`);
      st.busy = null;
      update();
      return;
    }
    const put = async (name, data) => {
      try {
        const r = await writeNew(dir, name, data);
        files.push({ name, bytes: r.bytes });
        return r;
      } catch (e) {
        problems.push(`${name}: ${e && e.message}`);
        clog('--', `could not save ${name}: ${e && e.name}: ${e && e.message}`);
        return null;
      }
    };

    const raw = await put(job.rawName, job.bytes);
    written.rawOk = !!raw && sameBytes(raw.back, job.bytes);
    if (!written.rawOk) {
      st.fallback = { name: job.rawName, bytes: job.bytes };
      $('fallback-row').hidden = false;
    } else {
      st.unsaved = false;
    }
    if (job.deviceInfo != null) await put(job.deviceInfoName || `device_info_${job.stamp}.txt`, job.deviceInfo);

    const analysis = C.analyse(job.bytes, {
      year: job.details.year,
      referenceDate: job.referenceDate,
      clockOffsetSeconds: job.clockOffsetSeconds,
      gapMinutes: settings.gapMinutes,
      minRows: settings.minRows,
    });

    let sessionRows = 0;
    for (const s of analysis.sessions) {
      const r = await put(s.fileName, C.sessionCsv(s, job.firmware));
      if (r) sessionRows += C.countCsvRows(new TextDecoder().decode(r.back));
    }
    written.sessionRows = sessionRows;
    const all = await put(`all_rows_${job.stamp}.csv`, C.allRowsCsv(analysis, job.firmware));
    written.allRows = all ? C.countCsvRows(new TextDecoder().decode(all.back)) : null;

    const reportName = `check_report_${job.stamp}.txt`;
    const consoleName = `console_${job.stamp}.txt`;
    const hash = await sha256(job.bytes);
    const ctx = {
      mode: job.mode,
      firmware: job.firmware,
      sourceName: job.rawName,
      sha256: hash,
      folder: `${st.dir.name}/${job.folder}`,
      createdAt: C.localIso(new Date()),
      download: job.download || null,
      written,
      clockOffsetSeconds: job.clockOffsetSeconds,
      files: files.slice(),
    };
    await put(consoleName, st.consoleLines.join('\n') + '\n');
    ctx.files = files.slice();
    await put(reportName, C.checkReport(analysis, ctx));
    const acc = C.accounting(analysis, written);

    const result = {
      mode: job.mode, folder: job.folder, folderPath: `${st.dir.name}/${job.folder}`, files, problems,
      analysis, acc, written, download: job.download || null, firmware: job.firmware, sourceText: job.sourceText,
      clockOffsetSeconds: job.clockOffsetSeconds, settings: { year: job.details.year, gapMinutes: settings.gapMinutes, minRows: settings.minRows },
      referenceDate: job.referenceDate,
    };
    st.saved = result;
    if (job.mode !== 'file') {
      st.last = {
        demo: job.mode === 'demo',
        saved: written.rawOk && problems.length === 0,
        endedWithPrompt: !!(job.download && job.download.endedWithPrompt),
        checkOk: acc.ok,
        sessions: analysis.sessions.length,
        firmware: job.firmware,
        dataTexts: analysis.dataTexts,
        options: { year: job.details.year, referenceDate: job.referenceDate, clockOffsetSeconds: job.clockOffsetSeconds,
          gapMinutes: settings.gapMinutes, minRows: settings.minRows },
      };
    }
    $('progress').hidden = true;
    renderResults(result);
    st.busy = null;
    update();
    $('results').scrollIntoView({ block: 'start', behavior: 'auto' });
  }

  function clearResults() {
    $('results').hidden = true;
    $('fallback-row').hidden = true;
    st.fallback = null;
    st.saved = null;
    say('msg4');
    $('result-line').textContent = '';
    $('result-files').textContent = '';
    $('result-reminder').hidden = true;
  }

  $('btn-fallback').addEventListener('click', () => {
    if (st.fallback) downloadBlob(st.fallback.name, st.fallback.bytes);
    st.unsaved = false;
  });

  // ---- Results ---------------------------------------------------------------

  function renderResults(r) {
    const a = r.analysis;
    $('results').hidden = false;
    $('res-source').textContent = `${r.sourceText} (${C.fmtInt(a.byteCount)} bytes, ${C.fmtInt(a.lineCount)} lines).`;

    // Messages (requirements 13)
    const msgs = [];
    if (r.download && !r.download.endedWithPrompt) {
      msgs.push(['error', r.download.reason === 'stopped'
        ? 'The download was stopped before the sensor said it had finished. The files were saved, but do not erase the sensor. Connect and download again.'
        : MSG.noEndPrompt]);
    }
    if (a.rejected.length) msgs.push(['error', MSG.checkFailed]);
    else if (r.acc.mismatch) msgs.push(['error', MSG.writeMismatch]);
    if (!a.sessions.length) msgs.push(['error', MSG.noSessions]);
    if (r.problems.length) msgs.push(['error', `Some files could not be saved: ${r.problems.join('; ')}`]);
    if (!msgs.length) {
      msgs.push(['ok', `Download checked: all ${C.fmtInt(a.counts.data)} data rows are in the saved files.`]);
    }
    say('msg4', msgs);

    // Accounting check
    const box = el('div', { class: 'check' + (r.acc.ok ? '' : ' fail'), id: 'check-box' });
    box.append(el('h3', {}, `Accounting check: ${r.acc.ok ? 'passed' : 'failed'}`));
    box.append(el('p', {}, `${C.fmtInt(a.lineCount)} lines in the raw file:`));
    const counts = el('div', { class: 'counts' });
    for (const k of C.KINDS) counts.append(el('span', {}, C.fmtInt(a.counts[k])), el('span', {}, C.KIND_LABELS[k]));
    box.append(counts);
    const ul = el('ul');
    for (const c of r.acc.checks) ul.append(el('li', { class: c.ok ? '' : 'fail' }, `${c.ok ? 'Yes' : 'NO'}: ${c.label} (${c.detail})`));
    box.append(ul);
    box.append(el('p', { class: r.acc.unaccounted ? 'bad' : '' }, `Unaccounted data rows: ${C.fmtInt(r.acc.unaccounted)}`));
    const notes = [];
    if (a.movedLines.length) notes.push(`${C.fmtInt(a.movedLines.length)} rows were dated after ${a.settings.cutoff} and were given the year ${a.settings.year - 1}.`);
    else notes.push(`No rows were given the previous year (cutoff ${a.settings.cutoff}).`);
    const shortN = a.sessions.filter((s) => s.short).length;
    if (shortN) notes.push(`${shortN} short session${shortN === 1 ? '' : 's'} (under ${r.settings.minRows} rows) ${shortN === 1 ? 'was' : 'were'} exported as well, with "_short" in the file name.`);
    if (a.moreLines.length) notes.push(`${a.moreLines.length} rows had more than 5 fields after the time; the extra fields are in the all-rows file (column more_fields).`);
    if (a.strayLines.length) notes.push(`${a.strayLines.length} rows started with a stray ">"; they were read normally.`);
    if (a.gaps.list.length) notes.push(`${a.gaps.list.length} gap${a.gaps.list.length === 1 ? '' : 's'} inside sessions where the sensor holds no rows (rows are normally ${a.gaps.interval} s apart; longest ${C.formatDuration(Math.round(a.gaps.longest))}). Listed in the check report.`);
    if (a.duplicates) notes.push(`${a.duplicates} rows have the same time as the row before; all were kept.`);
    if (r.download && r.download.afterEnd.length) notes.push(`The sensor sent more data after an apparent end (${r.download.afterEnd.length} time${r.download.afterEnd.length === 1 ? '' : 's'}). All of it was kept.`);
    if (r.download && r.download.pauses.length) notes.push(`The sensor paused ${r.download.pauses.length} time${r.download.pauses.length === 1 ? '' : 's'} during the download (longest ${(Math.max(...r.download.pauses.map((p) => p.ms)) / 1000).toFixed(1)} s).`);
    if (a.other.length) notes.push(`${a.other.length} line${a.other.length === 1 ? '' : 's'} of other text (no digits) ${a.other.length === 1 ? 'is' : 'are'} listed below.`);
    box.append(el('ul', {}, notes.map((n) => el('li', {}, n))));
    $('res-check').replaceChildren(box);

    // Sessions
    const off = r.clockOffsetSeconds;
    const corrected = C.showCorrected(off);
    const head = ['#', 'Start', 'End', 'Duration', 'Rows', 'First SmO2', 'Last SmO2'];
    if (corrected) head.push('Start, corrected (approx.)');
    head.push('Label', 'File');
    const t = $('t-sessions');
    t.replaceChildren(el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col' }, h)))));
    const tb = el('tbody');
    for (const s of a.sessions) {
      const endText = s.end.slice(0, 10) === s.start.slice(0, 10) ? s.end.slice(11) : s.end;
      const cells = [
        el('td', { class: 'num-cell' }, String(s.index)),
        el('td', {}, s.start), el('td', {}, endText), el('td', {}, C.formatDuration(s.durationSeconds)),
        el('td', { class: 'num-cell' }, C.fmtInt(s.rows.length)),
        el('td', { class: 'num-cell' }, s.firstSmo2), el('td', { class: 'num-cell' }, s.lastSmo2),
      ];
      if (corrected) cells.push(el('td', {}, C.correctedStart(s, off)));
      cells.push(el('td', {}, s.short ? el('span', { class: 'tag' }, 'short') : ''), el('td', {}, s.fileName));
      tb.append(el('tr', {}, cells));
    }
    if (!a.sessions.length) tb.append(el('tr', {}, el('td', { colspan: head.length }, 'No recordings were found.')));
    t.append(tb);

    // Rows per day
    const d = $('t-days');
    d.replaceChildren(el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Day'), el('th', { scope: 'col' }, 'Rows'))));
    const db2 = el('tbody');
    for (const x of a.perDay) db2.append(el('tr', {}, el('td', {}, C.longDate(x.date)), el('td', { class: 'num-cell' }, C.fmtInt(x.rows))));
    if (!a.perDay.length) db2.append(el('tr', {}, el('td', { colspan: 2 }, 'No data rows.')));
    d.append(db2);

    // Problem lines
    const p = $('res-problems');
    p.replaceChildren();
    const listLines = (title, items, withReason) => {
      const MAX = 300;
      p.append(el('h3', {}, `${title} (${C.fmtInt(items.length)})`));
      const tbl = el('table', { class: 'lines' });
      tbl.append(el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Line'), withReason ? el('th', { scope: 'col' }, 'Problem') : null, el('th', { scope: 'col' }, 'Text in the raw file'))));
      const body = el('tbody');
      for (const x of items.slice(0, MAX)) {
        body.append(el('tr', {}, el('td', { class: 'num-cell' }, String(x.line)), withReason ? el('td', { class: 'wrap' }, x.reason) : null, el('td', { class: 'wrap' }, x.text)));
      }
      tbl.append(body);
      p.append(el('div', { class: 'table-wrap' }, tbl));
      if (items.length > MAX) p.append(el('p', { class: 'hint' }, `The first ${MAX} are shown. All ${C.fmtInt(items.length)} are in the check report.`));
    };
    if (a.rejected.length) listLines('Lines that could not be read', a.rejected, true);
    if (a.other.length) listLines('Other text in the download (not data)', a.other, false);

    // Step 5
    const n = a.sessions.length;
    if (r.files.length) {
      $('result-line').textContent = `Saved ${n} session${n === 1 ? '' : 's'} (${C.fmtInt(a.counts.data)} rows) to ${r.folderPath}`;
      $('result-files').replaceChildren(...r.files.map((f) => el('li', {}, `${f.name} (${C.fmtInt(f.bytes)} bytes)`)));
      $('result-reminder').hidden = false;
    }
  }

  // ---- Re-process a saved raw file (requirements 9) --------------------------

  $('btn-open-raw').addEventListener('click', () => $('raw-input').click());
  $('raw-input').addEventListener('change', async () => {
    const list = [...$('raw-input').files];
    $('raw-input').value = '';
    if (!list.length) return;
    let raw = list.find((f) => /raw_gd_/i.test(f.name)) || list.find((f) => !/^device_info_/i.test(f.name));
    const info = list.find((f) => /^device_info_/i.test(f.name) && f !== raw) || null;
    if (!raw) { say('msg-raw', 'error', 'Choose the raw_gd_*.txt file (and, if you have it, its device_info_*.txt file).'); return; }
    const bytes = new Uint8Array(await raw.arrayBuffer());
    const infoText = info ? new TextDecoder().decode(await info.arrayBuffer()) : null;
    const parsed = C.parseRawFileName(raw.name);
    st.rawFile = { name: raw.name, bytes, info: info ? { name: info.name, text: infoText, fields: C.parseDeviceInfo(infoText) } : null, stamp: parsed ? parsed.stamp : null };
    $('raw-panel').hidden = false;
    $('r-name').textContent = `${raw.name} (${C.fmtInt(bytes.length)} bytes)`;
    $('r-info').textContent = info ? info.name : 'none selected (firmware and clock offset unknown)';
    const day = parsed ? parsed.date : C.localDateOf(new Date(raw.lastModified || Date.now()));
    $('r-date').value = C.dateText(day);
    say('msg-raw', parsed ? 'info' : 'warn', parsed
      ? 'Download date taken from the file name. Check it, then click Check and export this file.'
      : 'The file name has no download date. Enter the date the file was downloaded, then click Check and export this file.');
    update();
  });

  async function exportFromFile() {
    if (st.busy || !st.rawFile) return;
    const f = readForm(true);
    if (!f.valid) { say('msg-raw', 'error', f.problems.join(' ')); return; }
    const ref = C.parseDateText($('r-date').value);
    if (!ref) { say('msg-raw', 'error', 'Enter the date the file was downloaded.'); return; }
    if (f.year > ref.year) {
      say('msg-raw', 'error', `The year of recording (${f.year}) is after the download date (${ref.year}). Correct the year of recording in step 1.`);
      return;
    }
    const now = new Date();
    const folder = `${C.folderName({ ...f, demo: DEMO })}_reprocessed_${C.stamp(now)}`;
    clearResults();
    if (!(await folderReady('msg-raw'))) return;
    if (await exists(st.dir, folder)) { say('msg-raw', 'error', MSG.folderExists); return; }
    const rf = st.rawFile;
    const fields = rf.info ? rf.info.fields : {};
    const safeName = rf.name.replace(/[\\/:*?"<>|]/g, '_');
    say('msg-raw', 'info', 'Checking and saving...');
    clog('--', `re-processing saved raw file ${rf.name} (${rf.bytes.length} bytes)`);
    await exportFiles({
      mode: DEMO ? 'demo' : 'file',
      bytes: rf.bytes,
      stamp: rf.stamp || C.stamp(now),
      folder,
      details: f,
      firmware: fields.firmware || `firmware unknown (re-processed ${safeName})`,
      rawName: safeName,
      deviceInfo: rf.info ? rf.info.text : null,
      deviceInfoName: rf.info ? rf.info.name.replace(/[\\/:*?"<>|]/g, '_') : null,
      download: null,
      referenceDate: ref,
      clockOffsetSeconds: fields.clockOffsetSeconds != null ? fields.clockOffsetSeconds : null,
      sourceText: `Saved raw file ${rf.name}, checked without the sensor`,
    });
    say('msg-raw', 'ok', 'Done. The results are in step 4 and step 5.');
  }
  $('btn-check-raw').addEventListener('click', exportFromFile);

  // ---- Step 6: erase (requirements 11) ----------------------------------------

  function eraseConditions() {
    const l = st.last;
    const list = [
      ['A download from the sensor was saved on this page', !!(l && l.saved)],
      ["The download ended with the sensor's end prompt", !!(l && l.endedWithPrompt)],
      ['The accounting check passed, with no lines that could not be read', !!(l && l.checkOk)],
      ['At least one session was found', !!(l && l.sessions > 0)],
      ['The sensor is still connected', st.connected],
    ];
    if (DEMO) list.push(['Not in demo mode (erase is turned off in demo mode)', false]);
    return list;
  }

  function renderErase() {
    const conds = eraseConditions();
    $('erase-conditions').replaceChildren(...conds.map(([t, ok]) => el('li', { class: ok ? 'met' : '' }, t)));
    const allOk = conds.every((c) => c[1]);
    $('erase-word').disabled = !allOk || !!st.busy;
    $('btn-erase').disabled = !allOk || !!st.busy || $('erase-word').value.trim() !== 'erase';
  }
  $('erase-word').addEventListener('input', renderErase);

  async function erase() {
    if (st.busy || !eraseConditions().every((c) => c[1]) || $('erase-word').value.trim() !== 'erase' || DEMO) return;
    const last = st.last;
    const link = st.link;
    st.busy = 'erase';
    update();
    let phase = 'check';
    try {
      say('msg6', 'info', 'Checking that this is the same sensor...');
      if (!(await link.wake())) { say('msg6', 'error', `${MSG.noAnswer} Nothing was erased.`); return; }
      const ver = await link.command('ver');
      if (ver.text !== last.firmware) {
        say('msg6', 'error', 'This sensor gave a different firmware reply from the one that was downloaded. Nothing was erased.');
        return;
      }
      say('msg6', 'info', 'Reading the sensor again to check it holds exactly the rows that were saved...');
      const dl = await link.download({ quietMs: settings.quietSeconds * 1000, silenceMs: settings.silenceSeconds * 1000 });
      if (!dl.endedWithPrompt) {
        say('msg6', 'error', 'The check read did not finish with the end prompt. Nothing was erased. Connect and download again.');
        return;
      }
      const a = C.analyse(dl.bytes, last.options);
      const same = a.counts.rejected === 0 && a.dataTexts.length === last.dataTexts.length &&
        a.dataTexts.every((x, i) => x === last.dataTexts[i]);
      if (!same) {
        say('msg6', 'error', `The sensor does not hold exactly the rows that were saved (${C.fmtInt(a.dataTexts.length)} rows now, ${C.fmtInt(last.dataTexts.length)} saved). Nothing was erased. Download again before erasing.`);
        return;
      }
      phase = 'erase';
      say('msg6', 'info', 'Same sensor, same rows. Erasing...');
      const r = await link.erase('erase');
      st.last = null;
      $('erase-word').value = '';
      say('msg6', 'ok', `Erase finished. The sensor replied: "${r.text || '(nothing)'}". To confirm the sensor is empty, download again into a new folder.`);
    } catch (e) {
      say('msg6', 'error', `${sensorErrorText(e)} ${phase === 'check' ? 'Nothing was erased.' : 'The erase may not have finished; connect and download again to see what the sensor holds.'}`);
      if (e && e.code === 'unplugged') onUnplugged();
    } finally {
      st.busy = null;
      update();
    }
  }
  $('btn-erase').addEventListener('click', erase);

  // ---- Step 7: console log ------------------------------------------------------

  $('btn-save-console').addEventListener('click', () => {
    downloadBlob(`console_${C.stamp(new Date())}.txt`, enc.encode(st.consoleLines.join('\n') + '\n'));
  });

  // ---- Locks ------------------------------------------------------------------

  function lock(id, locked, note) {
    const sec = $(id);
    sec.classList.toggle('locked', locked);
    const body = sec.querySelector('.body');
    if (locked) body.setAttribute('inert', '');
    else body.removeAttribute('inert');
    const n = sec.querySelector('.lock-note');
    if (n) n.textContent = locked ? note : '';
  }

  function update() {
    const f = readForm(false);
    const s1 = f.valid;
    const s2 = s1 && !!st.dir && st.dirOk;
    lock('step2', !s1, 'Locked: complete step 1 first.');
    lock('step3', !s2, s1 ? 'Locked: choose the save folder first (step 2).' : 'Locked: complete steps 1 and 2 first.');
    const s4 = s2 && (st.connected || !!st.saved || st.busy === 'download' || st.busy === 'save');
    lock('step4', !s4, 'Locked: connect the sensor first (step 3).');
    lock('step5', !st.saved, 'Shown after the files are saved.');
    const b = !!st.busy;
    $('btn-connect').disabled = b || st.connected;
    $('btn-disconnect').disabled = b;
    $('btn-folder').disabled = b;
    $('btn-folder-change').disabled = b;
    $('btn-download').disabled = b || !st.connected;
    $('btn-open-raw').disabled = b;
    $('btn-check-raw').disabled = b || !st.rawFile;
    if (st.busy !== 'download') $('btn-stop').disabled = false;
    for (const id of ['f-date', 'f-year', 'f-study', 'f-part']) $(id).disabled = b;
    renderErase();
  }

  // ---- Leaving the page ------------------------------------------------------

  window.addEventListener('beforeunload', (e) => {
    if (st.busy === 'download' || st.busy === 'save' || st.busy === 'erase' || st.unsaved) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('pagehide', () => {
    if (st.link) st.link.close();
  });

  update();
  onFormInput();
})();
