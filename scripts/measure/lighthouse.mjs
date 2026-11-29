// Lighthouse 13.6.0, default configuration (mobile form factor, simulated
// throttling), 5 runs per route, routes interleaved so that drift on the
// machine spreads over all routes. Each report is saved as JSON, then its
// image fields (screenshots, filmstrip) are removed to keep the files small.
//
//   npm run build && npm run preview -- --port 4317 --strictPort   (in one terminal)
//   node scripts/measure/lighthouse.mjs <outDir> [baseUrl]          (default baseUrl: http://localhost:4317)
//
// Environment:
//   CHROME_PATH   the Chrome or Chromium binary Lighthouse drives (optional;
//                 Lighthouse looks for an installed Chrome otherwise)
//   RUNS          runs per route (default 5)
//
// `npx -y lighthouse@13.6.0` fetches that exact version the first time. The
// signed-out routes need no account and send nothing to the backend.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROUTES = [['root', '/'], ['login', '/login'], ['register', '/register'], ['privacy', '/privacy'], ['notfound', '/no-such-page']];

/** Remove base64 image data from a Lighthouse JSON report, in place, and record what went. */
export function stripReport(file) {
  if (!fs.existsSync(file)) return;
  const r = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const removed = [];
  const a = r.audits || {};
  const thumbs = a['screenshot-thumbnails']?.details?.items;
  if (thumbs) {
    for (const it of thumbs) if (it.data) it.data = '[removed]';
    removed.push('audits.screenshot-thumbnails.details.items[].data');
  }
  if (a['final-screenshot']?.details?.data) {
    a['final-screenshot'].details.data = '[removed]';
    removed.push('audits.final-screenshot.details.data');
  }
  if (r.fullPageScreenshot) { delete r.fullPageScreenshot; removed.push('fullPageScreenshot'); }
  r._strippedByMeasurementScript = removed;
  fs.writeFileSync(file, JSON.stringify(r));
}

function main() {
  const out = process.argv[2];
  const base = (process.argv[3] || 'http://localhost:4317').replace(/\/+$/, '');
  const runs = Number(process.env.RUNS) || 5;
  if (!out) {
    console.error('usage: node scripts/measure/lighthouse.mjs <outDir> [baseUrl]');
    process.exit(2);
  }
  fs.mkdirSync(out, { recursive: true });
  const log = path.join(out, 'run.log');
  fs.appendFileSync(log, `start ${new Date().toISOString()} base=${base} runs=${runs}\n`);
  for (let run = 1; run <= runs; run += 1) {
    for (const [slug, route] of ROUTES) {
      const file = path.join(out, `lh_${slug}_run${run}.json`);
      const t0 = new Date().toISOString();
      const r = spawnSync('npx', ['-y', 'lighthouse@13.6.0', base + route, '--chrome-flags=--headless=new',
        '--output=json', `--output-path=${file}`, '--quiet'], { stdio: 'inherit', shell: process.platform === 'win32' });
      stripReport(file);
      fs.appendFileSync(log, `${t0} run=${run} route=${route} exit=${r.status} file=${path.basename(file)}\n`);
      console.log(`run=${run} route=${route} exit=${r.status}`);
    }
  }
  fs.appendFileSync(log, `end ${new Date().toISOString()}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
