// The content security policy, read from the one place it is written:
// vercel.json.
//
// Two documents carry the policy. The web app gets it as a response header
// from Vercel. The native shells (Capacitor, Android and iOS) load the built
// index.html from local files, where no header is ever sent, so they get it
// as a <meta http-equiv="Content-Security-Policy"> element that the native
// build (`npm run build:native`, Vite mode "native") writes into index.html.
// Both are derived from the header value in vercel.json, so the two cannot
// drift: change the header and the next native build carries the change.
//
// A meta element cannot carry every directive. frame-ancestors, report-uri and
// sandbox are ignored there by specification, and report-to names an endpoint
// that only the Reporting-Endpoints response header defines, which a local
// file never has. Those four are dropped from the native policy and nothing
// else is.
//
// Used by vite.config.js (the native meta element, and a build-time check that
// the Supabase project the bundle calls is the one the policy allows), by
// tests/support/vercel-headers-server.mjs (the e2e server that applies
// vercel.json's headers), and by the unit and e2e tests. Node only: it reads
// files, so nothing in src/ imports it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The project's Supabase origin. The policy names this one project instead of
 * every *.supabase.co project, so an injected request cannot reach a project
 * an attacker controls. Also the origin of the report endpoint.
 */
export const SUPABASE_ORIGIN = 'https://bigqoiekozxfgiznoedm.supabase.co';

/** The Edge Function that receives violation reports (supabase/functions/csp-report). */
export const CSP_REPORT_URL = `${SUPABASE_ORIGIN}/functions/v1/csp-report`;

/** The Reporting-Endpoints group the policy's report-to directive names. */
export const CSP_REPORT_GROUP = 'csp-endpoint';

/** Directives a <meta> policy cannot carry (see the header comment). */
export const HEADER_ONLY_DIRECTIVES = Object.freeze(['frame-ancestors', 'report-uri', 'report-to', 'sandbox']);

/** The Vite mode of the native build. */
export const NATIVE_MODE = 'native';

export function readVercelConfig(root = ROOT) {
  return JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
}

/** The headers of the rule that applies to every path, `/(.*)`. */
export function catchAllHeaders(vercel) {
  const rule = (vercel.headers ?? []).find((r) => r.source === '/(.*)');
  if (!rule) throw new Error('vercel.json has no header rule for "/(.*)"');
  return rule.headers;
}

/** The value of one header on the catch-all rule (case-insensitive), or undefined. */
export function headerValue(vercel, name) {
  const wanted = name.toLowerCase();
  return catchAllHeaders(vercel).find((h) => h.key.toLowerCase() === wanted)?.value;
}

/** The policy the web app is served with: the enforcing header in vercel.json. */
export function webPolicy(vercel) {
  const value = headerValue(vercel, 'Content-Security-Policy');
  if (!value) throw new Error('vercel.json has no enforcing Content-Security-Policy header on "/(.*)"');
  return value;
}

/**
 * A policy string as ordered [name, sources] pairs. Directive names are
 * lower-cased; a repeated directive throws, because a browser keeps only the
 * first and silently ignores the rest.
 */
export function parsePolicy(policy) {
  const seen = new Set();
  const directives = [];
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    if (seen.has(name)) throw new Error(`the policy names ${name} twice; browsers ignore the second`);
    seen.add(name);
    directives.push([name, tokens.slice(1)]);
  }
  return directives;
}

export function serializePolicy(directives) {
  return directives.map(([name, sources]) => [name, ...sources].join(' ')).join('; ');
}

/** The sources of one directive, or undefined when the policy does not name it. */
export function directiveSources(policy, name) {
  return parsePolicy(policy).find(([n]) => n === name)?.[1];
}

/** The web policy without the directives a meta element cannot carry. */
export function nativePolicy(vercel) {
  return serializePolicy(parsePolicy(webPolicy(vercel)).filter(([name]) => !HEADER_ONLY_DIRECTIVES.includes(name)));
}

