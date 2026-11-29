// Automated accessibility scan of the GameFit app with axe-core, through
// Playwright and an installed Google Chrome, at a phone viewport, in the light
// and the dark color scheme. This is the script behind the accessibility row
// of the book chapter (run on 29 November 2026 against the release 520dea2,
// axe-core 4.14.1), moved into the repository unchanged in what it measures.
//
//   node scripts/measure/axe-scan.cjs <baseUrl> <outDir> <axe.min.js>
//
// Environment (nothing is read from a file):
//   VITE_SUPABASE_URL   the backend the build talks to; its host is the one
//                       the network guard below watches. Optional.
//   E2E_EMAIL           the QA account, for the signed-in screens. Optional:
//   E2E_PASSWORD        without both, only the signed-out screens are scanned.
//   MEASURE_CHROME_CHANNEL  Playwright channel, default "chrome" (an installed
//                       Google Chrome, as the chapter's run used); set it to
//                       "chromium" for Playwright's own browser.
//
// axe-core is not a dependency of the app: `npm install --no-save
// axe-core@4.14.1`, then pass node_modules/axe-core/axe.min.js.
//
// Safety rules built in:
// - The QA credentials are read from the environment into memory and are
//   never printed or written. Every output string is scrubbed of the email
//   address and the password, and the script refuses to write a file that
//   still holds either. The signed-in browser state is kept in memory only.
// - Nothing that writes is let through to the backend. Requests to the
//   Supabase host are allowed when they are reads (GET, HEAD), the sign-in
//   token request, or one of three read-only (STABLE) leaderboard functions.
//   record_app_open is fulfilled locally with a stub, as tests/app-open.spec.js
//   does. Every other request to that host is aborted and logged.
// - No screenshots, traces or videos are taken.
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const [BASE, OUT, AXE_PATH] = process.argv.slice(2);
if (!BASE || !OUT || !AXE_PATH) {
  console.error('usage: node scripts/measure/axe-scan.cjs <baseUrl> <outDir> <axe.min.js>');
  process.exit(2);
}
const WT = path.resolve(__dirname, '..', '..');
const req = createRequire(path.join(WT, 'package.json'));
const { chromium } = req('playwright');
const AXE_SRC = fs.readFileSync(AXE_PATH, 'utf-8');
fs.mkdirSync(OUT, { recursive: true });

const EMAIL = process.env.E2E_EMAIL || '';
const PASSWORD = process.env.E2E_PASSWORD || '';
const SIGNED_IN = Boolean(EMAIL && PASSWORD);
const SUPA_HOST = process.env.VITE_SUPABASE_URL ? new URL(process.env.VITE_SUPABASE_URL).hostname : 'supabase.invalid';

