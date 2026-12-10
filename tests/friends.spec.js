import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * The Friends tab of the leaderboard.
 *
 * The rules that matter (who can see what, and that an invite never reveals
 * whether an address is registered) live in the database and are tested
 * there: tests/unit/friends-sql.test.mjs runs the real migration in an
 * in-process Postgres. What only a browser can show is that the screen keeps
 * the same promises: one neutral sentence after every invite, nothing sent
 * for an address that is plainly wrong, and controls a screen reader can name.
 *
 * Nothing here signs in to, or writes to, the live project. The signed-in
 * tests run against a stubbed Supabase (the same approach as
 * app-open.spec.js), and the functions they call may not exist on the hosted
 * project yet.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const OWN_EMAIL = 'stub-user@example.test';
const NEUTRAL = 'If that email belongs to a GameFit account, they will see your invite.';

// Shaped like a real access token so the client accepts it. Signed with
// nothing: no server ever sees it, because every request is intercepted.
function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: OWN_EMAIL,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  return {
    access_token: [
      b64({ alg: 'HS256', typ: 'JWT' }),
      b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now }),
      'stub-signature',
    ].join('.'),
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now + 3600,
    refresh_token: 'stub-refresh-token',
    user,
  };
}

const player = (n, name, xp) => ({
  user_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  display_name: name,
  total_xp: xp,
  current_level: 3,
  avatar_tier: 1,
  avatar_config: { version: 3, class: 'warrior', body: 'male' },
  equipped_kit: {},
});

/**
 * A stand-in for the database functions, holding just enough state to answer
 * the way the real ones do. `seen` records every write the page attempted.
 */
async function stubSupabase(page, start = {}) {
  const session = fakeSession();
  const me = { ...player(0xaa, 'Stub U.', 400), user_id: USER_ID };
  const state = {
    friends: start.friends ?? [],
    incoming: start.incoming ?? [],
    outgoing: start.outgoing ?? [],
    inviteError: start.inviteError ?? null,
  };
  const seen = { token: 0, board: 0, invite: [], respond: [], cancel: [], remove: [] };
  let nextId = 1;
  const json = (body, status = 200) => ({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  const ranked = (rows) =>
    [...rows].sort((a, b) => b.total_xp - a.total_xp).map((r, i) => ({ ...r, rank: i + 1 }));

  // Registered first, so it only catches what the specific routes below miss.
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));

  await page.route(/\/auth\/v1\/token/, (route) => {
    seen.token += 1;
    return route.fulfill(json(session));
  });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/profiles/, (route) =>
    route.fulfill(
      json({
        id: USER_ID,
        email: OWN_EMAIL,
        first_name: 'Stub',
        last_name: 'User',
        onboarding_complete: true,
        role: 'user',
        account_type: 'regular',
        total_xp: 400,
        current_level: 3,
        total_coins_earned: 0,
        total_coins_spent: 0,
        current_streak: 0,
        best_streak: 0,
        badges: [],
        owned_accessories: [],
        connected_apps: [],
        avatar_config: {},
        weekly_goal: 3,
        created_at: new Date().toISOString(),
      }),
    ),
  );

  await page.route(/\/rest\/v1\/rpc\/get_leaderboard/, (route) => {
    const entries = ranked([me, player(1, 'Global One', 9000), player(2, 'Global Two', 8000)]);
    return route.fulfill(json({ entries, me: entries.find((e) => e.user_id === USER_ID), total_players: 3 }));
  });
  await page.route(/\/rest\/v1\/rpc\/get_friends_leaderboard/, (route) => {
    seen.board += 1;
    const entries = ranked([me, ...state.friends]);
    return route.fulfill(
      json({ entries, me: entries.find((e) => e.user_id === USER_ID), total_players: entries.length }),
    );
  });
  await page.route(/\/rest\/v1\/rpc\/get_friend_invites/, (route) =>
    route.fulfill(json({ incoming: state.incoming, outgoing: state.outgoing })),
  );
  await page.route(/\/rest\/v1\/rpc\/invite_friend/, (route) => {
    const { p_email: email } = route.request().postDataJSON();
    seen.invite.push(email);
    if (state.inviteError) {
      // The shape PostgREST gives a raised exception.
      return route.fulfill(json({ code: 'P0001', details: null, hint: null, message: state.inviteError }, 400));
    }
    // The real function stores a row and answers the same way for every
    // address. Whether anyone will ever see the invite is not in the answer.
    if (!state.outgoing.some((o) => o.email === email)) {
      state.outgoing = [
        { id: `invite-${nextId++}`, email, created_at: new Date().toISOString() },
        ...state.outgoing,
      ];
    }
    return route.fulfill(json({ ok: true }));
  });
  await page.route(/\/rest\/v1\/rpc\/respond_to_friend_invite/, (route) => {
    const body = route.request().postDataJSON();
    seen.respond.push(body);
    const invite = state.incoming.find((i) => i.id === body.p_invite_id);
    state.incoming = state.incoming.filter((i) => i.id !== body.p_invite_id);
    if (invite && body.p_accept) state.friends = [...state.friends, invite.becomes];
    return route.fulfill(json({ ok: true }));
  });
  await page.route(/\/rest\/v1\/rpc\/cancel_friend_invite/, (route) => {
    const body = route.request().postDataJSON();
    seen.cancel.push(body);
    state.outgoing = state.outgoing.filter((o) => o.id !== body.p_invite_id);
    return route.fulfill(json({ ok: true }));
  });
  await page.route(/\/rest\/v1\/rpc\/remove_friend/, (route) => {
    const body = route.request().postDataJSON();
    seen.remove.push(body);
    state.friends = state.friends.filter((f) => f.user_id !== body.p_friend_id);
    return route.fulfill(json({ ok: true }));
  });

  return seen;
}

