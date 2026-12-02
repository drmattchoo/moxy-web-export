// Shared by the browser tests and tools/build-manual.mjs: a static server,
// an in-memory File System Access API, and a simulated Web Serial port.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const fixture = (name) => fs.readFileSync(path.join(root, 'tests/fixtures', name)).toString('latin1');
export const demoLog = () => fs.readFileSync(path.join(root, 'src/demo-log.txt')).toString('latin1');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

export async function startServer() {
  const server = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'text/plain' });
    res.end(fs.readFileSync(p));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

// Runs in the page before its scripts. Files live in window.__fs.files
// (path -> Uint8Array). Writing a file that already has content is
// recorded in window.__fs.overwrites, which tests expect to stay empty.
export function fakeFsInit() {
  const files = new Map();
  const dirs = new Set(['']);
  const fsState = { files, dirs, overwrites: [], permission: 'granted', picker: 'ok' };
  window.__fs = fsState;
  const join = (a, b) => (a ? `${a}/${b}` : b);
  const toBytes = async (d) => {
    if (typeof d === 'string') return new TextEncoder().encode(d);
    if (d instanceof Blob) return new Uint8Array(await d.arrayBuffer());
    if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    return new Uint8Array(d);
  };
  const fileHandle = (p, name) => ({
    kind: 'file', name,
    async createWritable() {
      const parts = [];
      return {
        async write(d) { parts.push(await toBytes(d)); },
        async close() {
          if ((files.get(p) || []).length) fsState.overwrites.push(p);
          const all = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
          let o = 0;
          for (const x of parts) { all.set(x, o); o += x.length; }
          files.set(p, all);
        },
        async abort() {},
      };
    },
    async getFile() { return new File([files.get(p) || new Uint8Array()], name); },
  });
  const dirHandle = (p, name) => ({
    kind: 'directory', name,
    async queryPermission() { return fsState.permission; },
    async requestPermission() {
      if (fsState.permission === 'prompt') fsState.permission = 'granted';
      return fsState.permission;
    },
    async getDirectoryHandle(n, o = {}) {
      const q = join(p, n);
      if (fsState.permission !== 'granted') throw new DOMException('no permission', 'NotAllowedError');
      if (dirs.has(q)) return dirHandle(q, n);
      if (files.has(q)) throw new DOMException('is a file', 'TypeMismatchError');
      if (!o.create) throw new DOMException('missing', 'NotFoundError');
      dirs.add(q);
      return dirHandle(q, n);
    },
    async getFileHandle(n, o = {}) {
      const q = join(p, n);
      if (fsState.permission !== 'granted') throw new DOMException('no permission', 'NotAllowedError');
      if (files.has(q)) return fileHandle(q, n);
      if (dirs.has(q)) throw new DOMException('is a directory', 'TypeMismatchError');
      if (!o.create) throw new DOMException('missing', 'NotFoundError');
      files.set(q, new Uint8Array());
      return fileHandle(q, n);
    },
  });
  window.showDirectoryPicker = async () => {
    if (fsState.picker === 'policy') throw new DOMException('blocked by policy', 'SecurityError');
    if (fsState.picker === 'cancel') throw new DOMException('cancelled', 'AbortError');
    return dirHandle('', 'Moxy exports');
  };
}

// Runs in the page before its scripts: navigator.serial becomes a
// simulated sensor (sim.js), so the page runs its normal, non-demo path.
export function fakeSerialInit(options) {
  Object.defineProperty(Navigator.prototype, 'serial', {
    configurable: true,
    get() {
      if (!window.__serial) window.__serial = new window.MoxySim.SimSerial(options);
      return window.__serial;
    },
  });
}

// Read every file the page wrote: { 'folder/name': Buffer }.
export async function readFiles(page) {
  const obj = await page.evaluate(() => {
    const out = {};
    for (const [k, v] of window.__fs.files) {
      let s = '';
      for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000));
      out[k] = btoa(s);
    }
    return out;
  });
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, Buffer.from(v, 'base64')]));
}

export async function fillDetails(page, { date = '2026-11-20', year = '2026', study = 'VO2-A', part = 'P007' } = {}) {
  await page.fill('#f-date', date);
  await page.fill('#f-year', year);
  await page.fill('#f-study', study);
  await page.fill('#f-part', part);
}
