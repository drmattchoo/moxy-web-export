// Build the single self-contained index.html from src/.
//   node tools/build.mjs          write index.html
//   node tools/build.mjs --check  fail if index.html is out of date
// index.html is committed because GitHub Pages serves it as it is.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

export function build() {
  const fonts = [
    ['Atkinson Hyperlegible', 400, 'atkinson-400.woff2'],
    ['Atkinson Hyperlegible', 700, 'atkinson-700.woff2'],
    ['IBM Plex Mono', 400, 'plexmono-400.woff2'],
    ['IBM Plex Mono', 700, 'plexmono-700.woff2'],
  ].map(([family, weight, file]) => {
    const b64 = fs.readFileSync(path.join(root, 'tools/fonts', file)).toString('base64');
    return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;` +
      `src:url(data:font/woff2;base64,${b64}) format("woff2");}`;
  }).join('\n');

  // The demo log is latin-1 bytes; JSON keeps every byte as one character.
  const demoLog = fs.readFileSync(path.join(root, 'src/demo-log.txt')).toString('latin1');
  const scripts = [
    '// Fonts: Atkinson Hyperlegible and IBM Plex Mono, SIL Open Font License 1.1 (tools/fonts).',
    `window.MOXY_DEMO_LOG = ${JSON.stringify(demoLog).replace(/</g, '\\u003c')};`,
    '// ---- src/core.js', read('src/core.js'),
    '// ---- src/sensor.js', read('src/sensor.js'),
    '// ---- src/sim.js', read('src/sim.js'),
    '// ---- src/app.js', read('src/app.js'),
  ].join('\n');
  if (/<\/script/i.test(scripts)) throw new Error('a source file contains "</script"');

  const page = read('src/page.html');
  const marker = (m) => {
    if (!page.includes(m)) throw new Error(`src/page.html lacks ${m}`);
    return m;
  };
  return '<!-- Built by tools/build.mjs from src/. Edit the files in src/, then run: node tools/build.mjs -->\n' +
    page
      .replace(marker('/*@FONTS@*/'), () => fonts)
      .replace(marker('/*@STYLES@*/'), () => read('src/styles.css'))
      .replace(marker('/*@SCRIPTS@*/'), () => scripts);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const html = build();
  const out = path.join(root, 'index.html');
  if (process.argv.includes('--check')) {
    const cur = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
    if (cur !== html) {
      console.error('index.html is out of date: run node tools/build.mjs');
      process.exit(1);
    }
    console.log('index.html is up to date');
  } else {
    fs.writeFileSync(out, html);
    console.log(`wrote index.html (${html.length} bytes)`);
  }
}
