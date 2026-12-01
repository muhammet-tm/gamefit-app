# Measurement scripts

The scripts behind the performance and accessibility rows of the book chapter
(Table 2), moved into the repository on 29 November 2026 so that a reviewer can
re-run them against a commit. They were first run from the chapter's working
folder against the release `520dea2`. What each one measures is unchanged; what
changed in the move is listed under each script.

None of them needs a key. Credentials, where a script can use them, come from
environment variables only, are never printed, and are never written to a file.

## first-load.mjs: first-load JavaScript, raw and gzip

```bash
npm ci
npm run build
node scripts/measure/first-load.mjs dist
```

Prints JSON: the entry script, its `modulepreload` links and the stylesheet
named in `dist/index.html`, each raw and gzip, plus totals for `dist/assets`.
`first_load_js` is the figure the chapter reports.

gzip is Node's `zlib` at level 9, and the output says which Node version ran
it. The number depends on the compressor: for `520dea2`, Node's zlib gave
240,700 bytes, Python's zlib at level 9 about 240.2 kB, and Vite's own build
report about 241.2 kB. Quote the compressor with the number.

The build needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` only to start
in a browser, not to be measured. Their values are inlined into the bundle,
so the output does change with them, by a few dozen bytes. The chapter's
figure, 778,415 bytes raw and 241,821 gzip in 4 files (Node 24 zlib, level
9, release `e29820c` and `main` at `1ed6928`), is from a build with no `VITE_`
values set at all. Real values change it slightly: the final audit of 1
December 2026 measured 778,325 raw and 241,791 gzip with dummy values, and the
deployed bundle carries the real ones. To reproduce the chapter's figure, build
in a shell and checkout without any `VITE_` variable or `.env` file. Later
commits change the figure too, so quote the commit with the number: the
`npm audit fix` of 1 December 2026 (a react-router patch release, `ebdded8`)
moved it to 779,829 raw and 242,329 gzip.

Moved from `measure_firstload.mjs`; it now defaults to `dist` and says which
compressor it used.

## lighthouse.mjs: Lighthouse on the signed-out routes

```bash
npm run build
npm run preview -- --port 4317 --strictPort          # leave running
node scripts/measure/lighthouse.mjs lighthouse-out    # in a second terminal
```

Runs Lighthouse 13.6.0 (`npx -y lighthouse@13.6.0`, fetched on first use) with
its default configuration (mobile form factor, simulated throttling), five
times per route, interleaved over `/`, `/login`, `/register`, `/privacy` and a
missing page. Each report is saved as JSON with its screenshots removed, and
`run.log` records every run. The chapter reports the median Performance score
per route. Set `CHROME_PATH` to choose the browser and `RUNS` to change the
number of runs.

Moved from `run_lighthouse.sh` and `strip_lhr.cjs`; the folder and Chrome path
of the authors' machine were removed, and the two became one Node script that
also runs on Windows.

## axe-scan.cjs: axe-core in both colour schemes

```bash
npm install --no-save axe-core@4.14.1
npm run build && npm run preview -- --port 4317 --strictPort   # leave running
node scripts/measure/axe-scan.cjs http://localhost:4317 axe-out node_modules/axe-core/axe.min.js
```

Scans each screen with axe-core at 390 x 844 (device scale 3, touch), in the
light and the dark scheme, through Playwright and an installed Google Chrome
(`MEASURE_CHROME_CHANNEL=chromium` uses Playwright's own browser instead).
Writes one JSON file per screen and theme plus `axe_run.json`.

Without an account it scans the signed-out screens (`/login`, `/register`,
`/privacy`, `/terms`, a missing page). With `E2E_EMAIL` and `E2E_PASSWORD` set
to the QA account, and `VITE_SUPABASE_URL` set to the backend the build uses,
it signs in once through the app's own form and scans the signed-in screens
too. A network guard lets only reads, the sign-in call and three read-only
leaderboard functions reach that backend, answers `record_app_open` locally,
and aborts everything else, so a scan writes nothing. Every output is scrubbed
of the credentials and of player names before it is written.

Moved from `axe_scan.cjs`; the credentials are now read from the environment
instead of from an env file named on the command line, the repository root is
found from the script's own location, and a run without credentials scans the
signed-out screens instead of stopping. `with_public_env.cjs`, which copied
two values out of an env file into the environment, is not needed any more
and was left out.

Besides `axe_<screen>_<theme>.json`, every scan now writes
`<screen>_<theme>/summary.json`: the counts and the violated and incomplete
rules with their node counts.

### Screens added for the release candidate (30 November 2026)

The chapter's 14 views (and the fixture board) are scanned first, exactly as
before; `AXE_ONLY_CHAPTER_VIEWS=1` stops there. After them come the screens
that run did not reach: Forgot password and Delete account (signed out); the
Coach Chat tab before and after one answer; the Nutrition tab, its Add Meal
sheet with its meal-type picker, and the Premium sheet; the Premium page; Avatar Coach before and after
one answer; the Friends tab with an invite for you, two friends and an invite
you sent, then with a refused address and a removal awaiting confirmation,
then after an invite was sent; Monthly Summary; Marketplace; the ten
onboarding steps; the Nutrition tab of a Premium account with its one-day
meal plan and the editable meal estimate; the Premium page of a Premium
account; and the five admin tabs plus the New Reward form.

What those screens need that would write, call the coach or show another
player is answered in the browser by page routes: the profile read is fetched
for real and changed in memory (account type, requests used, role), coach-g
gets fixed text and never reaches a model, the meal-photo upload, its signed
URL and the image are answered locally, and friends, invites and one logged
meal are fictional rows named `Fixture N`. Onboarding is stepped through with
NEXT and its last step's buttons are never pressed. `get_workout_stats` and
`get_monthly_stats` joined the read-only functions the guard lets through
(both are STABLE). Everything else still meets the guard, so a scan writes
nothing.

## What was not checked in the move

`first-load.mjs` was run on this branch. `lighthouse.mjs` and `axe-scan.cjs`
were checked for syntax only: running them downloads Lighthouse and axe-core,
which the move was not allowed to do. `axe-scan.cjs` has since been run, on
the release candidate of 30 November 2026, with axe-core 4.14.1 from a local
copy (the same `axe.min.js` file as the chapter's run).
