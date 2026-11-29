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
in a browser; for this measurement any value works, and the output does not
change with them.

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

## What was not checked in the move

`first-load.mjs` was run on this branch. `lighthouse.mjs` and `axe-scan.cjs`
were checked for syntax only: running them downloads Lighthouse and axe-core,
which the move was not allowed to do.
