// Measures the first-load payload of a Vite build: the entry HTML's module
// script, its modulepreload links and its stylesheet, raw and gzip.
//
//   npm run build
//   node scripts/measure/first-load.mjs [distDir]      (default: dist)
//
// gzip is Node's zlib at level 9. The figure depends on the compressor: for
// the release 520dea2 it gave 240,700 bytes, where Python's zlib at level 9
// gives about 240.2 kB and Vite's own build report about 241.2 kB. Name the
// compressor next to any number taken from here.
//
// Prints one JSON object. Reads the build folder only; no network.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dist = path.resolve(process.argv[2] || 'dist');
if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error(`no index.html in ${dist}: run "npm run build" first, or pass the build folder`);
  process.exit(2);
}
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const tags = [...html.matchAll(/<(script|link)\b[^>]*>/g)].map((m) => m[0]);
const entry = [];
for (const t of tags) {
  const src = t.match(/(?:src|href)="([^"]+)"/)?.[1];
  if (!src) continue;
  if (/^<script/.test(t) && /type="module"/.test(t)) entry.push({ kind: 'script', src });
  else if (/rel="modulepreload"/.test(t)) entry.push({ kind: 'modulepreload', src });
  else if (/rel="stylesheet"/.test(t)) entry.push({ kind: 'stylesheet', src });
  else if (/^<script/.test(t)) entry.push({ kind: 'script-classic', src });
}
const size = (f) => {
  const b = fs.readFileSync(path.join(dist, f));
  return { raw: b.length, gzip: zlib.gzipSync(b, { level: 9 }).length };
};
const js = { raw: 0, gzip: 0 };
const all = { raw: 0, gzip: 0 };
const rows = [];
for (const e of entry) {
  if (!e.src.startsWith('/')) { rows.push({ ...e, external: true }); continue; }
  const s = size(e.src);
  rows.push({ ...e, ...s });
  all.raw += s.raw; all.gzip += s.gzip;
  if (e.kind === 'script' || e.kind === 'modulepreload') { js.raw += s.raw; js.gzip += s.gzip; }
}
const assets = fs.readdirSync(path.join(dist, 'assets'));
const a = { files: assets.length, raw: 0, gzip: 0, js_files: 0, js_raw: 0, js_gzip: 0, css_raw: 0, css_gzip: 0, largest: null };
for (const f of assets) {
  const s = size(`assets/${f}`);
  a.raw += s.raw; a.gzip += s.gzip;
  if (f.endsWith('.js')) { a.js_files += 1; a.js_raw += s.raw; a.js_gzip += s.gzip; }
  if (f.endsWith('.css')) { a.css_raw += s.raw; a.css_gzip += s.gzip; }
  if (!a.largest || s.raw > a.largest.raw) a.largest = { file: f, ...s };
}
const d = { files: 0, raw: 0 };
(function walk(p) {
  for (const f of fs.readdirSync(p, { withFileTypes: true })) {
    const q = path.join(p, f.name);
    if (f.isDirectory()) walk(q); else { d.raw += fs.statSync(q).size; d.files += 1; }
  }
})(dist);
console.log(JSON.stringify({
  compressor: `node ${process.version} zlib, level 9`,
  entry_files: rows, first_load_js: js, first_load_js_plus_css: all,
  index_html: size('index.html'), dist_assets: a, dist_total: d,
}, null, 1));
