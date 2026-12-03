/*
 * sensor.js: the Moxy console protocol over a Web Serial port (or the
 * simulated port in sim.js). Requirements section 4.
 *
 * Only these commands can be sent: CR (wake), ver, time, batt, um, gd, exit,
 * and cd through erase() alone. Anything else throws before it is written.
 */
(function (root, factory) {
  'use strict';
  const core = (typeof module === 'object' && module.exports) ? require('./core.js') : root.MoxyCore;
  const api = factory(core);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MoxySensor = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
  'use strict';

  const SERIAL_OPTIONS = Object.freeze({
    baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none',
  });
  const READ_COMMANDS = new Set(['', 'ver', 'time', 'batt', 'um', 'gd', 'exit']);
  const ERASE_KEY = {};   // private: only erase() can send cd

  const TIMING = Object.freeze({
    preCommandMs: 100,   // pause before every command
    wakeIdleMs: 2000,    // silence that ends a wake attempt
    wakeTries: 5,
    replyIdleMs: 3000,   // silence that ends a command reply
    exitIdleMs: 1000,
    eraseReplyIdleMs: 10000,
    eraseWaitMs: 3000,   // wait after cd before exit
    tickMs: 100,
    pauseReportMs: 1000, // pauses longer than this are reported
    openTries: 3,        // the port can stay busy for a moment after a replug or close
    openRetryMs: 1000,
  });

  class SensorError extends Error {
    constructor(code, message, cause) {
      super(message || code);
      this.name = 'SensorError';
      this.code = code;
      this.cause = cause;
    }
  }

  function openError(e) {
    const name = e && e.name;
    if (name === 'SecurityError' || name === 'NotAllowedError') return new SensorError('policy', e.message, e);
    return new SensorError('busy', e && e.message, e);
  }

  const escapeLog = (s) => s.replace(/\r/g, '\\r').replace(/\n/g, '\\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-￿]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));

  class SensorLink {
    /*
     * port: a SerialPort (or SimPort). options.log(direction, text) receives
     * every command and reply; direction is '>>' (sent), '<<' (received) or
     * '--' (note). options.timing overrides TIMING (tests use short times).
     */
    constructor(port, options = {}) {
      this.port = port;
      this.logFn = options.log || (() => {});
      this.timing = Object.assign({}, TIMING, options.timing);
      this.now = options.now || (() => Date.now());
      this.buf = new Uint8Array(1 << 16);
      this.len = 0;
      this.lastDataAt = 0;
      this.waiters = [];
      this.closed = true;
      this.closing = false;
      this.chunks = null;
      this.inConsole = false;
    }

    log(dir, text) { this.logFn(dir, text); }

    async open() {
      const info = (this.port.getInfo && this.port.getInfo()) || {};
      this.isUsb = info.usbVendorId != null;
      this.log('--', `port chosen: ${this.isUsb ? `USB vendor 0x${info.usbVendorId.toString(16).padStart(4, '0')} product 0x${(info.usbProductId || 0).toString(16).padStart(4, '0')}` : 'not a USB device (no USB vendor id)'}`);
      for (let attempt = 1; ; attempt++) {
        try {
          await this.port.open(SERIAL_OPTIONS);
          break;
        } catch (e) {
          const detail = `${e && e.name}: ${e && e.message}`;
          this.log('--', `open attempt ${attempt} failed: ${detail}`);
          if (e && e.name === 'InvalidStateError' && attempt === 1) {
            // Already open in this page (left from an earlier attempt): close and retry.
            try { await this.port.close(); } catch (x) { this.log('--', `could not close it: ${x && x.message}`); }
            continue;
          }
          if (e && e.name === 'NetworkError' && attempt < this.timing.openTries) {
            await this.sleep(this.timing.openRetryMs);
            continue;
          }
          const err = openError(e);
          err.detail = detail;
          err.isUsb = this.isUsb;
          throw err;
        }
      }
      try {
        await this.port.setSignals({ dataTerminalReady: true, requestToSend: true });
      } catch (e) {
        this.log('--', `could not set DTR and RTS: ${e && e.message}`);
      }
      this.closed = false;
      this.reader = this.port.readable.getReader();
      this.writer = this.port.writable.getWriter();
      this.log('--', 'port opened: 115200 baud, 8 data bits, no parity, 1 stop bit; DTR and RTS on');
      this.pumping = this.pump();
    }

    async pump() {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) this.append(value);
        }
      } catch (e) {
        if (!this.closing) this.log('--', `port read ended: ${e && e.name}: ${e && e.message}`);
      } finally {
        this.closed = true;
        this.notify();
      }
    }

    append(chunk) {
      if (this.len + chunk.length > this.buf.length) {
        let size = this.buf.length * 2;
        while (size < this.len + chunk.length) size *= 2;
        const next = new Uint8Array(size);
        next.set(this.buf.subarray(0, this.len));
        this.buf = next;
      }
      this.buf.set(chunk, this.len);
      this.len += chunk.length;
      this.lastDataAt = this.now();
      if (this.chunks) this.chunks.push({ t: this.lastDataAt, n: chunk.length, end: this.len });
      this.notify();
    }

    notify() {
      const w = this.waiters;
      this.waiters = [];
      for (const f of w) f();
    }

    waitForData(ms) {
      return new Promise((resolve) => {
        const timer = setTimeout(done, Math.max(1, ms));
        function done() { clearTimeout(timer); resolve(); }
        this.waiters.push(done);
      });
    }

    sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

    // Start a new exchange: anything still unread is logged and set aside.
    begin() {
      if (this.len > 0) {
        this.log('<<', `(unrequested) ${escapeLog(core.decodeAscii(this.buf.subarray(0, Math.min(this.len, 400))))}`);
      }
      this.len = 0;
      if (this.buf.length > (1 << 20)) this.buf = new Uint8Array(1 << 16);
    }

    bytes() { return this.buf.slice(0, this.len); }

    tailEndsWithPrompt() {
      return core.endsWithPrompt(core.decodeAscii(this.buf.subarray(Math.max(0, this.len - 64), this.len)));
    }

    async send(cmd, key) {
      if (cmd === 'cd') {
        if (key !== ERASE_KEY) throw new SensorError('refused', 'cd may only be sent by the erase step');
      } else if (!READ_COMMANDS.has(cmd)) {
        throw new SensorError('refused', `command not allowed: ${cmd}`);
      }
      if (this.closed) throw new SensorError('unplugged', 'the port is closed');
      this.log('>>', cmd === '' ? '\\r (wake)' : `${cmd}\\r`);
      try {
        await this.writer.write(new TextEncoder().encode(cmd + '\r'));
      } catch (e) {
        throw new SensorError('unplugged', e && e.message, e);
      }
    }

    // Read until the reply, trailing whitespace stripped, ends with ">", or
    // until idleMs pass with no new bytes.
    async readUntilPrompt(idleMs) {
      let seen = this.len;
      let lastAt = this.now();
      for (;;) {
        if (this.len !== seen) { seen = this.len; lastAt = this.now(); }
        if (this.tailEndsWithPrompt()) return { bytes: this.bytes(), prompt: true };
        if (this.closed) throw new SensorError('unplugged', 'the sensor was unplugged');
        const left = idleMs - (this.now() - lastAt);
        if (left <= 0) return { bytes: this.bytes(), prompt: false };
        await this.waitForData(Math.min(left, this.timing.tickMs));
      }
    }

    async wake() {
      for (let i = 0; i < this.timing.wakeTries; i++) {
        this.begin();
        await this.send('');
        const r = await this.readUntilPrompt(this.timing.wakeIdleMs);
        this.log('<<', r.bytes.length ? escapeLog(core.decodeAscii(r.bytes)) : '(no reply)');
        this.len = 0;
        if (r.prompt) { this.inConsole = true; return true; }
      }
      return false;
    }

    // Send one read-only command; returns { text, raw, prompt, at }.
    async command(cmd, idleMs = this.timing.replyIdleMs) {
      await this.sleep(this.timing.preCommandMs);
      this.begin();
      await this.send(cmd);
      const r = await this.readUntilPrompt(idleMs);
      const raw = core.decodeAscii(r.bytes);
      this.log('<<', raw ? escapeLog(raw) : '(no reply)');
      this.len = 0;
      return { text: core.cleanReply(raw, cmd), raw, prompt: r.prompt, at: this.lastDataAt || this.now() };
    }

    /*
     * gd: keep every byte. The download ends only when the data so far ends
     * with ">" AND quietMs pass with nothing new; or after silenceMs with no
     * end prompt; or when the port closes; or when stop.requested is set.
     * Data that arrives after an apparent end is kept and reported.
     */
    async download({ quietMs, silenceMs, onProgress, stop } = {}) {
      quietMs = quietMs != null ? quietMs : core.DEFAULTS.quietSeconds * 1000;
      silenceMs = silenceMs != null ? silenceMs : core.DEFAULTS.silenceSeconds * 1000;
      await this.sleep(this.timing.preCommandMs);
      this.begin();
      this.chunks = [];
      const t0 = this.now();
      await this.send('gd');
      let seen = 0;
      let apparentEnd = false;
      let lastAt = t0;
      const afterEnd = [];
      let reason;
      for (;;) {
        if (this.len !== seen) {
          if (apparentEnd) {
            afterEnd.push({ atByte: seen, t: this.now() - t0 });
            this.log('--', `more data arrived after an apparent end (after byte ${seen}); kept`);
          }
          seen = this.len;
          lastAt = this.lastDataAt;
          apparentEnd = this.tailEndsWithPrompt();
          if (onProgress) onProgress(seen, this.now() - t0);
        }
        const idle = this.now() - lastAt;
        if (apparentEnd && idle >= quietMs) { reason = 'prompt'; break; }
        if (this.closed) { reason = 'unplugged'; break; }
        if (stop && stop.requested) { reason = 'stopped'; break; }
        if (!apparentEnd && idle >= silenceMs) { reason = 'silence'; break; }
        await this.waitForData(this.timing.tickMs);
      }
      const bytes = this.bytes();
      const chunks = this.chunks;
      this.chunks = null;
      this.len = 0;
      const pauses = [];
      let prev = t0, prevEnd = 0;
      for (const c of chunks) {
        if (c.t - prev > this.timing.pauseReportMs) pauses.push({ atByte: prevEnd, ms: c.t - prev });
        prev = c.t;
        prevEnd = c.end;
      }
      const elapsedMs = this.now() - t0;
      const reasonText = {
        prompt: `the sensor's end prompt, then ${quietMs / 1000} s of quiet`,
        silence: `${silenceMs / 1000} s of silence without the end prompt`,
        unplugged: 'the sensor was unplugged',
        stopped: 'stopped by the user',
      }[reason];
      this.log('<<', `[gd reply: ${bytes.length} bytes in ${chunks.length} pieces over ${(elapsedMs / 1000).toFixed(1)} s; ` +
        `ended by ${reasonText}; saved unchanged as the raw_gd file]`);
      for (const p of pauses) this.log('--', `pause of ${(p.ms / 1000).toFixed(1)} s after byte ${p.atByte}`);
      return {
        bytes, reason, reasonText, endedWithPrompt: reason === 'prompt',
        afterEnd, pauses, elapsedMs, chunkCount: chunks.length,
        quietSeconds: quietMs / 1000, silenceSeconds: silenceMs / 1000,
      };
    }

    async exit() {
      if (this.closed) return;
      await this.sleep(this.timing.preCommandMs);
      this.begin();
      await this.send('exit');
      const r = await this.readUntilPrompt(this.timing.exitIdleMs).catch(() => ({ bytes: new Uint8Array() }));
      this.log('<<', r.bytes.length ? escapeLog(core.decodeAscii(r.bytes)) : '(no reply)');
      this.len = 0;
      this.inConsole = false;
    }

    /*
     * Erase all stored data: wake, cd, read the reply, wait 3 s, exit
     * (requirements 11). The caller must have checked every condition; the
     * literal confirmation is required so this cannot be called by accident.
     */
    async erase(confirmation) {
      if (confirmation !== 'erase') throw new SensorError('refused', 'erase needs the typed confirmation');
      if (!(await this.wake())) throw new SensorError('no-answer', 'no prompt before erase');
      await this.sleep(this.timing.preCommandMs);
      this.begin();
      await this.send('cd', ERASE_KEY);
      const r = await this.readUntilPrompt(this.timing.eraseReplyIdleMs);
      const raw = core.decodeAscii(r.bytes);
      this.log('<<', raw ? escapeLog(raw) : '(no reply)');
      this.len = 0;
      await this.sleep(this.timing.eraseWaitMs);
      await this.exit();
      return { text: core.cleanReply(raw, 'cd'), prompt: r.prompt };
    }

    // Leave the console (if in it) and close the port.
    async close() {
      if (this.closing) return;
      if (!this.closed && this.inConsole) {
        try { await this.exit(); } catch (e) { /* closing anyway */ }
      }
      this.closing = true;
      try { if (this.reader) await this.reader.cancel(); } catch (e) { /* already gone */ }
      try { if (this.reader) this.reader.releaseLock(); } catch (e) { /* already released */ }
      try { if (this.writer) this.writer.releaseLock(); } catch (e) { /* already released */ }
      try { await this.port.close(); } catch (e) { /* unplugged */ }
      this.closed = true;
      this.notify();
      this.log('--', 'port closed');
    }
  }

  return { SensorLink, SensorError, SERIAL_OPTIONS, READ_COMMANDS, TIMING, escapeLog };
});