// Strings to remove from every output: the credentials, and the personal names
// that the leaderboards and the profile return (collected from responses).
const redact = new Map(SIGNED_IN ? [[EMAIL, '[QA email removed]'], [PASSWORD, '[removed]']] : []);
function addName(s) {
  if (typeof s !== 'string') return;
  const v = s.trim();
  if (/^Fixture \d+$/.test(v)) return; // fictional fixture players, not people
  if (v.length >= 3 && !redact.has(v)) redact.set(v, '[player name]');
}
function scrub(text) {
  let out = text.split(SUPA_HOST).join('<supabase-host>');
  // Longest first, so a full name is replaced before its first name.
  const keys = [...redact.keys()].sort((a, b) => b.length - a.length);
  for (const k of keys) {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = /^\w/.test(k) && /\w$/.test(k) ? new RegExp('\\b' + esc + '\\b', 'g') : new RegExp(esc, 'g');
    out = out.replace(re, redact.get(k));
  }
  if (EMAIL) out = out.replace(new RegExp(EMAIL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[QA email removed]');
  return out;
}
function writeSafe(file, obj) {
  const text = scrub(JSON.stringify(obj, null, 1));
  if (SIGNED_IN && (text.toLowerCase().includes(EMAIL.toLowerCase()) || text.includes(PASSWORD))) {
    throw new Error('refusing to write ' + path.basename(file) + ': a credential survived scrubbing');
  }
  fs.writeFileSync(file, text + '\n');
}

const READ_RPCS = new Set(['get_leaderboard', 'get_friends_leaderboard', 'get_friend_invites']);
const netlog = { allowed: {}, stubbed: [], blocked: [], http_errors: [] };
function dubaiDay() {
  return new Date(Date.now() + 4 * 3600 * 1000).toISOString().slice(0, 10);
}
async function guard(context) {
  await context.route((url) => url.hostname === SUPA_HOST, async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    const m = r.method();
    const p = u.pathname;
    const key = m + ' ' + p;
    if (p.endsWith('/rest/v1/rpc/record_app_open')) {
      netlog.stubbed.push({ method: m, path: p, at: new Date().toISOString() });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dubaiDay()) });
    }
    const isRead = m === 'GET' || m === 'HEAD' || m === 'OPTIONS';
    const isSignIn = m === 'POST' && p === '/auth/v1/token';
    const rpc = p.startsWith('/rest/v1/rpc/') ? p.slice('/rest/v1/rpc/'.length) : null;
    if (isRead || isSignIn || (m === 'POST' && rpc && READ_RPCS.has(rpc))) {
      netlog.allowed[key] = (netlog.allowed[key] || 0) + 1;
      return route.continue();
    }
    netlog.blocked.push({ method: m, path: p, at: new Date().toISOString() });
    return route.abort('blockedbyclient');
  });
}
function watchResponses(page) {
  page.on('response', async (res) => {
    let u;
    try { u = new URL(res.url()); } catch { return; }
    if (u.hostname !== SUPA_HOST) return;
    if (res.status() >= 400) netlog.http_errors.push({ method: res.request().method(), path: u.pathname, status: res.status() });
    // Collect names to redact from outputs.
    if (/\/rest\/v1\/(rpc\/get_(friends_)?leaderboard|rpc\/get_friend_invites|profiles)/.test(u.pathname)) {
      try {
        const body = await res.json();
        const walk = (v) => {
          if (Array.isArray(v)) return v.forEach(walk);
          if (v && typeof v === 'object') {
            for (const [k, x] of Object.entries(v)) {
              if (['display_name', 'first_name', 'last_name', 'full_name', 'name', 'inviter_name', 'invitee_name'].includes(k)) addName(x);
              if (k === 'invitee_email' || k === 'email') { if (typeof x === 'string' && x) redact.set(x, '[email removed]'); }
              walk(x);
            }
          }
        };
        walk(body);
      } catch { /* not JSON */ }
    }
  });
}

async function settle(page, ms = 2500) {
  try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* the login page never idles */ }
  await page.evaluate(() => document.fonts && document.fonts.ready);
  // Wait for finite animations (entrance transitions) to finish, at most 8 s.
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    const running = await page.evaluate(() => document.getAnimations().filter((a) => {
      const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
      return a.playState === 'running' && t && Number.isFinite(t.endTime);
    }).length);
    if (running === 0) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(ms);
}

const PALE = [
  { id: 'xp_synced_label', text: 'XP synced from your real workout logs' },
  { id: 'novice_rank_label', regex: '^Novice( I{1,2})?$' },
];

async function runAxe(page, include) {
  const has = await page.evaluate(() => typeof window.axe !== 'undefined');
  if (!has) await page.evaluate(AXE_SRC);
  return page.evaluate(async (inc) => {
    const ctx = inc ? { include: [[inc]], exclude: [['[data-testid="turnstile"]']] } : { exclude: [['[data-testid="turnstile"]']] };
    const r = await window.axe.run(ctx, { iframes: false });
    // axe shortens long HTML snippets, so read each contrast node's own text from the page.
    for (const list of [r.violations, r.incomplete, r.passes]) {
      const cc = list.find((x) => x.id === 'color-contrast');
      if (!cc) continue;
      for (const n of cc.nodes) {
        let el = null;
        try { el = n.target.length === 1 ? document.querySelector(n.target[0]) : null; } catch (e) { el = null; }
        n.pageText = el ? el.textContent.replace(/\s+/g, ' ').trim().slice(0, 120) : null;
      }
    }
    return { testEngine: r.testEngine, testEnvironment: r.testEnvironment, url: r.url, timestamp: r.timestamp,
      violations: r.violations, incomplete: r.incomplete, passes: r.passes, inapplicable: r.inapplicable.map((x) => x.id) };
  }, include || null);
}

