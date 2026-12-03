/*
 * sim.js: a simulated Moxy sensor behind a fake Web Serial port, for demo
 * mode and tests (requirements T5 and 16). It answers the full command
 * sequence, sends bytes in irregular pieces with delays, and can pause in
 * the middle of a download, send an early ">", go silent, be busy, or be
 * unplugged part-way through.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MoxySim = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Small deterministic random generator so runs are repeatable.
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const enc = (s) => {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
    return out;
  };

  /*
   * options:
   *   log           stored log: a string (one char per byte) or Uint8Array
   *   firmware      reply to ver (may contain \r\n)
   *   clockOffsetSeconds  sensor clock minus real time
   *   battery, updateMode
   *   banner        a line sent first in the gd reply (demo: "Simulated sensor")
   *   echo          echo each command (the lab's sensor does not; default false)
   *   silent        never answer
   *   pauseAt, pauseMs           pause mid-download at this fraction (0..1)
   *   earlyPromptAt, earlyPromptMs  send ">" mid-download, then pause
   *   unplugAt      unplug at this fraction of the download
   *   noEndPrompt   never send the final ">" after gd
   *   chunkMin, chunkMax, delayMin, delayMax   piece sizes (bytes), delays (ms)
   *   timeReply     fixed reply to "time" (overrides the clock)
   *   seed
   */
  class SimSensor {
    constructor(options = {}) {
      this.o = Object.assign({
        // Reply layouts follow a real download from the lab's sensor
        // (20 November 2026); the part numbers here are invented.
        log: '', firmware: 'FW Part Number: 1234567 v1.3\r\n LUT Part Number: SIM0000 v0.0.4',
        clockOffsetSeconds: -190, battery: 'battery value: 1008\r\nbattery state: BATTERY_GOOD',
        updateMode: 'Update Mode: 2 (No Smooth)', banner: null, silent: false, echo: false,
        pauseAt: null, pauseMs: 6000, earlyPromptAt: null, earlyPromptMs: 1500, unplugAt: null, noEndPrompt: false,
        chunkMin: 16, chunkMax: 700, delayMin: 1, delayMax: 20, seed: 7, timeReply: null,
      }, options);
      this.log = typeof this.o.log === 'string' ? enc(this.o.log) : this.o.log;
      this.random = rng(this.o.seed);
      this.input = '';
      this.commands = [];
      this.erased = false;
      this.emit = () => {};
      this.onUnplug = () => {};
      this.queue = Promise.resolve();
      this.alive = true;
    }

    clock() {
      if (this.o.timeReply != null) return this.o.timeReply;
      // As the lab's sensor on 3 December 2026: a label line, then
      // year-day-month and the time, e.g. "2026-3-12 13:37:50" for 3 December.
      const d = new Date(Date.now() + this.o.clockOffsetSeconds * 1000);
      const p = (n) => String(n).padStart(2, '0');
      return `yyyy-dd-mm hour:min:sec\r\n${d.getFullYear()}-${d.getDate()}-${d.getMonth() + 1} ` +
        `${d.getHours()}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    receive(bytes) {
      for (const b of bytes) {
        if (b === 13) {
          const cmd = this.input;
          this.input = '';
          this.commands.push(cmd);
          this.queue = this.queue.then(() => this.handle(cmd));
        } else if (b !== 10) {
          this.input += String.fromCharCode(b);
        }
      }
    }

    async handle(cmd) {
      if (this.o.silent || !this.alive) return;
      const echo = this.o.echo ? cmd : '';
      const reply = (body) => this.send(enc(`${echo}\r\n${body}${body ? '\r\n' : ''}>`));
      switch (cmd) {
        case '': return this.send(enc('\r\n>'));
        case 'ver': return reply(this.o.firmware);
        case 'time': return reply(this.clock());
        case 'batt': return reply(this.o.battery);
        case 'um': return reply(this.o.updateMode);
        case 'gd': return this.download();
        case 'cd':
          this.log = new Uint8Array(0);
          this.erased = true;
          return reply('Memory cleared');
        case 'exit': return this.send(enc(`${echo}\r\n`));
        default: return reply('?');
      }
    }

    async send(bytes) {
      let i = 0;
      while (i < bytes.length && this.alive) {
        const n = Math.min(bytes.length - i, 1 + Math.floor(this.random() * 40));
        this.emit(bytes.subarray(i, i + n));
        i += n;
        await sleep(this.o.delayMin);
      }
    }

    async download() {
      // Demo banner first, so even the raw file's first line says it is
      // simulated. The real sensor starts its reply with CR LF, no echo.
      const head = enc(`${this.o.banner ? this.o.banner + '\r\n' : ''}${this.o.echo ? 'gd' : ''}\r\n`);
      const body = this.log;
      const tail = enc('\r\n>');
      await this.send(head);
      const at = (f) => (f == null ? -1 : lineStartNear(body, Math.floor(body.length * f)));
      const pauseAt = at(this.o.pauseAt);
      const earlyAt = at(this.o.earlyPromptAt);
      const unplugAt = at(this.o.unplugAt);
      let i = 0;
      while (i < body.length && this.alive) {
        let n = this.o.chunkMin + Math.floor(this.random() * (this.o.chunkMax - this.o.chunkMin + 1));
        for (const mark of [pauseAt, earlyAt, unplugAt]) if (mark > i && i + n > mark) n = mark - i;
        n = Math.min(n, body.length - i);
        this.emit(body.subarray(i, i + n));
        i += n;
        if (i === unplugAt) { this.unplug(); return; }
        if (i === earlyAt) {
          this.emit(enc('>'));
          await sleep(this.o.earlyPromptMs);
        }
        if (i === pauseAt) await sleep(this.o.pauseMs);
        await sleep(this.o.delayMin + Math.floor(this.random() * (this.o.delayMax - this.o.delayMin + 1)));
      }
      if (this.alive && !this.o.noEndPrompt) await this.send(tail);
    }

    unplug() {
      if (!this.alive) return;
      this.alive = false;
      this.onUnplug();
    }
  }

  function lineStartNear(bytes, pos) {
    while (pos < bytes.length && bytes[pos - 1] !== 10) pos++;
    return Math.min(pos, bytes.length);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // A stand-in for a Web Serial SerialPort connected to a SimSensor.
  class SimPort {
    constructor(sensor, options = {}) {
      this.sensor = sensor;
      this.busy = !!options.busy;
      this.busyTimes = options.busyTimes || 0;   // fail this many opens, then work
      this.info = options.info || { usbVendorId: 0x16c0, usbProductId: 0x0483 };
      this.serial = options.serial || null;
      this.readable = null;
      this.writable = null;
      this.isOpen = false;
      this.signals = {};
      this.openOptions = null;
    }

    getInfo() { return this.info; }

    async open(opts) {
      if (this.busy) throw new DOMException('Failed to open serial port.', 'NetworkError');
      if (this.busyTimes > 0) {
        this.busyTimes--;
        throw new DOMException('Failed to open serial port.', 'NetworkError');
      }
      if (this.isOpen) throw new DOMException('The port is already open.', 'InvalidStateError');
      if (!this.sensor.alive) throw new DOMException('The device has been lost.', 'NetworkError');
      this.openOptions = opts;
      this.isOpen = true;
      let controller;
      this.readable = new ReadableStream({ start(c) { controller = c; } });
      this.controller = controller;
      this.sensor.emit = (bytes) => {
        if (this.isOpen) {
          try { controller.enqueue(new Uint8Array(bytes)); } catch (e) { /* closed */ }
        }
      };
      this.sensor.onUnplug = () => {
        try { controller.error(new DOMException('The device has been lost.', 'NetworkError')); } catch (e) { /* closed */ }
        this.isOpen = false;
        if (this.serial) this.serial.dispatch('disconnect', this);
      };
      const sensor = this.sensor;
      this.writable = new WritableStream({
        write(chunk) {
          if (!sensor.alive) throw new DOMException('The device has been lost.', 'NetworkError');
          sensor.receive(chunk);
        },
      });
    }

    async setSignals(s) { Object.assign(this.signals, s); }

    async close() {
      this.isOpen = false;
      try { this.controller.close(); } catch (e) { /* errored or closed */ }
    }

    unplug() { this.sensor.unplug(); }
  }

  /*
   * A stand-in for navigator.serial. requestPort() returns the simulated
   * port; scenario "nopick" behaves as if the user closed the picker,
   * "policy" as if IT policy blocked serial access.
   */
  class SimSerial {
    constructor(options = {}) {
      this.options = options;
      this.listeners = {};
      this.port = null;
      this.requests = 0;
    }

    makePort() {
      const sensor = new SimSensor(this.options.sensor || {});
      this.port = new SimPort(sensor, { busy: this.options.busy, busyTimes: this.options.busyTimes, info: this.options.info, serial: this });
      return this.port;
    }

    async requestPort() {
      this.requests++;
      if (this.options.pick === 'none') {
        await sleep(this.options.pickDelayMs != null ? this.options.pickDelayMs : 800);
        throw new DOMException('No port selected by the user.', 'NotFoundError');
      }
      if (this.options.pick === 'policy') throw new DOMException('Access to the serial port is blocked.', 'SecurityError');
      if (!this.port || !this.port.sensor.alive) this.makePort();
      return this.port;
    }

    async getPorts() { return this.port ? [this.port] : []; }

    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }

    removeEventListener(type, fn) {
      this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
    }

    dispatch(type, port) {
      for (const fn of this.listeners[type] || []) fn({ type, target: port, port });
    }
  }

  return { SimSensor, SimPort, SimSerial, rng };
});
