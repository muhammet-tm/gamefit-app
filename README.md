<p align="center">
  <img src="docs/images/hero.png" alt="GameFit: your workouts, leveled up" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=white" alt="React 18">
  <img src="https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white" alt="Vite">
  <img src="https://img.shields.io/badge/Supabase-Postgres%20%2B%20Edge-3ECF8E?logo=supabase&logoColor=white" alt="Supabase">
  <img src="https://img.shields.io/badge/Stripe-Subscriptions-635BFF?logo=stripe&logoColor=white" alt="Stripe">
  <img src="https://img.shields.io/badge/Claude-Haiku-D97757?logo=anthropic&logoColor=white" alt="Claude">
  <img src="https://img.shields.io/badge/Capacitor-iOS%20%2B%20Android-119EFF?logo=capacitor&logoColor=white" alt="Capacitor">
</p>

<p align="center">
  <a href="https://gamefit-app.vercel.app"><b>Live app</b></a> 
  <!-- <a href="docs/STORE_SUBMISSION.md">Store submission guide</a> ·
  <a href="LAUNCH_CHECKLIST.md">Launch checklist</a> -->
</p>

---

GameFit turns training into a game. You log a workout, the server works out
what it was worth, and you get XP, coins and a streak back. Enough of those and
you climb from Beginner to Elite, your athlete earns the elite kit, the coins buy
real gear in the Kit Bag, and Coach Gus, the husky who coaches you, gives advice
shaped by your actual training history rather than generic tips.

The interesting engineering problem here isn't the game layer. It's that a
fitness game is trivially cheatable if the browser is allowed to decide how much
XP you earned. Everything below follows from refusing to let it.

## Screens

| Dashboard | Coach Gus | Personal records | Athlete |
|:---:|:---:|:---:|:---:|
| <img src="docs/images/screens/dashboard.png" width="190" alt="Dashboard with rank, XP, streak and a line from the coach"> | <img src="docs/images/screens/coach.png" width="190" alt="AI coach answering with a formatted table"> | <img src="docs/images/screens/records.png" width="190" alt="Personal records table"> | <img src="docs/images/screens/avatar.png" width="190" alt="The player's athlete with rank and XP progress"> |
| Rank, streak, weekly goal, and today's line from the coach | Answers render as real tables and charts | Best lift per exercise, with PR badges | Ten preset athletes, four pictures each |

## What it does

**Progression.** Five ranks (Beginner, Novice, Intermediate, Advanced, and
Elite), with Roman-numeral sub-ranks below Elite. Daily streaks on an
Asia/Dubai day boundary, a monthly streak calendar, badges, and a 14-day XP
chart.

**Athletes.** You train as one of ten preset athletes across five disciplines
(Lifter, Runner, Fighter, Gymnast, and Yogi), aged 22 to 52 and covering six
skin tones. Each has four 2D pictures: relaxed, celebrating, elite kit (shown from
the Elite rank) and a rest-day look once the weekly target is met.

**Kit Bag.** Coins buy real sports gear in three slots: a floor item beside the
athlete, a wearable item fitted from anchors measured on all 40 pictures, and a
finish effect that plays when a workout ends. Purchases and equips go through
one `kit_bag()` Postgres function; the client never sets what a player owns.

**Coach Gus.** A husky drawn as an animated SVG rig with 20 poses, who greets
you at sign-in, walks you through onboarding, and talks in the chat. Behind it,
Claude Haiku, called only from an Edge Function so the API key
never reaches a browser. Prompts carry your profile, get sanitised against
injection, drop into a conservative mode for under-18 users, and are capped at
10 requests a month on the free tier, counted in Postgres, not in localStorage.

**Personal records.** Self-reported best weight × reps per lift, with dates and
PR badges. These award badges but deliberately no XP or coins: an unverifiable
number should never move the leaderboard.

**Payments.** Stripe subscriptions in AED, with prices discovered from the
Stripe API at runtime instead of hardcoded IDs. The webhook is signature-verified
and self-heals on `invoice.paid`.

## Keeping the economy honest

The original build computed XP in React and wrote the result to the database.
Anyone with devtools could award themselves a level. The rewrite moved every
reward decision into `SECURITY DEFINER` Postgres functions and then revoked the
client's ability to write those columns at all.

```mermaid
sequenceDiagram
    participant C as Browser
    participant R as log_workout RPC
    participant DB as Postgres
    C->>R: exercise, duration, intensity
    Note over R: validates input, caps daily volume
    R->>DB: compute XP, coins, streak, badges
    Note over DB: direct writes to these columns are revoked
    DB-->>R: authoritative totals
    R-->>C: new XP, level, streak, badges
    Note over C: UI reconciles to the server's answer
```

Concretely: `revoke update on profiles from authenticated`, then `grant update`
on just the columns a user may legitimately edit — name, age, height, weight,
goal, avatar config and so on. XP, coins, streaks, badges, premium status and
role aren't among them. Strava tokens live in a separate table with no policies
and no grants at all, so PostgREST cannot reach them with any user key.