/** Sign in through the real form against the stub, then open the Friends tab. */
async function openFriendsTab(page, seen) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email address' }).fill(OWN_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
  await waitForCaptcha(page);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  // If interception ever silently stops working, fail here instead of
  // letting the rest of the test talk to the production project.
  expect(seen.token, 'the sign-in call escaped to the real Supabase project').toBeGreaterThan(0);

  await page.goto('/leaderboard');
  await page.getByRole('tab', { name: 'Friends' }).click();
  await expect(page.getByRole('tab', { name: 'Friends' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => seen.board, { timeout: 15_000 }).toBeGreaterThan(0);
}

const emailField = (page) => page.getByRole('textbox', { name: "Friend's email address" });
const sendButton = (page) => page.getByRole('button', { name: 'Send invite' });

// ------------------------------------------------------- stored session only
// Both browsers. Since 11 December 2026 the leaderboard needs a session (a
// signed-out visitor is sent to /login), so these tests put a session in the
// browser's storage instead of signing in, which WebKit could not stub. The
// page shell is enough to check the controls. Nothing valid is ever
// submitted, so no invite call is made, stubbed or not.

test.describe('leaderboard tabs', () => {
  test.beforeEach(async ({ page }) => {
    // The page asks for both boards as it opens; there is no reason to ask
    // the real project. (In WebKit these routes do not intercept, and the
    // project refuses the stub token, as it refused the anonymous calls
    // before.)
    const session = fakeSession();
    const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
    await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
    // A finished profile, so the app does not send the stub user to onboarding.
    await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
      id: USER_ID, email: OWN_EMAIL, first_name: 'Stub', last_name: 'User', onboarding_complete: true,
      role: 'user', account_type: 'regular', total_xp: 0, current_level: 1, badges: [], owned_accessories: [],
      connected_apps: [], weekly_goal: 3,
      avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
    })));
    await page.route(/\/rest\/v1\/rpc\//, (route) => route.abort('failed'));
    // Whatever the project's storage key is (sb-<ref>-auth-token), answer it
    // with the stub session until the client writes one of its own.
    await page.addInitScript((stored) => {
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function getItem(key) {
        const own = read.call(this, key);
        return own === null && /^sb-[a-z0-9]+-auth-token$/.test(String(key)) ? stored : own;
      };
    }, JSON.stringify(session));
  });

  test('Global and Friends are a real tablist, and arrow keys move between them', async ({ page }) => {
    await page.goto('/leaderboard');
    const tablist = page.getByRole('tablist', { name: 'Leaderboard' });
    await expect(tablist).toBeVisible();
    const global = tablist.getByRole('tab', { name: 'Global' });
    const friends = tablist.getByRole('tab', { name: 'Friends' });
    await expect(global).toHaveAttribute('aria-selected', 'true');
    await expect(friends).toHaveAttribute('aria-selected', 'false');

    // The selected tab names the panel it controls.
    const panel = page.getByRole('tabpanel');
    await expect(panel).toHaveAttribute('aria-labelledby', 'leaderboard-tab-global');

    await global.focus();
    await page.keyboard.press('ArrowRight');
    await expect(friends).toHaveAttribute('aria-selected', 'true');
    await expect(friends).toBeFocused();
    await expect(panel).toHaveAttribute('aria-labelledby', 'leaderboard-tab-friends');
    await expect(emailField(page)).toBeVisible();

    await page.keyboard.press('ArrowLeft');
    await expect(global).toHaveAttribute('aria-selected', 'true');
    await expect(emailField(page)).toHaveCount(0);
  });

  test('the period is a pair of toggle buttons that applies to either tab', async ({ page }) => {
    await page.goto('/leaderboard');
    const period = page.getByRole('group', { name: 'Time period' });
    await expect(period.getByRole('button', { name: 'All-Time' })).toHaveAttribute('aria-pressed', 'true');
    await period.getByRole('button', { name: 'This Week' }).click();
    await expect(period.getByRole('button', { name: 'This Week' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('tab', { name: 'Friends' }).click();
    await expect(period.getByRole('button', { name: 'This Week' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('an address that is plainly wrong is refused on the page and never sent', async ({ page }) => {
    const inviteCalls = [];
    page.on('request', (req) => {
      if (req.url().includes('/rpc/invite_friend')) inviteCalls.push(req.url());
    });

    await page.goto('/leaderboard');
    await page.getByRole('tab', { name: 'Friends' }).click();

    // Signed out, the lists cannot load and say so in an alert of their own,
    // so the form's message is picked out by its wording.
    const fieldError = page.getByRole('alert').filter({ hasText: /^Enter / });

    await sendButton(page).click();
    await expect(fieldError).toHaveText("Enter your friend's email address");

    for (const bad of ['not-an-email', 'two@@example.test', 'no-dot@example', 'spa ce@example.test']) {
      await emailField(page).fill(bad);
      await sendButton(page).click();
      await expect(fieldError).toHaveText('Enter a valid email address, like name@example.com');
      await expect(emailField(page)).toHaveAttribute('aria-invalid', 'true');
    }
    await expect(page.getByText(NEUTRAL)).toHaveCount(0);
    expect(inviteCalls, 'a malformed address reached the server').toEqual([]);
  });
});

// ------------------------------------------------------------------ signed in

test.describe('friends tab, signed in against a stubbed backend', () => {
  // WebKit does not honour these cross-origin stubs (see the OTP test in
  // journeys.spec.js, where that was verified), so the calls would escape to
  // the real project. Chromium only, and the stubs are asserted to have fired.
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'Playwright does not intercept cross-origin Supabase calls in WebKit',
  );

  test('with no friends it explains what to do instead of showing an empty board', async ({ page }) => {
    const seen = await stubSupabase(page);
    await openFriendsTab(page, seen);

    await expect(page.getByRole('heading', { name: 'No friends here yet' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invite a friend' })).toBeVisible();
    await expect(emailField(page)).toBeVisible();
    // Nothing to manage yet, so those sections are absent, not empty.
    await expect(page.getByRole('region', { name: 'Your friends' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Invites you sent' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Invites for you' })).toHaveCount(0);
  });

  test('every invite gets the same neutral sentence, whoever it was for', async ({ page }) => {
    const seen = await stubSupabase(page);
    await openFriendsTab(page, seen);

    // Typed with capitals and spaces; sent trimmed and lowercased.
    await emailField(page).fill('  Someone.Registered@Example.TEST ');
    await sendButton(page).click();
    await expect(page.getByText(NEUTRAL)).toBeVisible();
    await expect(emailField(page)).toHaveValue('');

    await emailField(page).fill('nobody-at-all@example.test');
    // Typing again clears the old confirmation, so the next one is a new event.
    await expect(page.getByText(NEUTRAL)).toHaveCount(0);
    await sendButton(page).click();
    await expect(page.getByText(NEUTRAL)).toBeVisible();

    expect(seen.invite).toEqual(['someone.registered@example.test', 'nobody-at-all@example.test']);

    // Both sit in the same list, in the same words. There is no "sent",
    // "delivered" or "not found" anywhere on the page.
    const sentList = page.getByRole('region', { name: 'Invites you sent' });
    await expect(sentList.getByRole('listitem')).toHaveCount(2);
    for (const item of await sentList.getByRole('listitem').all()) {
      await expect(item).toContainText('Waiting');
    }
    const body = await page.locator('body').innerText();
    expect(body).not.toMatch(/delivered|not found|no account|not registered|does not exist|unknown/i);
  });

  test("the player's own address is caught on the page and not sent", async ({ page }) => {
    const seen = await stubSupabase(page);
    await openFriendsTab(page, seen);

    await emailField(page).fill(OWN_EMAIL.toUpperCase());
    await sendButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('That is your own email address.');
    expect(seen.invite).toEqual([]);
  });

  test("the database's limits are worded for a person", async ({ page }) => {
    const seen = await stubSupabase(page, { inviteError: 'daily invite limit reached' });
    await openFriendsTab(page, seen);

    await emailField(page).fill('friend@example.test');
    await sendButton(page).click();
    await expect(page.getByRole('alert')).toHaveText(
      'You have used all 20 invites for today. Try again tomorrow.',
    );
    await expect(page.getByText(NEUTRAL)).toHaveCount(0);
    // The address stays in the field so it can be sent tomorrow.
    await expect(emailField(page)).toHaveValue('friend@example.test');
    expect(seen.invite).toEqual(['friend@example.test']);
  });

  test('accepting an invite puts that person on the board; declining does not', async ({ page }) => {
    const seen = await stubSupabase(page, {
      incoming: [
        { id: 'in-1', display_name: 'Bilal R.', created_at: new Date().toISOString(), becomes: player(2, 'Bilal R.', 950) },
        { id: 'in-2', display_name: 'Chen W.', created_at: new Date().toISOString(), becomes: player(3, 'Chen W.', 120) },
      ],
    });
    await openFriendsTab(page, seen);

    const waiting = page.getByRole('region', { name: 'Invites for you' });
    await expect(waiting.getByRole('listitem')).toHaveCount(2);
    // Before answering, the board holds nobody but the player.
    await expect(page.getByRole('heading', { name: 'No friends here yet' })).toBeVisible();

    await page.getByRole('button', { name: 'Decline the invite from Chen W.' }).click();
    await expect(waiting.getByRole('listitem')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'No friends here yet' })).toBeVisible();

    await page.getByRole('button', { name: 'Accept the invite from Bilal R.' }).click();
    await expect(waiting).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'No friends here yet' })).toHaveCount(0);
    const friendsList = page.getByRole('region', { name: 'Your friends' });
    await expect(friendsList.getByRole('listitem')).toHaveCount(1);
    await expect(friendsList).toContainText('Bilal R.');
    await expect(friendsList).not.toContainText('Chen W.');

    expect(seen.respond).toEqual([
      { p_invite_id: 'in-2', p_accept: false },
      { p_invite_id: 'in-1', p_accept: true },
    ]);
    // Nothing on the Friends tab is anyone's email address.
    expect(await page.getByRole('tabpanel').innerText()).not.toContain('@');
  });

  test('an invite can be cancelled, and a friend removed only after confirming', async ({ page }) => {
    const friend = player(2, 'Bilal R.', 950);
    const seen = await stubSupabase(page, {
      friends: [friend],
      outgoing: [{ id: 'out-1', email: 'pending@example.test', created_at: new Date().toISOString() }],
    });
    await openFriendsTab(page, seen);

    await page.getByRole('button', { name: 'Cancel the invite to pending@example.test' }).click();
    await expect(page.getByRole('region', { name: 'Invites you sent' })).toHaveCount(0);
    expect(seen.cancel).toEqual([{ p_invite_id: 'out-1' }]);

    const friendsList = page.getByRole('region', { name: 'Your friends' });
    await page.getByRole('button', { name: 'Remove Bilal R. from your friends', exact: true }).click();
    await expect(friendsList).toContainText('Remove Bilal R.?');
    expect(seen.remove, 'the first tap only asks').toEqual([]);

    await page.getByRole('button', { name: 'Keep Bilal R. as a friend' }).click();
    await expect(friendsList).not.toContainText('Remove Bilal R.?');
    expect(seen.remove).toEqual([]);

    await page.getByRole('button', { name: 'Remove Bilal R. from your friends', exact: true }).click();
    await page.getByRole('button', { name: 'Yes, remove Bilal R. from your friends' }).click();
    await expect(friendsList).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'No friends here yet' })).toBeVisible();
    expect(seen.remove).toEqual([{ p_friend_id: friend.user_id }]);
  });
});