const escapeAttribute = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function cspMetaTag(policy) {
  return `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy)}" />`;
}

/**
 * index.html with the policy as a meta element, placed right after
 * `<meta charset>` (or after `<head>` when there is none).
 *
 * Two placement rules, both load-bearing:
 *
 * - A meta policy governs only what the parser meets after it, so it must
 *   come before every script, stylesheet and link in the document.
 * - The Android shell injects Capacitor's bridge as an INLINE script right
 *   after the literal `<head>` (JSInjector.java in @capacitor/android; when
 *   there is no literal `<head>` it inserts before `</head>` instead). The
 *   policy says `script-src 'self'`, so the bridge must come before the meta
 *   element, or Android blocks it and no plugin works. The literal `<head>` is
 *   therefore required, and the meta element goes after it. (iOS injects the
 *   bridge as a WKUserScript, which a page's policy does not govern.)
 */
export function injectCspMeta(html, policy) {
  if (!html.includes('<head>')) {
    throw new Error('index.html must contain a literal <head>: the Android shell injects its bridge script there, before the CSP meta element');
  }
  if (/http-equiv=["']?content-security-policy/i.test(html)) {
    throw new Error('index.html already has a CSP meta element');
  }
  const tag = cspMetaTag(policy);
  const headAt = html.indexOf('<head>') + '<head>'.length;
  const charset = /<meta\s+charset=[^>]*>/i.exec(html.slice(headAt));
  const at = charset ? headAt + charset.index + charset[0].length : headAt;
  return `${html.slice(0, at)}\n    ${tag}${html.slice(at)}`;
}

/** The policy in a document's CSP meta element, or null when it has none. */
export function metaPolicy(html) {
  const tag = /<meta\s+http-equiv=["']?Content-Security-Policy["']?\s+content="([^"]*)"/i.exec(html);
  if (!tag) return null;
  return tag[1].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

/**
 * Throws when the Supabase URL the bundle will call is not allowed by the
 * policy's connect-src and img-src (signed meal-photo URLs are images from the
 * same origin). A mismatch would ship an app that cannot reach its backend, so
 * the build fails instead. An unset URL is not checked: such a build is broken
 * anyway, and src/api/supabase.js already says so on load. The value itself is
 * never printed.
 */
export function assertSupabaseAllowed(policy, supabaseUrl) {
  if (!supabaseUrl) return;
  let origin;
  try {
    origin = new URL(supabaseUrl).origin;
  } catch {
    throw new Error('VITE_SUPABASE_URL is not a URL');
  }
  for (const directive of ['connect-src', 'img-src']) {
    if (!(directiveSources(policy, directive) ?? []).includes(origin)) {
      throw new Error(
        `The origin of VITE_SUPABASE_URL is not in the CSP's ${directive} (vercel.json). ` +
          'The app could not reach its backend. If the project really changed, update vercel.json and SUPABASE_ORIGIN in scripts/csp-policy.mjs together.',
      );
    }
  }
}

/**
 * The Vite plugin. In every build it checks the Supabase URL against the
 * policy; in a native build (`vite build --mode native`) it writes the policy
 * into index.html as a meta element. The web build is left without one: it
 * gets the policy, with frame-ancestors and reporting, from the header.
 */
export function nativeCspPlugin({ root = ROOT } = {}) {
  let policy = null;
  return {
    name: 'gamefit-native-csp',
    apply: 'build',
    configResolved(config) {
      const vercel = readVercelConfig(root);
      assertSupabaseAllowed(webPolicy(vercel), config.env?.VITE_SUPABASE_URL);
      if (config.mode !== NATIVE_MODE) return;
      // Vercel builds the web app. A native build there would ship a second,
      // header-less copy of the policy to every browser.
      if (process.env.VERCEL) throw new Error('The native build (mode "native") must not run on Vercel');
      policy = nativePolicy(vercel);
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return policy === null ? html : injectCspMeta(html, policy);
      },
    },
  };
}