// Independent reading of the two pale labels with axe's own color functions.
async function measurePale(page) {
  return page.evaluate((pale) => {
    const out = [];
    const all = [...document.querySelectorAll('body *')].filter((el) => {
      if (el.children.length && [...el.childNodes].every((n) => n.nodeType !== 3 || !n.textContent.trim())) return false;
      return true;
    });
    window.axe.setup(document);
    try {
      for (const p of pale) {
        for (const el of all) {
          const txt = el.textContent.replace(/\s+/g, ' ').trim();
          const hit = p.text ? txt === p.text : new RegExp(p.regex, 'i').test(txt);
          if (!hit) continue;
          const cs = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const fg = window.axe.commons.color.getForegroundColor(el, false);
          const bgNodes = [];
          const bg = window.axe.commons.color.getBackgroundColor(el, bgNodes);
          const ratio = fg && bg ? window.axe.commons.color.getContrast(bg, fg) : null;
          out.push({ label: p.id, text: txt, css_color: cs.color, font_size: cs.fontSize, font_weight: cs.fontWeight,
            visible: rect.width > 0 && rect.height > 0,
            clipped: rect.width <= 1 || rect.height <= 1 || cs.clip === 'rect(0px, 0px, 0px, 0px)' || /sr-only/.test(el.className || ''),
            fg: fg ? fg.toHexString() : null, bg: bg ? bg.toHexString() : null,
            contrast_ratio: ratio ? Math.round(ratio * 100) / 100 : null, contrast_ratio_unrounded: ratio,
            undetermined_reason: ratio ? null : (window.axe.commons.color.incompleteData.get('bgColor') || 'unknown') });
        }
      }
    } finally { window.axe.teardown(); }
    return out;
  }, PALE);
}

// The Novice tier colour, read from the source rather than typed here.
const TIERS_SRC = fs.readFileSync(path.join(WT, 'src', 'components', 'avatar', 'tiers.js'), 'utf-8');
const NOVICE_HEX = (TIERS_SRC.match(/label:\s*'Novice',\s*color:\s*'(#[0-9A-Fa-f]{6})'/) || [])[1];

