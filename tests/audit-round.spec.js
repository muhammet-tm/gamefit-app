import { readFileSync } from 'node:fs';
import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * The screens changed by the audit round of 29 November 2026.
 *
 * Signed out, in both browsers: the legal pages name a deletion page that
 * exists, and a meal photo is re-encoded without its metadata (the module runs
 * in the real browser engine, Chromium and WebKit).
 *
 * Signed in, in Chromium only, against a stubbed Supabase (the approach of
 * friends.spec.js; WebKit does not honour these cross-origin stubs): the meal
 * photo path end to end (what is uploaded, a correction that is saved, an
 * error that is shown, the notice that limits the estimate's use, added
 * 10 December 2026), the one-day meal plan, the 8-digit sign-up code, and
 * the error boundaries. Nothing here reaches the live project; each test
 * asserts that its stubs fired.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000bb';
const EMAIL = 'stub-audit@example.test';
const SITE_URL = (process.env.VITE_SITE_URL || 'https://gamefit-app.vercel.app').replace(/\/+$/, '');
const DISCLAIMER = 'This is general guidance only, not medical advice.';

// ----------------------------------------------------------- photo fixtures

/**
 * Runs in the page: a real JPEG from a canvas, with an EXIF block spliced in
 * after the start-of-image marker. The block holds a camera make ("TestCam")
 * and a GPS directory, which is what a phone photo can carry.
 */
async function jpegWithExif(page, width = 64, height = 48) {
  return page.evaluate(async ({ w, h }) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#c0703a';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#3a8a40';
    ctx.fillRect(0, 0, w / 2, h / 2);
    const plain = new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
    // TIFF, big-endian: IFD0 with Make and a GPS pointer, a GPS IFD with a latitude reference.
    const tiff = [
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
      0x00, 0x02,
      0x01, 0x0f, 0x00, 0x02, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x38,
      0x88, 0x25, 0x00, 0x04, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x26,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x01,
      0x00, 0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x4e, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      ...[...'TestCam'].map((c) => c.charCodeAt(0)), 0x00,
    ];
    const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
    const length = payload.length + 2;
    const app1 = [0xff, 0xe1, length >> 8, length & 0xff, ...payload];
    const out = new Uint8Array(plain.length + app1.length);
    out.set(plain.subarray(0, 2), 0);
    out.set(app1, 2);
    out.set(plain.subarray(2), 2 + app1.length);
    let binary = '';
    for (const b of out) binary += String.fromCharCode(b);
    return btoa(binary);
  }, { w: width, h: height });
}

const contains = (buffer, text) => buffer.includes(Buffer.from(text, 'latin1'));

// -------------------------------------------------------------- signed out