That is tested in the repository, against the real migration files, in an
in-process Postgres (PGlite): `tests/unit/economy-sql.test.mjs` runs every
migration, then asserts the exact XP and coin arithmetic, the streak bonuses,
the level-up bonus, the two daily caps, a "permission denied" on every
protected profile column for a signed-in user, own-row reads on every user
table, and the AI credit cap. It is part of `npm run test:unit`, so a
migration that re-grants a column or changes the arithmetic fails CI. In
August 2026 the same properties were also checked once by hand against
production with a test account; that check is recorded in
`docs/SECURITY_AUDIT_2026-08-25.md` and has no script.

## Architecture

```mermaid
flowchart TB
    subgraph client [Client]
        W["Vite + React 18 PWA"]
        N["Capacitor shells: iOS, Android"]
    end
    subgraph vercel [Vercel]
        H["Static hosting, SPA rewrites"]
    end
    subgraph supabase [Supabase]
        A["Auth: email + Google OAuth"]
        P[("Postgres: RLS + column grants")]
        F["Edge Functions (Deno)"]
        S["Storage: meal photos"]
    end
    subgraph external [External]
        ST[Stripe]
        AN[Anthropic]
        SV[Strava]
    end

    W --> H
    N --> W
    W --> A
    W -->|RPC| P
    W --> F
    F --> P
    F --> ST
    F --> AN
    F --> SV
    ST -.webhook.-> F
    W --> S
```

Edge Functions: `coach-g`, `create-checkout`, `stripe-webhook`, `strava-auth`,
`delete-account`. Server secrets live in the Supabase dashboard and are never
committed — see `.env.example` for the boundary between browser-safe and
server-only values.

## Tech

| Layer | Choice |
|---|---|
| Frontend | Vite, React 18, Tailwind, Radix/shadcn, framer-motion, recharts |
| Backend | Supabase Postgres with RLS and column-level grants |
| Server logic | Postgres RPCs (`SECURITY DEFINER`) + Deno Edge Functions |
| Auth | Supabase Auth, email and Google OAuth (system browser on native) |
| Payments | Stripe subscriptions, signature-verified webhook |
| AI | Claude Haiku, server-side only |
| Native | Capacitor 7 |
| Analytics | PostHog and Sentry, both inert until keys are set |
| Hosting | Vercel, auto-deploy from `main` |

## Layout

```
src/
  components/avatar/     athlete cast, Kit Bag catalog and placement anchors
  components/brand/      logo, wordmark, and the Coach Gus pup rig
  components/gamefit/    app-specific UI (rank emblem, streak calendar, records…)
  components/ui/         Radix/shadcn primitives
  lib/                   GameFitContext, ranks, badges, validation, analytics
  pages/                 one file per route
supabase/
  migrations/            schema, RLS, column grants, economy RPCs
  functions/             Deno Edge Functions
scripts/                 build-time and art-review tooling
docs/                    store submission guide, setup notes, images
android/  ios/           Capacitor native shells
```

## Reproducing the checks

Everything below runs from a fresh clone with no account, no key and no
network call to GameFit's Supabase project or to Anthropic. Node 22 is the
version CI uses (`.nvmrc`, and `engines` in `package.json`).

```bash
npm ci
npm run lint
npm run check:emoji && npm run check:avatar && npm run check:validation
npm run test:unit        # Node test runner; the SQL tests run every migration in PGlite
npm run check:kitbag-sql
npm run test:eval        # the coach evaluation harness, no model calls
npm run build
npm audit
```

The end-to-end suite needs two build-time values only because
`src/api/supabase.js` creates the client when it loads. Any unreachable
address works, and nothing is sent anywhere:

```bash
VITE_SUPABASE_URL=http://127.0.0.1:9 VITE_SUPABASE_ANON_KEY=dummy npx playwright test
```

What to expect with that dummy backend: the signed-out tests pass in both
browsers, the signed-in tests that run against a stubbed Supabase pass in
Chromium and are skipped in WebKit (which does not apply the stubs to
cross-origin calls), and `tests/authed.spec.js` skips because it needs a real
QA account (`E2E_EMAIL`, `E2E_PASSWORD`). On PowerShell, set the two values
with `$env:VITE_SUPABASE_URL = 'http://127.0.0.1:9'` first. `npx playwright
install chromium webkit` fetches the browsers the pinned Playwright expects.

The measurements behind the book chapter's performance and accessibility rows
(first-load size, Lighthouse, axe-core) are scripts in `scripts/measure/`; its
README says how to run each one. The paid coach evaluations are described in
`eval/README.md`.

## Status

The web app is live on Vercel and functional end to end: accounts, onboarding,
workout logging, the full economy, AI coaching, Stripe checkout, and account
deletion. Native shells build from the same codebase and follow the reader-app
pattern — subscriptions are sold on the web only, which keeps the apps within
Apple's and Google's rules on digital goods.

Not done yet, and worth being straight about:

- Neither app has been submitted to a store. `docs/STORE_SUBMISSION.md` has the
  full checklist.
- `/privacy` and `/terms` are drafts and marked as such in the app. They have
  not been reviewed by a lawyer.
- QA has been automated (Playwright plus direct API tests) but the app has not
  had a full pass on physical devices.
- The marketplace screen is a placeholder. The friends leaderboard has no
  block list and sends no notification when an invite arrives.

`CLAUDE.md` carries the current engineering context and the reasoning behind the
decisions above.
