// Walks the onboarding wizard in a real browser and asserts that every step
// renders with drawn icons and no emoji, that no step which needs an answer
// can be passed without one, and that the profile row it saves holds the
// values the walker chose.
//
// Usage: node scripts/check-onboarding-render.mjs [baseUrl]
//   baseUrl defaults to http://localhost:5173 (a running `npm run dev`).
//
// This exists because onboarding is the one flow that cannot be checked from
// the in-app browser pane: it is built on AnimatePresence, and that pane
// freezes requestAnimationFrame on hidden tabs, so the exit animation never
// completes and the wizard never advances past step one. Playwright drives a
// real compositor, so the transitions actually run.
//
// It runs against a stubbed backend, signed in as a Google account with no
// profile yet: nothing here reaches the real Supabase project. Until
// 13 December 2026 it walked the wizard signed out, which stopped working once
// /onboarding began sending signed-out visitors to sign in; it then timed out
// on the first page load. The same change made age, weight and height wait
// for an answer, and a walker that only pressed NEXT would now sit on the age
// step, so it also checks that each step moves on.
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://localhost:5173';
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2648}-\u{2653}\u{26A0}-\u{27BF}\u{2B50}\u{2705}\u{274C}\u{2764}]/u;
const TOTAL_STEPS = 10;

// ---------------------------------------------------------------- the stub
const USER_ID = '00000000-0000-4000-8000-0000000000dd';
const EMAIL = 'stub-onboarding@example.test';

function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  // A Google sign-in: no sign-up form, so no age and no signup_profile.
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: 'google', providers: ['google'] },
    user_metadata: { full_name: 'Stub Walker', name: 'Stub Walker' },
    created_at: new Date().toISOString(),
  };
  return {
    access_token: [b64({ alg: 'HS256', typ: 'JWT' }),
      b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now }),
      'stub-signature'].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'stub-refresh-token', user,
  };
}

// The row the new-user trigger creates for a Google account: a name, nothing else.
const PROFILE = {
  id: USER_ID, email: EMAIL, full_name: 'Stub Walker', first_name: null, last_name: null,
  age: null, height_cm: null, weight_kg: null, bmi: null, fitness_goal: null,
  onboarding_complete: false, role: 'user', account_type: 'regular',
  total_xp: 0, current_level: 1, total_coins_earned: 0, total_coins_spent: 0,
  current_streak: 0, best_streak: 0, last_workout_day: null,
  badges: [], owned_accessories: [], connected_apps: [], weekly_goal: 3,
  avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
  created_at: '2026-12-13T00:00:00Z',
};

async function stubSupabase(page, session) {
  const patches = [];
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/rpc\/record_app_open/, (route) => route.fulfill(json('2026-12-13')));
  await page.route(/\/rest\/v1\/profiles/, (route) => {
    const r = route.request();
    if (r.method() === 'PATCH') {
      patches.push(r.postDataJSON());
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fulfill(json(PROFILE));
  });
  return patches;
}

async function plantSession(page, session) {
  await page.addInitScript((stored) => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(key) {
      const own = read.call(this, key);
      return own === null && /^sb-[a-z0-9]+-auth-token$/.test(String(key)) ? stored : own;
    };
  }, JSON.stringify(session));
}

// ---------------------------------------------------------------- the walk
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

const consoleErrors = [];
page.on('pageerror', e => consoleErrors.push(String(e.message)));
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

let failures = 0;
const fail = (msg) => { failures++; console.error(`  FAIL ${msg}`); };
const chosenByPicker = {};

const stepNumber = async () => {
  const h1 = await page.locator('h1').first().textContent({ timeout: 5000 }).catch(() => '');
  const m = /step (\d+) of (\d+)/.exec(h1 || '');
  return m ? Number(m[1]) : null;
};