// Every rank label on a leaderboard screen, measured; and, for each visible
// label in a ranked row, the ratio the Novice colour would have on that same
// rendered row ground (for when no Novice-level player is on the board).
async function measureRankLabels(page) {
  return page.evaluate((noviceHex) => {
    const re = /^(Beginner|Novice|Intermediate|Advanced|Elite)( I{1,3})?$/;
    const els = [...document.querySelectorAll('body *')].filter((el) => re.test(el.textContent.replace(/\s+/g, ' ').trim())
      && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
    const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    window.axe.setup(document);
    const labels = [];
    try {
      for (const el of els) {
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const clipped = rect.width <= 1 || rect.height <= 1 || /sr-only/.test(el.className || '');
        const fg = window.axe.commons.color.getForegroundColor(el, false);
        const bg = window.axe.commons.color.getBackgroundColor(el, []);
        const ratio = fg && bg ? window.axe.commons.color.getContrast(bg, fg) : null;
        let novice = null;
        if (bg && noviceHex && !clipped) {
          const [r, g, b] = hex(noviceHex);
          const nc = new window.axe.commons.color.Color(r, g, b, 1);
          novice = window.axe.commons.color.getContrast(bg, nc);
        }
        labels.push({ text: el.textContent.replace(/\s+/g, ' ').trim(), in_row: !!el.closest('.rounded-2xl.px-4.py-3'),
          clipped, css_color: cs.color, font_size: cs.fontSize, font_weight: cs.fontWeight,
          fg: fg ? fg.toHexString() : null, bg: bg ? bg.toHexString() : null,
          contrast_ratio: ratio ? Math.round(ratio * 100) / 100 : null, contrast_ratio_unrounded: ratio,
          novice_colour_on_this_ground: novice });
      }
    } finally { window.axe.teardown(); }
    return { novice_colour_from_tiers_js: noviceHex, labels };
  }, NOVICE_HEX);
}

function summarize(raw, screen, theme, extra) {
  const nodeText = (n) => (n.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cc = (n) => { const d = (n.any && n.any[0] && n.any[0].data) || {}; return {
    target: n.target, text: n.pageText != null ? n.pageText : nodeText(n), html: (n.html || '').slice(0, 240),
    fg: d.fgColor || null, bg: d.bgColor || null, ratio: d.contrastRatio || null,
    expected: d.expectedContrastRatio || null, font_size: d.fontSize || null, font_weight: d.fontWeight || null,
    message: (n.any && n.any[0] && n.any[0].message) || null }; };
  const find = (list) => (list || []).find((x) => x.id === 'color-contrast');
  return {
    screen, theme, ...extra,
    url_path: new URL(raw.url).pathname,
    axe_version: raw.testEngine.version, user_agent: raw.testEnvironment.userAgent,
    window: { width: raw.testEnvironment.windowWidth, height: raw.testEnvironment.windowHeight },
    timestamp: raw.timestamp,
    counts: { violations: raw.violations.length, violation_nodes: raw.violations.reduce((s, v) => s + v.nodes.length, 0),
      passes: raw.passes.length, incomplete: raw.incomplete.length, inapplicable: raw.inapplicable.length },
    violations: raw.violations.map((v) => ({ id: v.id, impact: v.impact, tags: v.tags, help: v.help, nodes: v.nodes.length,
      examples: v.nodes.slice(0, 8).map((n) => ({ target: n.target, text: nodeText(n), html: (n.html || '').slice(0, 240), summary: (n.failureSummary || '').slice(0, 300) })) })),
    incomplete: raw.incomplete.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length,
      reasons: [...new Set(v.nodes.map((n) => ((n.any && n.any[0] && n.any[0].message) || '').slice(0, 200)))] })),
    passes: raw.passes.map((v) => ({ id: v.id, nodes: v.nodes.length })),
    inapplicable: raw.inapplicable,
    color_contrast: {
      violations: (find(raw.violations) || { nodes: [] }).nodes.map(cc),
      incomplete: (find(raw.incomplete) || { nodes: [] }).nodes.map(cc),
      passes_count: (find(raw.passes) || { nodes: [] }).nodes.length,
      pale_label_nodes_in_axe_results: ['violations', 'incomplete', 'passes'].flatMap((k) => ((find(raw[k]) || { nodes: [] }).nodes)
        .filter((n) => /XP synced from your real workout logs/.test((n.pageText || '') + (n.html || '')) || /^\s*Novice( I{1,2})?\s*$/i.test(n.pageText != null ? n.pageText : nodeText(n)))
        .map((n) => ({ outcome: k, ...cc(n) }))),
    },
  };
}

async function scan(page, screen, theme, opts = {}) {
  const raw = await runAxe(page, opts.include);
  const pale = await measurePale(page);
  const s = summarize(raw, screen, theme, { scope: opts.include ? 'scoped: ' + opts.scopeLabel : 'whole page', note: opts.note || null });
  s.pale_labels_measured = pale;
  if (screen.startsWith('leaderboard')) s.rank_labels = await measureRankLabels(page);
  const file = path.join(OUT, `axe_${screen}_${theme}.json`);
  writeSafe(file, s);
  console.log(`${screen} ${theme}: ${s.counts.violations} rules violated (${s.counts.violation_nodes} nodes), ${s.counts.passes} passes, ${s.counts.incomplete} incomplete; contrast failures ${s.color_contrast.violations.length}; path ${s.url_path}`);
  return s;
}