test.describe('legal pages', () => {
  test('the privacy page names a deletion page that exists, on this deployment', async ({ page }) => {
    await page.goto('/privacy');
    await expect(page.getByTestId('delete-account-url')).toHaveText(`${SITE_URL}/delete-account`);
    await expect(page.locator('main, body').first()).not.toContainText('gamefit.online/delete-account');
    await page.goto('/terms');
    await expect(page.getByText(`the app at ${SITE_URL.replace(/^https?:\/\//, '')}`)).toBeVisible();
    // And the page it names is there.
    await page.goto('/delete-account');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('meal photo re-encoding, in the browser engine', () => {
  test('the photo that leaves the device is a new JPEG with no EXIF, GPS or camera name', async ({ page }) => {
    await page.goto('/privacy');
    // The production build does not serve sources, so the module (which
    // imports nothing) is read from disk and run in the page as it is.
    const code = readFileSync(new URL('../src/lib/mealPhoto.js', import.meta.url), 'utf8');
    await page.addScriptTag({ type: 'module', content: `${code}\nwindow.__mealPhoto = { prepareMealPhoto, MAX_PHOTO_DIMENSION };` });
    await page.waitForFunction(() => Boolean(window.__mealPhoto));

    const original = Buffer.from(await jpegWithExif(page), 'base64');
    expect(contains(original, 'Exif'), 'the fixture carries EXIF').toBe(true);
    expect(contains(original, 'TestCam')).toBe(true);

    const result = await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = await window.__mealPhoto.prepareMealPhoto(new Blob([bytes], { type: 'image/jpeg' }));
      const out = new Uint8Array(await blob.arrayBuffer());
      const bitmap = await createImageBitmap(blob);
      let binary = '';
      for (const b of out) binary += String.fromCharCode(b);
      return { type: blob.type, b64: btoa(binary), width: bitmap.width, height: bitmap.height };
    }, original.toString('base64'));
    const reencoded = Buffer.from(result.b64, 'base64');
    expect(result.type).toBe('image/jpeg');
    expect([reencoded[0], reencoded[1]]).toEqual([0xff, 0xd8]);
    expect(contains(reencoded, 'Exif'), 'EXIF survived the re-encode').toBe(false);
    expect(contains(reencoded, 'TestCam'), 'the camera name survived').toBe(false);
    expect([result.width, result.height]).toEqual([64, 48]);

    // A large photo comes out at 1,600 px on the long side.
    const big = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 4000;
      c.height = 3000;
      c.getContext('2d').fillRect(0, 0, 10, 10);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const out = await window.__mealPhoto.prepareMealPhoto(blob);
      const bitmap = await createImageBitmap(out);
      return { width: bitmap.width, height: bitmap.height, size: out.size, type: out.type };
    });
    expect(big).toMatchObject({ width: 1600, height: 1200, type: 'image/jpeg' });
    expect(big.size).toBeLessThan(5 * 1024 * 1024);

    // A file the browser cannot decode is refused; nothing is sent as it is.
    const refused = await page.evaluate(async () => {
      try {
        await window.__mealPhoto.prepareMealPhoto(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/heic' }));
        return 'accepted';
      } catch (e) {
        return e.message;
      }
    });
    expect(refused).toMatch(/could not be read/);
  });
});

// --------------------------------------------------------------- signed in

function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString(),
  };
  return {
    access_token: [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now }), 'stub-signature'].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'stub-refresh-token', user,
  };
}

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** A stand-in for Supabase. `coach` answers the coach-g function; everything it saw is in `seen`. */
async function stubSupabase(page, { coach = () => json({ error: 'not stubbed' }, 500), monthly } = {}) {
  const session = fakeSession();
  const seen = { token: 0, uploads: [], removed: [], coach: [], meals: [], verify: [], signup: 0 };
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/auth\/v1\/signup/, (route) => { seen.signup += 1; return route.fulfill(json({ id: 'stub-user', email: EMAIL })); });
  await page.route(/\/auth\/v1\/verify/, (route) => {
    seen.verify.push(route.request().postDataJSON());
    return route.fulfill(json({ code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' }, 403));
  });
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Audit', onboarding_complete: true, role: 'user',
    account_type: 'premium', total_xp: 400, current_level: 1, total_coins_earned: 0, total_coins_spent: 0,
    current_streak: 0, best_streak: 0, badges: [], owned_accessories: [], connected_apps: [], avatar_config: {},
    weekly_goal: 3, created_at: new Date().toISOString(),
  })));
  await page.route(/\/storage\/v1\/object\/meal-photos\//, (route) => {
    const request = route.request();
    seen.uploads.push({ url: request.url(), body: request.postDataBuffer() ?? Buffer.alloc(0), contentType: request.headers()['content-type'] ?? '' });
    return route.fulfill(json({ Key: 'meal-photos/x' }));
  });
  // A photo whose analysis failed is removed again: DELETE /object/meal-photos with { prefixes }.
  await page.route(/\/storage\/v1\/object\/meal-photos(?:\?.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'DELETE') seen.removed.push(...(request.postDataJSON()?.prefixes ?? []));
    return route.fulfill(json([]));
  });
  await page.route(/\/storage\/v1\/object\/sign\/meal-photos\//, (route) => route.fulfill(json({ signedURL: '/object/sign/meal-photos/stub.jpg?token=t' })));
  await page.route(/\/rest\/v1\/meal_logs/, (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const row = request.postDataJSON();
      seen.meals.push(row);
      return route.fulfill(json({ id: `meal-${seen.meals.length}`, created_at: new Date().toISOString(), ...row }, 201));
    }
    return route.fulfill(json([]));
  });
  await page.route(/\/functions\/v1\/coach-g/, (route) => {
    const body = route.request().postDataJSON();
    seen.coach.push(body);
    return route.fulfill(coach(body));
  });
  if (monthly) await page.route(/\/rest\/v1\/rpc\/get_monthly_stats/, (route) => route.fulfill(json(monthly)));
  return seen;
}

