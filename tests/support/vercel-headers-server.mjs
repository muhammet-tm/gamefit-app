// Serves dist/ the way Vercel serves this app: a file when one exists, else
// the rewrites in vercel.json, with every header rule in vercel.json applied.
//
// `vite preview`, which the rest of the e2e suite uses, sends none of those
// headers, so the enforcing content security policy was never exercised by a
// test: a policy that broke the live site would still pass. tests/csp.spec.js
// runs against this server instead.
//
// One deliberate difference from production: the policy's report-uri and the
// Reporting-Endpoints URL are pointed at this server (LOCAL_REPORT_PATH),
// which answers 204 and keeps nothing, so a test that provokes a violation
// does not post a report to the hosted project. The directives are otherwise
// byte-identical; the spec asserts that.
//
// Files are read from disk on every request, so a build that finishes after
// this server started is what the tests see.
//
// Usage: node tests/support/vercel-headers-server.mjs --port 4183
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CSP_REPORT_URL, ROOT, readVercelConfig } from '../../scripts/csp-policy.mjs';
import { LOCAL_REPORT_PATH } from './servers.js';

const DIST = path.join(ROOT, 'dist');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

/**
 * A vercel.json `source` as a RegExp. Only the forms this repo uses are
 * supported (literal segments and `(.*)`); anything else throws, so a new
 * pattern fails loudly here instead of silently matching nothing.
 */
export function sourceToRegExp(source) {
  const parts = source.split('(.*)');
  if (!source.startsWith('/') || parts.some((p) => !/^[A-Za-z0-9/_.-]*$/.test(p))) {
    throw new Error(`vercel-headers-server: unsupported source pattern ${source}`);
  }
  const escaped = parts.map((p) => p.replace(/[.]/g, '\\.'));
  return new RegExp(`^${escaped.join('(.*)')}$`);
}

/** Every header the rules in vercel.json give this path; a later rule wins on the same name. */
export function headersFor(vercel, pathname, reportSink) {
  const out = new Map();
  for (const rule of vercel.headers ?? []) {
    if (!sourceToRegExp(rule.source).test(pathname)) continue;
    for (const { key, value } of rule.headers) out.set(key.toLowerCase(), [key, value.replaceAll(CSP_REPORT_URL, reportSink)]);
  }
  return Object.fromEntries([...out.values()]);
}

async function fileIn(dist, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const full = path.normalize(path.join(dist, decoded));
  if (full !== dist && !full.startsWith(dist + path.sep)) return null;
  try {
    return (await stat(full)).isFile() ? full : null;
  } catch {
    return null;
  }
}

export function createServer({ port, dist = DIST } = {}) {
  const reportSink = `http://localhost:${port}${LOCAL_REPORT_PATH}`;
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost:${port}`);
      if (url.pathname === LOCAL_REPORT_PATH) {
        req.resume();
        res.writeHead(req.method === 'POST' || req.method === 'OPTIONS' ? 204 : 405).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
      // Read per request, so an edit to vercel.json needs no restart.
      const vercel = readVercelConfig();
      let file = await fileIn(dist, url.pathname);
      if (!file) {
        const rewrite = (vercel.rewrites ?? []).find((r) => sourceToRegExp(r.source).test(url.pathname));
        if (rewrite) file = await fileIn(dist, rewrite.destination);
      }
      if (!file) {
        // No build yet (Playwright polls until this turns 200), or a real miss.
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, {
        ...headersFor(vercel, url.pathname, reportSink),
        'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': body.byteLength,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(error?.message ?? error));
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--port');
  const port = Number(flag === -1 ? process.env.E2E_CSP_PORT : process.argv[flag + 1]);
  if (!Number.isInteger(port) || port <= 0) {
    console.error('vercel-headers-server: pass --port <number>');
    process.exit(2);
  }
  createServer({ port }).listen(port, 'localhost', () => {
    console.log(`vercel-headers-server: dist/ with vercel.json headers on http://localhost:${port}`);
  });
}