const SIGNED_OUT = [
  ['login', '/login'], ['register', '/register'], ['privacy', '/privacy'], ['terms', '/terms'], ['notfound', '/no-such-page'],
];

(async () => {
  const run = { started_at: new Date().toISOString(), base_url: BASE, viewport: '390x844', device_scale_factor: 3,
    browser: null, playwright_version: JSON.parse(fs.readFileSync(path.join(WT, 'node_modules', 'playwright', 'package.json'), 'utf-8')).version,
    server: process.env.AXE_SERVER_NOTE || null, screens: [], problems: [] };
  const channel = process.env.MEASURE_CHROME_CHANNEL || 'chrome';
  const browser = await chromium.launch({ ...(channel === 'chromium' ? {} : { channel }), headless: true });
  run.browser = `${channel} ${browser.version()} (Playwright, headless)`;
  const ctxOpts = (scheme, storageState) => ({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    colorScheme: scheme, storageState, reducedMotion: 'no-preference' });

  try {
    // (a) Signed out.
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext(ctxOpts(theme));
      await guard(ctx);
      const page = await ctx.newPage();
      watchResponses(page);
      for (const [name, p] of SIGNED_OUT) {
        await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
        if (name === 'login' || name === 'register') {
          await page.waitForSelector('[data-token-ready="true"]', { timeout: 25000 }).catch(() => run.problems.push(name + ' ' + theme + ': captcha token not ready'));
        }
        await settle(page);
        run.screens.push((await scan(page, name, theme)).screen + '/' + theme);
      }
      await ctx.close();
    }

    if (!SIGNED_IN) {
      run.problems.push('signed-in screens skipped: E2E_EMAIL and E2E_PASSWORD are not set');
      return;
    }

    // Sign in once through the app's own form. No recording of any kind.
    const loginCtx = await browser.newContext(ctxOpts('light'));
    await guard(loginCtx);
    const lp = await loginCtx.newPage();
    watchResponses(lp);
    await lp.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
    await lp.fill('input[type="email"]', EMAIL);
    await lp.fill('input[type="password"]', PASSWORD);
    await lp.waitForSelector('[data-token-ready="true"]', { timeout: 25000 });
    await lp.getByRole('button', { name: 'Sign In', exact: true }).click();
    try {
      await lp.waitForURL(/\/(dashboard|onboarding)/, { timeout: 30000 });
    } catch (e) {
      const msg = await lp.locator('body').innerText().catch(() => '');
      run.problems.push('sign-in did not reach the dashboard: ' + scrub(msg.slice(0, 300)));
      throw new Error('sign-in failed');
    }
    run.signed_in_landing = new URL(lp.url()).pathname;
    const state = await loginCtx.storageState(); // memory only
    await loginCtx.close();

    // (b) Signed in.
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext(ctxOpts(theme, state));
      await guard(ctx);
      const page = await ctx.newPage();
      watchResponses(page);
      const go = async (p) => { await page.goto(BASE + p, { waitUntil: 'domcontentloaded' }); await settle(page); };

      await go('/dashboard');
      run.screens.push((await scan(page, 'dashboard', theme)).screen + '/' + theme);

      // Progress section of the dashboard: the streak calendar and the 14-day XP chart.
      const marked = await page.evaluate(() => {
        const card = (el) => el && el.closest('.rounded-2xl.p-4');
        const streak = [...document.querySelectorAll('span')].find((s) => s.textContent.trim() === 'day streak');
        const chart = [...document.querySelectorAll('h3')].find((h) => /Last 14 Days/.test(h.textContent));
        const a = card(streak); const b = card(chart);
        if (a) a.setAttribute('data-axe-scope', 'streak-calendar');
        if (b) b.setAttribute('data-axe-scope', 'xp-chart');
        if (a) a.scrollIntoView({ block: 'start' });
        return { calendar: !!a, chart: !!b };
      });
      await page.waitForTimeout(2000);
      if (marked.calendar) {
        run.screens.push((await scan(page, 'progress', theme, { include: '[data-axe-scope]', scopeLabel: 'streak calendar and 14-day XP chart on /dashboard, scrolled into view',
          note: 'found: calendar ' + marked.calendar + ', chart ' + marked.chart })).screen + '/' + theme);
      } else run.problems.push('progress ' + theme + ': streak calendar not found');

      await go('/train');
      run.screens.push((await scan(page, 'train', theme)).screen + '/' + theme);
      await go('/coach');
      run.screens.push((await scan(page, 'coach', theme)).screen + '/' + theme);
      await go('/avatar');
      run.screens.push((await scan(page, 'avatar', theme)).screen + '/' + theme);
      await page.getByRole('button', { name: /^Shop$/ }).click();
      await settle(page);
      run.screens.push((await scan(page, 'avatar_kitbag', theme, { note: 'Avatar screen, Shop tab (the Kit Bag)' })).screen + '/' + theme);
      await go('/leaderboard');
      run.screens.push((await scan(page, 'leaderboard_global', theme)).screen + '/' + theme);
      await page.getByRole('tab', { name: /Friends/ }).click();
      await settle(page);
      run.screens.push((await scan(page, 'leaderboard_friends', theme, { note: 'Friends tab selected by a click' })).screen + '/' + theme);
      await go('/profile');
      run.screens.push((await scan(page, 'profile', theme)).screen + '/' + theme);

      // Supplementary: the live global board has no player below the podium,
      // so no rank label is drawn in a row. To measure the row label, the
      // board is rendered once more with get_leaderboard answered locally by
      // nine fictional fixture players at levels 10 to 1 (the pattern of
      // tests/friends.spec.js). Reported apart from the live screens.
      const levels = [10, 9, 7, 6, 5, 4, 3, 2, 1];
      const fixture = levels.map((lvl, i) => ({
        user_id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
        display_name: 'Fixture ' + (i + 1), total_xp: 10000 - i * 1000, current_level: lvl,
        avatar_tier: lvl >= 10 ? 5 : lvl >= 7 ? 4 : lvl >= 5 ? 3 : lvl >= 3 ? 2 : 1,
        avatar_config: { version: 3, class: 'warrior', body: 'male' }, equipped_kit: {}, rank: i + 1 }));
      let fixtureHits = 0;
      await page.route(/\/rest\/v1\/rpc\/get_leaderboard/, (route) => {
        fixtureHits += 1;
        return route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ entries: fixture, me: null, total_players: fixture.length }) });
      });
      await go('/leaderboard');
      run.screens.push((await scan(page, 'leaderboard_fixture', theme, {
        note: 'Global tab rendered with a locally fulfilled get_leaderboard answer of 9 fictional players at levels 10, 9, 7, 6, 5, 4, 3, 2, 1; not live data' })).screen + '/' + theme);
      run['fixture_board_answers_' + theme] = fixtureHits;
      await page.unroute(/\/rest\/v1\/rpc\/get_leaderboard/);
      await ctx.close();
    }
  } catch (e) {
    run.problems.push('stopped: ' + scrub(String(e && e.message || e)).slice(0, 400));
  } finally {
    await browser.close();
    run.finished_at = new Date().toISOString();
    run.network = { allowed_supabase_requests: netlog.allowed, record_app_open_stubbed: netlog.stubbed.length,
      blocked_supabase_requests: netlog.blocked, supabase_http_errors: netlog.http_errors };
    writeSafe(path.join(OUT, 'axe_run.json'), run);
    console.log('problems:', JSON.stringify(run.problems));
    console.log('blocked:', netlog.blocked.length, 'stubbed app opens:', netlog.stubbed.length, 'http errors:', netlog.http_errors.length);
  }
})();