async function signIn(page, seen) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
  await waitForCaptcha(page);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  expect(seen.token, 'the sign-in call escaped to the real Supabase project').toBeGreaterThan(0);
}

async function openNutrition(page) {
  await page.goto('/coach');
  await page.getByRole('button', { name: 'Nutrition' }).click();
  await expect(page.getByRole('heading', { name: 'Plan a day of meals' })).toBeVisible();
}

const ESTIMATE = { meal_name: 'Chicken salad', calories: 420, protein_g: 38, carbs_g: 18, fat_g: 21, health_score: 8, notes: 'Lean and balanced.' };

// The notice on the meal estimate (src/components/gamefit/NutritionTab.jsx),
// word for word: the book chapter quotes it.
const MEAL_ESTIMATE_NOTICE = 'This is a rough estimate from a photo. It can be off by half or more, and large meals are usually underestimated. '
  + 'Check and correct the values before saving. Do not use it for medical or diet decisions.';

/** WCAG contrast of two computed colours ("rgb(r, g, b)"), both opaque. */
function contrast(a, b) {
  const lum = (rgb) => {
    const [r, g, bl] = rgb.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test.describe('signed in against a stubbed backend', () => {
  test.skip(({ browserName }) => browserName === 'webkit', 'Playwright does not intercept cross-origin Supabase calls in WebKit');

  test('a meal photo: the upload has no metadata, the estimate is corrected, and the correction is what is saved', async ({ page }) => {
    const seen = await stubSupabase(page, {
      coach: (body) => (body.type === 'meal_analysis' ? json({ analysis: ESTIMATE, meta: { version: 1 } }) : json({ error: 'unexpected' }, 500)),
    });
    await signIn(page, seen);
    await openNutrition(page);

    const photo = Buffer.from(await jpegWithExif(page), 'base64');
    await page.getByTestId('meal-photo-input').setInputFiles({ name: 'IMG_2041_Dubai_Marina.jpg', mimeType: 'image/jpeg', buffer: photo });

    const sheet = page.getByRole('dialog', { name: 'Check the estimate' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Meal name')).toHaveValue('Chicken salad');
    await expect(sheet.getByLabel('Calories (kcal)')).toHaveValue('420');
    await expect(sheet.getByText('Lean and balanced.')).toBeVisible();

    // What left the device.
    expect(seen.uploads).toHaveLength(1);
    const upload = seen.uploads[0];
    expect(upload.url).toMatch(new RegExp(`/meal-photos/${USER_ID}/\\d+\\.jpg$`));
    expect(contains(upload.body, 'IMG_2041'), 'the original file name was sent').toBe(false);
    expect(contains(upload.body, 'Exif'), 'EXIF was uploaded').toBe(false);
    expect(contains(upload.body, 'TestCam'), 'the camera name was uploaded').toBe(false);
    expect(contains(upload.body, 'image/jpeg')).toBe(true);
    expect(seen.coach).toEqual([{ type: 'meal_analysis', image_path: expect.stringMatching(new RegExp(`^${USER_ID}/\\d+\\.jpg$`)) }]);

    // An invalid correction is explained, not saved.
    await sheet.getByLabel('Calories (kcal)').fill('-20');
    await sheet.getByRole('button', { name: 'Save corrected meal' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Calories cannot be negative');
    expect(seen.meals).toHaveLength(0);

    await sheet.getByLabel('Meal name').fill('Chicken salad, no dressing');
    await sheet.getByLabel('Calories (kcal)').fill('350');
    await sheet.getByLabel('Fat (g)').fill('12.5');
    await sheet.getByRole('button', { name: 'Save corrected meal' }).click();
    await expect(sheet).toHaveCount(0);
    expect(seen.meals).toHaveLength(1);
    expect(seen.meals[0]).toMatchObject({ meal_name: 'Chicken salad, no dressing', calories: 350, protein_g: 38, carbs_g: 18, fat_g: 12.5, health_score: 8 });
    // No second analysis: correcting is free.
    expect(seen.coach).toHaveLength(1);
    // An analyzed photo is kept for Today's Log.
    expect(seen.removed).toEqual([]);
    await expect(page.getByText('Chicken salad, no dressing')).toBeVisible();
  });

  test('the meal estimate carries a notice that limits its use, above the fields and the save button, legible in both themes', async ({ page }) => {
    const seen = await stubSupabase(page, {
      coach: (body) => (body.type === 'meal_analysis' ? json({ analysis: ESTIMATE, meta: { version: 1 } }) : json({ error: 'unexpected' }, 500)),
    });
    await signIn(page, seen);
    await openNutrition(page);
    await page.getByTestId('meal-photo-input').setInputFiles({ name: 'meal.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await jpegWithExif(page), 'base64') });

    const sheet = page.getByRole('dialog', { name: 'Check the estimate' });
    await expect(sheet).toBeVisible();
    const notice = sheet.getByRole('note');
    await expect(notice).toHaveText(MEAL_ESTIMATE_NOTICE);
    await expect(notice).toBeVisible();
    await expect(notice).toBeInViewport();
    // A screen reader hears it as the dialog's description when the sheet opens.
    await expect(sheet).toHaveAccessibleDescription(MEAL_ESTIMATE_NOTICE);

    // Read before saving: it comes before the first value and the save button,
    // in reading order and on screen.
    const save = sheet.getByRole('button', { name: 'Save meal' });
    const calories = sheet.getByLabel('Calories (kcal)');
    const follows = (a, b) => a.evaluate((el, other) => Boolean(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), b);
    expect(await follows(notice, await sheet.getByLabel('Meal name').elementHandle())).toBe(true);
    expect(await follows(notice, await calories.elementHandle())).toBe(true);
    expect(await follows(notice, await save.elementHandle())).toBe(true);
    const box = await notice.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual((await calories.boundingBox()).y);
    expect(box.y + box.height).toBeLessThanOrEqual((await save.boundingBox()).y);

    // AA in both themes, measured on the colours the page paints: the text
    // against the box's own ground, and the icon (a graphic, 3:1).
    for (const dark of [true, false]) {
      const paint = await notice.evaluate((el, isDark) => {
        document.documentElement.classList.toggle('dark', isDark);
        return {
          ground: getComputedStyle(el).backgroundColor,
          text: getComputedStyle(el.querySelector('p')).color,
          icon: getComputedStyle(el.querySelector('svg')).color,
        };
      }, dark);
      expect(paint.ground, 'the box paints its own opaque ground').toMatch(/^rgb\(/);
      expect(contrast(paint.text, paint.ground), `notice text, ${dark ? 'dark' : 'light'} theme`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(paint.icon, paint.ground), `notice icon, ${dark ? 'dark' : 'light'} theme`).toBeGreaterThanOrEqual(3);
    }

    // The notice changes nothing about saving: the estimate saves as before.
    await save.click();
    await expect(sheet).toHaveCount(0);
    expect(seen.meals).toHaveLength(1);
    expect(seen.meals[0]).toMatchObject({ meal_name: 'Chicken salad', calories: 420 });
  });

  test('a failed analysis shows the server\'s sentence instead of nothing', async ({ page }) => {
    const seen = await stubSupabase(page, {
      coach: () => json({ error: 'Could not analyze this photo — try a clearer shot.' }, 422),
    });
    await signIn(page, seen);
    await openNutrition(page);
    await page.getByTestId('meal-photo-input').setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await jpegWithExif(page), 'base64') });
    await expect(page.getByRole('alert').filter({ hasText: 'Could not analyze this photo' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Check the estimate' })).toHaveCount(0);
    expect(seen.coach).toHaveLength(1);
    // The photo that could not be analyzed does not stay in the bucket (final audit, n10).
    const uploadedPath = decodeURIComponent(new URL(seen.uploads[0].url).pathname.split('/object/meal-photos/')[1]);
    await expect.poll(() => seen.removed).toEqual([uploadedPath]);

    // A file that is not an image is refused on the device, and nothing is uploaded.
    await page.getByTestId('meal-photo-input').setInputFiles({ name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') });
    await expect(page.getByRole('alert').filter({ hasText: 'could not be read' })).toBeVisible();
    expect(seen.uploads).toHaveLength(1);
  });

  test('the Nutrition tab asks for a one-day meal plan and shows it with the server\'s disclaimer', async ({ page }) => {
    const plan = `### Breakfast\n- Oats with dates (~450 kcal)\n\n### Lunch\n- Chicken machboos (~650 kcal)\n\n**Total: about 1,900 kcal**\n\n*${DISCLAIMER}*`;
    const seen = await stubSupabase(page, { coach: (body) => (body.type === 'nutrition' ? json({ reply: plan, meta: { version: 1 } }) : json({}, 500)) });
    await signIn(page, seen);
    await openNutrition(page);

    await page.getByLabel('Dietary preference').selectOption('Halal');
    await page.getByLabel('Allergies or foods to avoid (optional)').fill('арахис, shellfish');
    await page.getByRole('button', { name: 'Create meal plan' }).click();
    const shown = page.getByTestId('meal-plan');
    await expect(shown).toContainText('Chicken machboos');
    await expect(shown).toContainText(DISCLAIMER);
    expect(seen.coach).toEqual([{ type: 'nutrition', mealPreference: 'Halal', allergies: 'арахис, shellfish' }]);
    // A meal plan is not rated: a rating steers the training load.
    await expect(page.getByRole('button', { name: /too hard/i })).toHaveCount(0);
  });

  test('a malformed chart in a coach answer does not take the screen down', async ({ page }) => {
    const reply = 'Here is your plan.\n\n```chart\n{"type":"bar","title":{"text":"Volume"},"data":[{"label":"Mon","value":12}]}\n```\n\nDay 1: squats.';
    const seen = await stubSupabase(page, { coach: () => json({ reply, meta: { version: 1 } }) });
    await signIn(page, seen);
    await page.goto('/coach');
    await page.getByRole('button', { name: /Generate Plan/ }).click();
    await expect(page.getByText('Day 1: squats.')).toBeVisible();
    await expect(page.getByText('Here is your plan.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Something went wrong' })).toHaveCount(0);
  });

  test('a screen that throws shows a recovery message instead of a blank page', async ({ page }) => {
    // A stats answer missing its fields makes the monthly summary throw in render.
    const seen = await stubSupabase(page, { monthly: { month: 11, year: 2026, stats: { totalWorkouts: 3 }, breakdown: {}, bestDay: null } });
    await signIn(page, seen);
    await page.goto('/monthly-summary');
    await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to start' })).toHaveAttribute('href', '/');
  });

  test('the sign-up code field takes the 8 digits the hosted project sends', async ({ page }) => {
    const seen = await stubSupabase(page);
    await page.goto('/register');
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('a-good-password-12');
    await page.getByLabel('Confirm Password').fill('a-good-password-12');
    await waitForCaptcha(page);
    await page.getByRole('button', { name: 'Create account' }).click();
    expect.soft(seen.signup, 'the signup call escaped to the real project').toBeGreaterThan(0);

    const field = page.getByLabel('Verification code');
    await expect(field).toBeVisible();
    const verify = page.getByRole('button', { name: 'Verify' });
    await field.fill('12345');
    await expect(verify).toBeDisabled();
    // Pasted with spaces, as an email client might copy it.
    await field.fill('1234 5678');
    await expect(field).toHaveValue('12345678');
    await expect(verify).toBeEnabled();
    await verify.click();
    await expect.poll(() => seen.verify.length).toBe(1);
    expect(seen.verify[0]).toMatchObject({ email: EMAIL, token: '12345678', type: 'signup' });
    // Ten digits fit; an eleventh does not.
    await field.fill('123456789012');
    await expect(field).toHaveValue('1234567890');
  });
});