try {
  const session = fakeSession();
  const patches = await stubSupabase(page, session);
  await plantSession(page, session);
  // Not 'networkidle': the dev server's HMR socket keeps the network busy.
  await page.goto(`${BASE}/onboarding`, { waitUntil: 'domcontentloaded' });
  await page.locator('h1', { hasText: /step 1 of/ }).waitFor({ timeout: 30_000 });

  for (let guard = 0; guard < TOTAL_STEPS + 2; guard++) {
    const step = await stepNumber();
    if (step === null) { fail('the wizard heading is gone before the last step'); break; }
    await page.waitForTimeout(600);

    const text = await page.evaluate(() => document.body.innerText || '');
    const emoji = [...text].filter(c => EMOJI.test(c)).length;
    const icons = await page.locator('svg[class*="lucide"]').count();
    // The visible question is the coach's line, typed out; a step's own h2
    // (where it has one) is steadier to report.
    const h2 = await page.locator('h2').first().textContent({ timeout: 500 }).catch(() => null);
    const pickerName = await page.getByRole('spinbutton').getAttribute('aria-label', { timeout: 500 }).catch(() => null);
    const label = (h2 || '').trim() || (pickerName ? `${pickerName} picker` : `step ${step}`);
    if (emoji > 0) fail(`step ${step} "${label}": ${emoji} emoji still rendering`);
    else console.log(`  step ${step} "${label.slice(0, 34)}" — ${icons} drawn icon(s), 0 emoji`);

    const next = page.getByRole('button', { name: /NEXT|Let's Go/i }).first();

    // A picker step (age, weight, height) must start with nothing chosen and
    // hold NEXT until something is. Then choose: the first arrow press takes
    // the number in the frame.
    const picker = page.getByRole('spinbutton');
    if (await picker.count()) {
      const name = await picker.getAttribute('aria-label');
      if ((await picker.getAttribute('aria-valuetext')) !== 'Not chosen') {
        fail(`step ${step} (${name}): starts with a value already chosen`);
      }
      if (await next.isEnabled()) fail(`step ${step} (${name}): NEXT passes it without a choice`);
      await picker.focus();
      await page.keyboard.press('ArrowDown');
      const now = await picker.getAttribute('aria-valuenow');
      if (now === null) fail(`step ${step} (${name}): a key press did not choose a value`);
      chosenByPicker[name] = Number(now);
    } else if (!(await next.isEnabled())) {
      // Choose an option where the step requires one. Buttons with no text are
      // chrome (the back chevron), and clicking those is what makes a naive
      // walker sit on the athlete step forever.
      await page.evaluate(() => {
        const isNav = t => /^(NEXT|BACK)$/i.test(t) || t.includes("Let's Go");
        const opt = [...document.querySelectorAll('main button')]
          .find(b => !b.disabled && (b.innerText || '').trim().length > 1 && !isNav((b.innerText || '').trim()));
        if (opt) opt.click();
      });
      await page.waitForTimeout(250);
    }

    if (!(await next.isEnabled())) { fail(`step ${step}: NEXT stays disabled after choosing`); break; }
    const isLast = step === TOTAL_STEPS;
    await next.click({ timeout: 3000 });

    if (isLast) {
      // The last step saves and routes away. Wait for the save itself.
      for (let i = 0; i < 40 && !patches.some(p => p.onboarding_complete); i++) await page.waitForTimeout(250);
      const saved = patches.find(p => p.onboarding_complete);
      if (!saved) { fail('finishing the wizard saved no profile'); break; }
      console.log(`  step ${step}: saved and left the wizard`);
      const expected = { age: chosenByPicker.Age, weight_kg: chosenByPicker.Weight, height_cm: chosenByPicker.Height };
      for (const [field, want] of Object.entries(expected)) {
        if (saved[field] == null || saved[field] !== want) {
          fail(`saved ${field} = ${saved[field]}, but the walker chose ${want}`);
        }
      }
      console.log(`  saved age ${saved.age}, weight ${saved.weight_kg} kg, height ${saved.height_cm} cm, BMI ${saved.bmi}`);
      break;
    }

    await page.waitForFunction(
      (prev) => !new RegExp(`step ${prev} of`).test(document.querySelector('h1')?.textContent || ''),
      step, { timeout: 5000 },
    ).catch(() => fail(`step ${step}: NEXT did not move the wizard on`));
    if (failures) break;
  }
} finally {
  await browser.close();
}

if (consoleErrors.length) {
  failures++;
  console.error('\nconsole/page errors:');
  for (const e of consoleErrors.slice(0, 8)) console.error('  ' + e);
}

if (failures) {
  console.error(`\nFAILED: ${failures} problem(s)`);
  process.exit(1);
}
console.log('\nOnboarding renders clean, every answer is required, and the saved row holds what was chosen.');
