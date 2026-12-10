// Content security policy violation reports, logged as a short summary.
//
// Browsers send a report when the policy in vercel.json blocks something:
// `report-uri` sends `application/csp-report` (one report per request), and
// `report-to` with the Reporting-Endpoints header sends
// `application/reports+json` (an array that can batch several). Both arrive
// at supabase/functions/csp-report without any credentials, so anyone on the
// internet can also post here. The handler therefore:
//
//   - accepts POST only (OPTIONS answers the CORS preflight that Chrome sends
//     before a cross-origin report-to upload, with the same origin allowlist
//     as every other function);
//   - reads at most MAX_CSP_REPORT_BYTES, through the shared capped reader;
//   - parses defensively: anything that is not one of the two shapes is a 400,
//     and a field of the wrong type becomes "unknown";
//   - logs one JSON line per violation with no personal data: the directive,
//     the blocked address reduced to its origin or scheme, the document's path
//     without query string or fragment (and with any segment that is not one
//     of the app's own route words replaced), the source file's origin, and
//     the line and column. Never the user agent, the referrer, the script
//     sample or the full policy;
//   - answers 204 with no body, and never echoes anything it was sent.
//
// Pure: no Deno, no network, so tests/unit/csp-report.test.ts runs it in Node.
import { readTextBody } from './request-body.ts';

/**
 * A legacy report is about 1.5 KB, most of it the policy text. 64 KB holds a
 * Reporting API batch of about 40, so an honest batch is never refused (a
 * browser retries a failed upload) and a megabyte body still is.
 */
export const MAX_CSP_REPORT_BYTES = 64 * 1024;

/** At most this many lines per request; the rest is counted, not logged. */
export const MAX_REPORTS_LOGGED = 20;

const ACCEPTED_TYPES = new Set(['application/csp-report', 'application/reports+json', 'application/json']);

/** Keywords browsers put in blocked-uri instead of an address. */
const BLOCKED_KEYWORDS = new Set([
  'inline', 'eval', 'wasm-eval', 'self', 'data', 'blob', 'trusted-types-policy', 'trusted-types-sink',
]);

/**
 * The words the app's own routes are made of (src/App.jsx). A document path
 * is logged with every other segment replaced by ":other", because a path a
 * person typed into the address bar could hold anything, a name included.
 * tests/unit/csp-report.test.ts fails if a route in App.jsx uses a word that
 * is missing here.
 */
export const KNOWN_PATH_SEGMENTS = new Set([
  'index.html', 'login', 'register', 'forgot-password', 'reset-password', 'onboarding', 'dashboard', 'train',
  'coach', 'leaderboard', 'marketplace', 'avatar', 'profile', 'monthly-summary', 'avatar-coach', 'admin',
  'terms', 'privacy', 'delete-account', 'premium', 'strava', 'callback', 'avatar-gallery',
]);

export interface CspViolationSummary {
  directive: string;
  blocked: string;
  document: string;
  source: string;
  line?: number;
  column?: number;
  disposition?: 'enforce' | 'report';
}

export interface CspReportDeps {
  /** Receives one finished log line. */
  log: (line: string) => void;
  /** CORS headers for this request (helpers.ts corsHeadersFor in the function). */
  corsHeaders: (req: Request) => Record<string, string>;
}

type RawReport = {
  directive: unknown;
  violated: unknown;
  blocked: unknown;
  document: unknown;
  source: unknown;
  line: unknown;
  column: unknown;
  disposition: unknown;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The media type of a Content-Type header, without parameters, lower-cased. */
export function mediaType(header: string | null): string {
  return (header ?? '').split(';')[0].trim().toLowerCase();
}

/** An address reduced to its origin (http, https, ws, wss) or its scheme; a browser keyword as is. */
export function reduceToOrigin(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const value = raw.trim();
  if (value === '') return 'none';
  const lower = value.toLowerCase();
  if (BLOCKED_KEYWORDS.has(lower)) return lower;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'unknown';
  }
  // URL.origin never includes a user name, password, path, query or fragment.
  if (/^(https?|wss?):$/.test(url.protocol)) return url.origin.slice(0, 200);
  return /^[a-z][a-z0-9+.-]{0,30}:$/.test(url.protocol) ? url.protocol : 'unknown';
}

/** A document address reduced to its path, without query or fragment, with unknown segments replaced. */
export function documentPath(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return 'unknown';
  }
  const path = url.pathname.startsWith('/') ? url.pathname : `/${url.pathname}`;
  const segments = path.split('/').slice(1, 9);
  return `/${segments.map((s) => (s === '' || KNOWN_PATH_SEGMENTS.has(s.toLowerCase()) ? s.toLowerCase() : ':other')).join('/')}`;
}

function directiveName(effective: unknown, violated: unknown): string {
  for (const candidate of [effective, violated]) {
    if (typeof candidate !== 'string') continue;
    const name = candidate.trim().split(/\s+/)[0].toLowerCase();
    if (/^[a-z][a-z-]{0,39}$/.test(name)) return name;
  }
  return 'unknown';
}

const position = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000_000 ? value : undefined;

export function summarize(raw: RawReport): CspViolationSummary {
  const summary: CspViolationSummary = {
    directive: directiveName(raw.directive, raw.violated),
    blocked: reduceToOrigin(raw.blocked),
    document: documentPath(raw.document),
    source: raw.source === undefined ? 'none' : reduceToOrigin(raw.source),
  };
  const line = position(raw.line);
  const column = position(raw.column);
  if (line !== undefined) summary.line = line;
  if (column !== undefined) summary.column = column;
  if (raw.disposition === 'enforce' || raw.disposition === 'report') summary.disposition = raw.disposition;
  return summary;
}

/**
 * The violations in a parsed body, in either format, or null when the body
 * is neither. A Reporting API batch may hold other report types; only
 * csp-violation entries are kept.
 */
export function extractReports(body: unknown): RawReport[] | null {
  if (Array.isArray(body)) {
    return body
      .filter((r): r is Record<string, unknown> => isObject(r) && r.type === 'csp-violation' && isObject(r.body))
      .map((r) => {
        const b = r.body as Record<string, unknown>;
        return {
          directive: b.effectiveDirective,
          violated: undefined,
          blocked: b.blockedURL,
          document: b.documentURL,
          source: b.sourceFile,
          line: b.lineNumber,
          column: b.columnNumber,
          disposition: b.disposition,
        };
      });
  }
  if (isObject(body) && isObject(body['csp-report'])) {
    const b = body['csp-report'];
    return [{
      directive: b['effective-directive'],
      violated: b['violated-directive'],
      blocked: b['blocked-uri'],
      document: b['document-uri'],
      source: b['source-file'],
      line: b['line-number'],
      column: b['column-number'],
      disposition: b.disposition,
    }];
  }
  return null;
}

function empty(status: number, headers: Record<string, string>): Response {
  return new Response(null, { status, headers });
}

export async function handleCspReport(req: Request, deps: CspReportDeps): Promise<Response> {
  const cors = deps.corsHeaders(req);
  if (req.method === 'OPTIONS') return empty(204, cors);
  if (req.method !== 'POST') {
    await req.body?.cancel().catch(() => {});
    return empty(405, { ...cors, Allow: 'POST, OPTIONS' });
  }
  if (!ACCEPTED_TYPES.has(mediaType(req.headers.get('content-type')))) {
    await req.body?.cancel().catch(() => {});
    return empty(415, cors);
  }
  const read = await readTextBody(req, MAX_CSP_REPORT_BYTES);
  if (read.tooLarge) return empty(413, cors);
  let body: unknown;
  try {
    body = JSON.parse(read.text);
  } catch {
    return empty(400, cors);
  }
  const reports = extractReports(body);
  if (reports === null) return empty(400, cors);
  for (const report of reports.slice(0, MAX_REPORTS_LOGGED)) {
    deps.log(JSON.stringify({ event: 'csp-violation', ...summarize(report) }));
  }
  if (reports.length > MAX_REPORTS_LOGGED) {
    deps.log(JSON.stringify({ event: 'csp-violation-overflow', notLogged: reports.length - MAX_REPORTS_LOGGED }));
  }
  return empty(204, cors);
}
