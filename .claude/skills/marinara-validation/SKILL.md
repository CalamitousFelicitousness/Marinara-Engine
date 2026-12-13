---
name: marinara-validation
description: How to validate a change in the Marinara-Engine repo — which lane to run (pnpm check, a regression lane, or the Playwright smoke suite), how to run the smoke suite so it actually completes, which e2e specs already fail on a clean tree, and the tooling traps that silently produce false passes. Use this skill whenever you are about to run pnpm check, pnpm regression, pnpm smoke:ui, or any test in this repo; whenever a validation run fails or times out and you are deciding whether your change caused it; and whenever you are scripting edits to tracked files, editing the localization catalog, or stashing work. Consult it before concluding that a run passed or that a failure is yours.
---

# Validating changes in Marinara-Engine

This repo's validation is cheap to run and easy to misread. Several failure
modes here produce a **green result that is wrong**, or a red result that has
nothing to do with your change. This skill exists so those are recognized on
sight instead of rediscovered.

This skill is only about proving a change works.

## Pick the lane that matches the change

| Change touches                                    | Run                                                  | Cost        |
| ------------------------------------------------- | ---------------------------------------------------- | ----------- |
| Anything at all (baseline)                        | `pnpm check`                                         | ~2 min      |
| Prompt assembly, lorebook, macros, author's notes | `pnpm regression:prompt`                             | ~1 min      |
| Server behavior, one script                       | `node ./scripts/run-regressions.mjs --filter <path>` | seconds     |
| A new module you wrote                            | a new `scripts/regressions/**/*.regression.ts`       | seconds     |
| Chat UI shell, panels, popovers                   | the two relevant e2e specs (see below)               | ~1 min      |
| Broad refactor across surfaces                    | full `pnpm smoke:ui`                                 | **~1 hour** |

`pnpm check` runs stale-client cleanup, the Impeccable guard, the fork's
`dev-ports:check` guard, localization checks, the Prettier format check, lint, typecheck, and the production build. It does **not** run regressions, and it does not
execute your code — it only proves it compiles and the guards hold.

That distinction matters. A green `pnpm check` says nothing about whether a
function you added actually returns the right thing, or whether a route is
mounted. Add a regression script for behavior, and lean on the e2e specs for
wiring.

### Regressions are the test suite

There is no Vitest or Jest. Tests are ~139 standalone `tsx` and `mjs` scripts
under `scripts/regressions/` that assert with `node:assert/strict` and print
`<name> regression passed.` Related lanes sit in subdirectories: `launcher/`,
`mari/`, `noodle/`, `professor-mari/`.

```bash
pnpm build:shared   # required when the script imports packages/shared/dist
node ./scripts/run-regressions.mjs --list
node ./scripts/run-regressions.mjs --filter scripts/regressions/<name>.regression.ts
```

`scripts/run-regressions.mjs` discovers every `*.regression.{ts,mjs,js}` under
`scripts/regressions/` recursively, so a new script needs no registration in
`package.json` to run in CI. Each file gets a fixed 30-second budget — a slower
test fails on time, not on its assertion.

`--filter` is one substring matched against the repo-relative path and throws
when nothing matches, so pass a full path: a moved file then fails loudly
instead of silently running nothing. The runner consumes a bare `--` itself, so
the pnpm separator trap below does not apply to it.

Delete any `.test.ts` file you created for local proof — the repo does not keep
them.

## Running the Playwright smoke suite

`pnpm smoke:ui` is now `--project=desktop-chromium --grep @smoke`, so naming
an untagged spec file through it ends in `No tests found`. Run untagged specs
with the local binary:
`./node_modules/.bin/playwright test -c playwright.config.ts --project=desktop-chromium --workers=1 e2e/<spec>.e2e.ts`.

### It takes about an hour, and usually you want two specs, not all of them

180 specs × 2 projects (desktop + mobile Chromium) = 360 tests, and
`fullyParallel: false` with a single spec file means they run essentially one
after another at ~10s each. Before committing an hour, ask which specs actually
cover the change and grep for those.

```bash
pnpm smoke:ui --grep "Author's Notes"        # correct
pnpm smoke:ui --project=desktop-chromium
```

**Never write `pnpm smoke:ui -- --grep "..."`.** pnpm 11 forwards the literal
`--` into the command, and Playwright reads everything after a bare `--` as
positional _file filters_ rather than options. The filter is silently ignored
and the whole suite runs — which looks like you asked for a full run, so
nothing warns you. (Scripts that parse argv themselves, `version:sync` and
`release:notes`, tolerate the separator; only Playwright breaks.)

### Browsers go stale silently

If every test fails in ~3ms with
`browserType.launch: Executable doesn't exist at ...chromium_headless_shell-<N>`,
the browser cache is behind the pinned revision. Playwright pins an exact
Chromium build per release, and browsers live in a machine-global cache
(`%LOCALAPPDATA%\ms-playwright` on Windows) outside `node_modules`, so
`pnpm install` never refreshes them.

```bash
pnpm exec playwright install chromium
```

### Playwright's own webServer may never come up — start the servers yourself

On at least one Windows machine, `pnpm smoke:ui` dies with
`Error: Timed out waiting 180000ms from config.webServer` even though the
launcher is fast. Instrumenting it showed the mobile API server healthy at
t=14s while its Vite client never started, so `scripts/dev.mjs` never got past
its readiness gate. The same launcher spawned directly reaches both stacks in
17–37s. Ruled out: slowness, piped stdout, stale browsers, the fork `.env`
patch. Suspected: how Playwright spawns the webServer through a shell.

**It did not reproduce on 2026-08-29.** Two consecutive
`pnpm smoke:ui --grep "onnection" --project=desktop-chromium` runs each brought
up both stacks and passed 10/10. `--project` does not narrow the webServer:
`playwright.config.ts` runs one `node ./e2e/start-servers.mjs` either way, and
both runs logged two `tsx watch` plus two `vite` processes, so the mobile client
that used to hang did start. Try the plain command first now. Two successes are
not a fix, so keep the procedure below for when it hangs again.

Do not re-diagnose this. Use the two-step procedure, which is reliable:

```bash
# 1. Start both stacks yourself. npm_execpath must be set, or start-servers.mjs
#    dies with `spawn pnpm ENOENT` (see Traps).
npm_execpath="C:/Program Files/nodejs/node_modules/pnpm/bin/pnpm.cjs" \
AUTO_CREATE_DEFAULT_CONNECTION=false AUTO_OPEN_BROWSER=false \
DEV_PRESERVE_SHARED_DIST=true DEV_SERVER_READY_TIMEOUT_MS=600000 \
LOG_DISABLE_REQUEST_LOGGING=true LOG_LEVEL=warn \
MARINARA_E2E_DISABLE_RATE_LIMIT=true \
PLAYWRIGHT_CLIENT_PORT=5178 PLAYWRIGHT_SERVER_PORT=7971 \
PLAYWRIGHT_MOBILE_CLIENT_PORT=5179 PLAYWRIGHT_MOBILE_SERVER_PORT=7972 \
SKIP_PWA=true VITE_HOST=127.0.0.1 VITE_OPEN_BROWSER=false \
node ./e2e/start-servers.mjs > /tmp/servers.log 2>&1 &

# 2. Wait until BOTH answer 200, then run the specs against them.
until curl -sf http://127.0.0.1:5178 >/dev/null && curl -sf http://127.0.0.1:5179 >/dev/null; do sleep 5; done
PLAYWRIGHT_SKIP_WEBSERVER=true pnpm smoke:ui --grep "<your specs>"
```

Free ports 5178/7971/5179/7972 first — the suite never reuses a dev server. Stop
the launcher when finished, and confirm the ports are released.

### Diagnosing a server that will not start

`playwright.config.ts` sets `LOG_LEVEL: "silent"` for the webServer, so a boot
failure appears as a bare timeout with no cause. To see what the server is
actually doing, boot it directly against a scratch data dir:

```bash
cd packages/server && MARINARA_ENV_FILE=/tmp/bootdata/.env DATA_DIR=/tmp/bootdata \
  FILE_STORAGE_DIR=/tmp/bootdata/storage PORT=7975 LOG_LEVEL=info \
  AUTO_OPEN_BROWSER=false AUTO_CREATE_DEFAULT_CONNECTION=false ./node_modules/.bin/tsx src/index.ts
```

**All three of `MARINARA_ENV_FILE`, `DATA_DIR` and `FILE_STORAGE_DIR` are
required.** `PORT` and `DATA_DIR` alone open the real storage: the repo `.env`
can set `FILE_STORAGE_DIR`, which the server reads before `DATA_DIR`, and a
second server on the real storage takes the running one over. The
`marinara-sandbox` skill has the launcher for a second instance on realistic data.

A healthy boot logs the storage dir, seeds, and `listening on` within a second
or two. Check that the logged `FILE_STORAGE_DIR=` is the scratch folder. This
is also the fastest way to exercise a new route end to end with `curl` before
involving a browser.

### `pnpm dev` dying instantly and silently is usually the writer lease

The storage layer allows one writer per data dir, enforced through the
`.writer-lease` lock directory (`data/storage/.writer-lease/owner.json` — a
directory, because `mkdir` is atomic; `cat` on the path fails with "Is a
directory", which is not the file being absent). If a previous dev server is
still alive when the next one starts — on Windows, Ctrl+C reliably kills the
pnpm wrapper but the `tsx` child can linger for many seconds — the new server
sees a live same-host PID and exits by design. Since the 2026-08-20 sync the
dev watcher stops instead of restart-looping (upstream 271658820), and the
process exits before the async Pino logger flushes, so the observable symptom
is exactly: `tsx watch` exits 1 with zero output, then
`Server process exited before it became ready`.

Check `netstat -ano | findstr :7870` and `tasklist | findstr node` for the
lingering process; otherwise just wait a few seconds and rerun. A lease whose
PID is dead is reclaimed automatically at next boot with a
`Reclaimed the writer lease` WARN — that line is normal, not a problem.

## Known-failing specs: do not chase these

**Regression suite measured 2026-12-13 after the upstream sync, app stopped:
2024/2109 on a full run (64 timeouts, 21 failures); 77 of 85 passed at
`--concurrency 2`.** Four failures were the merge's and are fixed. Seven of the
eight left are listed below. The eighth, `server/archive-extraction-security`,
fails only from Git Bash: its PATH finds GNU tar first, which reads `C:\...` as a
remote `host:path` (`Cannot connect to C: resolve failed`). From PowerShell `tar`
is `C:\Windows\System32\tar.exe` (bsdtar) and the lane passes. Run the suite from
PowerShell, or re-run that lane there. `group-prompt-regex` failed one assertion
under full load and passes alone.

E2E on the same day: `settings-grouping`'s `TTS search opens its existing
Connections control without changing configuration` failed once in a 24-test
run and passed three of three alone. It presses Escape right after the Voice
dialog appears, and the failure (search results gone, query kept) matches the
search box hearing that Escape before `Modal` has moved focus inside; that cause
is unconfirmed. Re-run it alone before chasing it.

**Regression suite measured 2026-12-07 after the upstream sync, app stopped:
2039/2128 on a full run; 79 of the 89 passed at `--concurrency 2`.** Two of
the rest were the merge's and are fixed (`mari/chat-app-data`,
`connection-add-adaptive`). The remaining nine are all listed here:
`sillytavern-import-fidelity`, `connection-model-discovery-errors`,
`builtin-embedding-model`, `decision-media`, `game-assets-link-hardening`,
`termux-client-build`, `multiplayer-peer-server-security`, `sandbox-secrets`
and `server/shutdown-deadline`. The last failed four runs out of four alone
(`null !== 75`), with its helper and lane byte-identical to upstream and to the
pre-merge fork, so treat it as failing here rather than flaky.

**Regression suite measured 2026-12-08 after the upstream sync, app stopped:
1919/2130 on a full run, with 195 timeouts.** At `--concurrency 3` 194 of the
195 passed; `game-assets-link-hardening` timed out as before. Of 16 failures, 8
passed alone; the other 8 are the 2026-12-03 list below, with
`server/shutdown-deadline` in place of `game-assets-link-hardening`. That lane
now failed three runs of three (`null !== 75`) with
`lib/shutdown-deadline.ts` untouched, so read it as this machine's.

**Regression suite measured 2026-12-03 after the upstream sync, app stopped:
2015/2084 on a full run; 59 of the 69 passed alone.** Eight fail alone, all
already listed below: `sillytavern-import-fidelity`,
`builtin-embedding-model`, `decision-media`, `termux-client-build`,
`sandbox-secrets`, `multiplayer-peer-server-security`,
`game-assets-link-hardening` and `connection-model-discovery-errors`.
`server/shutdown-deadline` failed once alone right after the full run
(`null !== 75`, a killed child) and passed twice more: its children race an
8 s force-exit, so re-run it before reading anything into it.

**Regression suite measured 2026-11-30 after the upstream sync, app running:
1995/2048 on a full run.** 37 timeouts passed at `--concurrency 2` except
`game-assets-link-hardening`; of 16 failures, 8 passed alone. Besides the three
in the table below and `server-signal-shutdown`, five new upstream lanes fail on
this Windows machine, identically on a clean `upstream/staging` worktree
(`55a7274a25`):

- `chat/sillytavern-import-fidelity` (`presetsWithSettings` 2, expected 1, line 235)
- `connections/builtin-embedding-model` (embedding `null`, line 143)
- `decision/decision-media` (`\hub\valen` against `/hub/valen`, line 204)
- `launcher/termux-client-build` (rolldown as x86_64 Android exits 1, line 355)
- `professor-mari/sandbox-secrets` (a real `.git` still reports, line 667)

**Regression suite measured 2026-11-18 after the upstream sync, app running:
1887/1981 on a full run; 83 of the 94 were timeouts under load and pass at
`--concurrency 2`.** Three fail on their own, each proved against clean
worktrees:

| Lane | Fails at fork tip | Fails on upstream | Cause |
| --- | --- | --- | --- |
| `multiplayer/multiplayer-peer-server-security.regression.ts` | not run | yes | `ERR_TLS_CERT_ALTNAME_INVALID`: the test certificate names `localhost`, the client dials `::1` |
| `game-assets-link-hardening.regression.ts` | yes | yes | times out on Windows after `Path escapes the allowed directory` in `assertInsideDir` |
| `connection-model-discovery-errors.regression.ts` | yes | no | the fork's: the last request after `provider.close()` gets `ECONNRESET` instead of `ECONNREFUSED` |

The last one is a fork bug, not yet traced; upstream passes it.

**Regression suite re-measured 2026-08-29 after the upstream sync, with the app
stopped: 196/197 pass. `launcher/update.regression.mjs` is the only failure, and
it is red by fork design.** A clean run has no lease failures at all; the nine
seen earlier that day were contention from a running app, not the suite. The
Playwright specs in this section are still unverified since the 2026-08-20 sync
(447 commits) and have not been re-run since. Re-confirm before trusting them;
treat an unexpected pass as good news, not a mystery.

These Playwright specs fail on a clean tree at `HEAD` with all work stashed,
deterministically, at the same durations every run:

- `Character favorite tags and stars inherit the configured accent color` (~1.0m)
- `Character Chat actions reuse mode selection and seed the chosen setup wizard` (~2.1m)
- `Professor Mari history opens a loaded chat at its newest message` (both projects,
  60s timeout each) — waits forever for the `Ask Professor Mari` button inside
  `[data-component="HomeProfessorMariChat.MariPanel"]`

All are `locator.click: Test timeout exceeded`.

`legacy browser records are cleaned while extension imports stay locked` asserts
the persisted UI-store version at `e2e/core-flows.e2e.ts:7404`, and drifts from
the store on any sync that bumps it. Upstream left it at 96 against a store of 99
after the 2026-08-29 sync; the 2026-09-05 sync moved the store to 100 and the
spec with it. When it fails, compare it against `version:` in
`packages/client/src/stores/ui.store.ts` before looking anywhere else, and note
that `roleplay-streaming.regression.ts` pins the same number.

`scripts/regressions/prompt.regression.ts` passed on 2026-08-29. It used to
fail at the Beholder system
prompt: `The input did not match the regular expression /Persona: Mari
Current
state:/u`, actual `'Return a physical-state delta as JSON.'` — the raw
`promptTemplate`, unaugmented. Confirmed identical on a clean `upstream/staging`
worktree (`9b1853da3`, its own pnpm 10.34.5 install), so it is upstream's, not
this fork's. Beholder was still landing upstream when this was recorded.

It is the first `--filter` in `pnpm regression:prompt`, and `&&` chaining means
that lane exits before reaching `prompt-attachments`, `context-fit`, or
`author-note-presets`. Run those three individually until upstream fixes it:

```bash
node ./scripts/run-regressions.mjs --filter scripts/regressions/prompt/author-note-presets.regression.ts
```

### Regression suite: 965/973, as of 2026-10-18

**Measured after the 2026-10-18 sync, app stopped.** The same eight failures as
2026-10-15: `launcher/update` by fork design, and `decision-sidecar-runtime`,
`gallery-previews`, `lorebook-images`, `server-signal-shutdown`,
`multiplayer-peer-server-security`, `mari-appearance-pack` and `zip-reader`,
which cannot pass on Windows.

### Regression suite: 935/943, as of 2026-10-15

**Measured after the 2026-10-15 sync, app stopped.** The six known failures
(`launcher/update` by fork design, the four Windows-only lanes and
`multiplayer-peer-server-security`) plus two new upstream lanes that cannot run
on Windows:

- `mari-appearance-pack.regression.mjs` hands `new URL(...).pathname`
  (`/F:/...`) to `sharp`, which reports the sprite missing.
- `zip-reader.regression.ts` runs git with `GIT_CONFIG_GLOBAL` set to
  `os.devNull`; Git for Windows cannot open `\\.\nul` and `git init` exits 128.

Two more fail only under full-suite load and pass alone:
`capability-agent-runtime` (a 5 ms deadline assertion) and
`ruleset-combat-director`, which needs about 170 s of its 180 s budget alone.
Rerun both by themselves before chasing them.

Playwright: `Roleplay users send and edit private whispers and notes in Manual
group chats` (`e2e/roleplay-commands.e2e.ts:845`) fails at line 980: a malformed
private whisper shows only `Mari used whisper command!`, never the "could not be
read" notice. Identical on a clean `upstream/staging` worktree (`c7a34b8cf`).

### Regression suite: 592/598, as of 2026-10-09

**Measured after the 2026-10-09 sync, app stopped.** Five of the six failures
are the 2026-10-05 set minus `ruleset-combat-director`, which passed inside the
budget this time: `launcher/update` by fork design and the four Windows-only
lanes. The sixth is new upstream:

- `multiplayer-peer-server-security.regression.ts` posts to its own TLS room
  listener at `::1` whenever the machine has an IPv6 loopback, and Node rejects
  the certificate with `ERR_TLS_CERT_ALTNAME_INVALID` (`Host: ::1. is not
  cert's CN: localhost`) although the certificate lists `IP:::1`. Deterministic
  alone, and identical on a clean `upstream/staging` worktree (`f17f1c1f6`).

`e2e/drawer-popout.e2e.ts:489` (`a minimized World State window stays in view
as a movable banner`) fails its saved-position check by a sub-pixel: the saved
bubble `x` is `581.5078125` against a measured `581.5`. Identical on the same
clean upstream worktree, so it is upstream's on this machine. The fork now skips
it on desktop with the other Trackers window tests (`e2e/fork-excluded-tests.ts`).

A test that ends on "Marinara hit a recoverable UI error" with
`Failed to fetch dynamically imported module` in its trace is usually not a
crash. Chromium got `net::ERR_NO_BUFFER_SPACE` loading a module from the Vite
dev server: Windows runs out of socket buffers late in a long run, or on a
`page.reload()`, which re-requests every module. Grep the trace's console events
for `ERR_NO_BUFFER_SPACE`, then re-run the test alone; on 2026-10-10 the Help
Layout test failed this way 15 minutes into a run and passed alone.

Upstream's Playwright config now has a third project, `mobile-webkit`. A run
without `--project` includes it and every WebKit test fails in milliseconds with
`Executable doesn't exist ... webkit-<N>` until the browser is installed, the
same staleness trap as Chromium below. Pass `--project=desktop-chromium` or
`--project=mobile-chromium` unless WebKit is installed.

### Regression suite: 535/541, as of 2026-10-05

**Measured 2026-10-05, app stopped.** The same six lanes as 2026-10-03 fail:
`launcher/update` by fork design, the four Windows-only lanes
(`decision-sidecar-runtime`, `gallery-previews`, `lorebook-images`,
`server-signal-shutdown`), and `ruleset-combat-director`.

`ruleset-combat-director.regression.ts` now times out every run, alone or in
the full suite. It prints its success line inside the 30 s budget, then the
process keeps running: run directly with `packages/server/node_modules/.bin/tsx`
it took 75.6 s to exit at a clean `HEAD` (`5ff7cca9f`). The assertions pass; the
exit is what is slow. Read a timeout on this lane as pre-existing, and confirm
that the success line appears in the log before the kill.

### Regression suite: 534/540, as of 2026-10-03

**Measured after the 2026-10-03 sync, app stopped.** Four of the five
2026-09-27 failures below still fail; the flaky `capability-agent-runtime`
passed. Two more, neither worth re-investigating:

- `lorebook-images.regression.ts`, Windows only and new with that sync. It
  plants a symlink in the image directory and expects the reader to refuse it;
  the guard is `open(..., O_RDONLY | O_NOFOLLOW)`, and Windows ignores
  `O_NOFOLLOW`. The fork is byte-identical to upstream on
  `services/lorebook/` and the lane.
- `ruleset-combat-director.regression.ts` timed out inside the full run. By
  2026-10-05 it times out alone too; see the section above.

`e2e/chat-insights.e2e.ts:72` (`chat search, stats and story exports work with
private content filtered`) fails at its last step: the Game-mode jump notice
shows as two identical toasts, and `getByText(...).toBeVisible()` trips strict
mode. Confirmed identical on a clean `upstream/staging` worktree (`ed542bc56`,
its own pnpm 10.34.5 install). The spec is not tagged `@smoke`, so upstream's CI
never runs it.

`termux-sharp.regression.mjs` failed on first run with
`ERR_PNPM_NO_OFFLINE_META` and is fixed: under pnpm 11 an offline install
checks every lockfile entry against the release-age policy, which needs
registry metadata. Any new lane that runs `pnpm install --offline` against a
fixture needs `minimumReleaseAge: 0` in that fixture's workspace file.

### Regression suite: 445/450, as of 2026-09-27

**Measured after the 2026-09-27 sync, app stopped: 445/450.** The lane count
rose from 288 to 450. The five failures, none worth re-investigating:

- `launcher/update.regression.mjs`, red by fork design.
- `gallery-previews.regression.ts` and `server-signal-shutdown.regression.ts`,
  Windows only, as below.
- `decision-sidecar-runtime.regression.ts`, Windows only and new with that
  sync. Its fake installed runtime is a `#!/bin/sh` script made executable with
  `chmod`, so on Windows the preflight reads the platform as `unsupported`
  before the disk check it asserts (`not_enough_disk`). The fork is
  byte-identical to upstream on `services/decision/` and the lane.
- `capability-agent-runtime.regression.ts`, the flake described below.

`advanced-memory-core.regression.ts` passes alone in about 24 s, close to the
30 s budget, and timed out once inside a full run under load. Re-run it alone
before suspecting it.

### Regression suite: three platform failures, as of 2026-09-11

**Measured after the 2026-09-11 sync (240 upstream commits), app stopped:
284/288 pass.** The lane count rose from 231 to 288. The first pass read
282/288; three of those six were the merge's to fix and are fixed, which is the
useful lesson: a lane that pins source shape fails on a restructure even when
the behavior it guards survives. `message-controls-position.regression.mjs` and
`roleplay-commands.regression.ts` both pinned pre-merge shapes, and
`restart-supervisor.regression.ts` could not boot at all.

What remains, none of it worth re-investigating:

- `launcher/update.regression.mjs`, still red by fork design.
- `server-signal-shutdown.regression.ts`, Windows only, and not fixable here.
  It calls `child.kill("SIGINT")` and waits for the server to log
  `Received SIGINT; shutting down`. Windows cannot deliver that: a probe where
  the child registers a SIGINT handler and the parent calls
  `child.kill("SIGINT")` ends with `signal=SIGINT`, `code=null`, and the
  handler never running. The wait times out because the line can never appear.
- `gallery-previews.regression.ts`, Windows only. Every assertion passes and the
  lane prints its success line; the `finally` block's `rmSync` on the temp
  fixture directory then throws `EPERM`, so some handle under
  `%TEMP%/marinara-gallery-previews-*` outlives both `app.close()` and
  `closeDB()`. The failure is the exit code, not a behavior.
- `capability-agent-runtime.regression.ts` is flaky, roughly one pass in three
  on identical runs. `withDeadline` in
  `services/capability-packages/capability-prompt-context.service.ts` calls
  `timer.unref()` on its deadline timer, and the lane's closing
  `assert.rejects(withDeadline(new Promise(() => undefined), ..., 5))` is the
  only work left pending. With no ref'd handle remaining, Node drains the loop
  and exits 13 on the unsettled top-level await before the 5ms timer fires.
  The lane and the helper are both identical to upstream and untouched by the
  sync. Re-run before looking at it.

Both Windows lanes arrived new with this sync, so neither is a regression
against anything that used to pass here. `restart-supervisor.regression.ts` and
`server-signal-shutdown.regression.ts` now wrap
`serverRequire.resolve("tsx/esm")` in `pathToFileURL`, because Node's `--import`
reads a bare `E:\...` path as the URL scheme `e:`; that patch is the fork's and
is recorded in `FORK-CHANGES.md`.

### Regression suite: one expected failure, as of 2026-09-05

**Re-measured 2026-09-05 after the sync through `00e4acbbd`: 230/231 pass, and
`launcher/update.regression.mjs` is again the only failure on its own merits.**
The lane count rose from 197 to 231 with that sync. The first pass of that run
happened with a built server up on 7870 and read 220/231; the nine extra
failures were all the writer lease, and all nine passed on a re-run once the
server stopped, which is the cheapest confirmation that a lease failure is what
it looks like. The one lane the sync genuinely broke was
`profile-import-native-marker.regression.ts`, now fixed. It asserted a rejected
promise, and
upstream's `fix: make profile and card imports resilient (#5625)` changed
`stageProfileImportAssets` to remove the offending file, record it in a new
`skipped` array, and let the rest of the profile restore. Refusal is now
asserted as absence from `assets` plus a reason in `skipped`. Anything else
reading that function's failures needs the same treatment.

**Measured 2026-08-29 after the upstream sync through `ff3415792`, app
stopped: 196/197 pass. Only `launcher/update.regression.mjs` fails on its own
merits.** The lane count rose from 190 to 197 with that sync. Every other lane
in the table below now passes,
including the four that were red at the 2026-08-21 sync:
`open-issues.regression.ts`, `prompt.regression.ts`,
`manual-agent-retry-resolution.regression.ts`, and
`agent-runtime.regression.ts`. Do not budget time for them, and do not report
them as pre-existing without re-running.

| Spec                                          | Status                                                            |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `launcher/update.regression.mjs`              | red by fork design, permanent, see below                          |
| `launcher/format-guard.regression.mjs`        | fixed 2026-08-21, was the fork's own bug, see below               |
| `open-issues.regression.ts`                   | green since upstream settled its LoRA assertion                   |
| `prompt.regression.ts`                        | green since upstream finished landing Beholder                    |
| `manual-agent-retry-resolution.regression.ts` | green                                                             |
| `agent-runtime.regression.ts`                 | green                                                             |

**The other nine failures in that run were the writer lease, not the code.**
About 38 lanes open the real `packages/server/data/storage` rather than a temp
dir, so a running dev server or launcher makes them fail at `getDB()` with
`StorageWriterLeaseError: Another Marinara Engine process (PID ..., host ...)`,
before a single assertion runs. The failing set therefore depends on what is
running, not on the change under test. Read the stack: a lease error names the
PID and stops inside `file-backed-store.ts`, so it is never yours. Either stop
the app before a full run, or run the lanes your change touches and say which
ones the lease blocked.

**`launcher/format-guard.regression.mjs` was this fork's bug, now fixed.**
`SHARDED_TABLES` in `scripts/protect-launcher-data.mjs` is a hand-maintained
copy of `FILE_BACKED_TABLES` in `db/file-backed-store.ts`, and the lane pins the
two as `deepEqual`, order included. The fork's author's-note-presets work added
`author_note_presets` to the store list and not to the launcher copy, so the
lane had been failing on the fork's own omission the whole time, not on
anything upstream did. The consequence was real rather than cosmetic: the
unshard step folds sharded tables back into a monolith for a downgraded build,
and a table missing from that list is silently dropped, so a launcher downgrade
would have destroyed the fork's author's note presets. It is now in the
launcher copy and the lane passes. Any future table added to
`FILE_BACKED_TABLES` must be added there too, at the same position.

**`launcher/update.regression.mjs` fails by fork design and will keep failing.**
It asserts `packageManager` pins pnpm exactly `10.34.5`
(`update.regression.mjs:25`), which upstream's launcher expects. This fork
migrated to pnpm 11 on purpose, see `FORK-CHANGES.md`. Making the lane pass
means reverting that migration, so leave it red.

`open-issues.regression.ts` arrived failing with the 2026-08-21 merge, at
`Changing media providers must clear stale remote LoRA choices`. It is a
source-text `assert.match` against `ConnectionEditor.tsx`, and upstream both
rewrote that spec (+178 lines) and reformatted that component in the same
window, including a commit titled `ran prettier on connectioneditor.tsx`. This
fork has touched neither file since the merge base, and a regex over file
contents has no path by which fork code could affect it, so attribution is
conclusive on provenance alone. The empirical clean-worktree confirmation was
attempted and abandoned: the throwaway worktree hit `ENOSPC` mid-install.

If you see these, they are not yours. If you see _other_ failures and need to
know whether your change caused them, the ladder is:

1. **Re-run the failing specs alone.** If they pass in isolation, it was
   contention from other work competing for CPU — done, no stashing.
2. **Only if they still fail**, stash everything and re-run at `HEAD`:
   `git stash -u -m "baseline check"` … `git stash pop`. Identical failures with
   identical durations mean pre-existing.

Scattered timings suggest flake; identical stopwatch readings across runs mean
deterministic, which is what makes step 2 worth the risk. Back up first
(`git diff HEAD > /tmp/wip.patch` plus copies of untracked files) and verify the
restore matches.

## Traps that produce false results

### Never assume which server is running - detect it

Before driving a browser at this app, find the server. Assuming either one
wastes a whole debugging cycle, and it has already cost two: first assuming the
built server, then assuming the dev server.

```powershell
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 7870,7871 } |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

| Listener | What it is | What to know |
| --- | --- | --- |
| `7870` | built server, serves `packages/client/dist` | `@fastify/static` runs with `wildcard:false`, so it enumerates `dist` **once at registration**. Any `pnpm check` or `pnpm build` after it started gives it a stale file list, and changed chunks 404. Needs a restart to see a rebuild. |
| `7871` | Vite dev server | Serves modules from source, so it is always current and immune to rebuilds. Unminified, so stack traces name real components. |

Two traps in that table:

- **Vite often binds IPv6 loopback only.** `LocalAddress` reads `::1`, and every
  `curl http://127.0.0.1:7871` returns connection-refused while the server is
  running perfectly. Use `http://[::1]:7871`.
- **A 404 on 7870 does not mean the user is seeing stale UI.** It means that
  server's static index is stale. If they are on the dev server, or a service
  worker is serving from precache, their browser is fine. Report what was
  measured, not what it seems to imply.

Prefer 7871 when both are up: current source, no asset-hash shim, readable
stacks. Decoding a minified helper out of a bundle to find a crash is a sign the
probe was pointed at the wrong server.

### Piping a run to `tail` destroys its exit code

```bash
pnpm smoke:ui 2>&1 | tail -80      # reports tail's status — a failed run looks green
pnpm smoke:ui > log 2>&1; echo "EXIT=$?" >> log   # correct
```

In a pipeline the shell reports the _last_ command's status. This has already
caused a failing suite to be reported as passing. Whenever the exit code
matters — especially for background runs whose result you will act on —
redirect to a file and capture `$?` explicitly.

### `packages/shared/dist` is gitignored, so git will not protect it

`dist/` is a build output that both the server and the regression scripts
resolve `@marinara-engine/shared` through. It survives `git stash` untouched,
which means a baseline run on a stashed tree rebuilds it from _clean_ source and
silently strips your new exports. Run `pnpm build:shared` after any stash
round-trip, after changing shared source, and before running a regression that
imports from `dist`. A running `pnpm dev:server` also needs a restart, since its
watcher ignores `../shared/dist`.

### Line endings: the repo stores LF, the checkout is CRLF

Scripted edits that insert `"\n"` into a CRLF file produce mixed endings —
invisible in a diff, but the formatter will later rewrite the whole file. Detect
the file's dominant ending before splicing:

```python
text = path.read_text(encoding="utf-8", newline="")   # preserve as-is
nl = "\r\n" if "\r\n" in text else "\n"
```

Then verify with `git diff --numstat`: a small edit must show a small number. A
four-figure line count on a file you barely touched means it was rewritten.

### The localization catalog sorts by `localeCompare`, not byte order

`scripts/check-locales.mjs` requires
`keys.sort((a, b) => a.localeCompare(b, "en"))`. Python's default `sorted()`
produces an order it rejects. Re-sort through Node, and confirm
`git diff --numstat packages/client/src/localization/locales/en.json` shows only
the keys you added — not a reshuffle of the whole file.

Every new user-facing string needs a semantic key in `en.json` rendered through
`useTranslation`. Do not copy English into other locale files; missing keys fall
back deliberately.

### `.agents/skills` is a symlink, and Windows may check it out as a file

Upstream made `.agents/skills` a link to `../.claude/skills`. With
`core.symlinks=false`, Git for Windows writes it as a 17-byte text file
holding the target path, and the Impeccable guard at the start of `pnpm check`
fails with `Missing .agents/skills/impeccable/SKILL.md`. The link is fine in
git; the checkout is not. This checkout now sets `core.symlinks=true`; on a new
clone, set it and re-check out the path (`rm .agents/skills` then
`git checkout -- .agents/skills`). Do not follow the guard's suggestion to run
`npx -y skills add`.

### A stale `.git/index.lock` from outside the suite

A `git add` can fail with `index.lock: File exists` while the suite runs, even
though the lanes only call `git ls-files`, which takes no lock. When no
`git.exe` is running and the lock is empty and not changing, it is stale:
remove it and continue. Windows scanners also briefly lock freshly written
files, so a scripted write can fail once with `EUNKNOWN` and succeed on retry.

### `start-servers.mjs` needs `npm_execpath`

It reads `process.env.npm_execpath` to decide how to invoke pnpm. pnpm 11 sets
that for `pnpm run` but not for `pnpm exec` or a bare `node`, and without it the
script spawns literal `pnpm`, which has no directly-spawnable binary on Windows
(`spawn pnpm ENOENT`). Set it explicitly when invoking the launcher yourself.

### The local push guard and `git stash push`

`~/.claude/hooks/block-git-push.py` is now subcommand-aware: it tokenizes the
command and only blocks when the first non-option word after `git` is `push`,
so `git stash push` passes (verified 2026-08-20). The old advice to spell it
`git stash -u -m "message"` is obsolete.

What still trips the guard is its fallback scan: a command that is unparseable,
or one where a shell-exec or interpreter word survives outside heredoc bodies
while `git` and `push` appear anywhere in the raw text. Since 2026-08-20 the
guard strips heredoc bodies precisely (quote-aware, immune to conflict-marker
fakes), so writing a doc file via `cat > x.md <<'EOF'` with a ` ```bash ` fence
and the phrase "git push" in the body passes. It also blocks `gh` subcommands
outside a read-verb allowlist, so `gh pr create` and friends are user-run only.

## Local guards

This checkout may carry machine-local hookify rules in `.claude/hookify.*.local.md`
(git-excluded, so they will not exist on a fresh clone). They mechanise the traps
above plus a few conventions carried over from the author's other projects:

- `block-smoke-ui-double-dash` blocks the separator form of the smoke command.
- `warn-pipe-hides-exit-code` fires when a validation run is piped into `tail`.
- `block-claude-attribution` blocks AI attribution trailers in commits and PRs.
- `warn-git-add-all`, `warn-em-en-dash-commits`, `warn-ai-isms`,
  `warn-command-fluff`, `warn-pkill-self-match` cover staging and authored text.

Treat a fired rule as a real signal rather than an obstacle to route around. When
one blocks a command, the fix is in its message. If a rule is genuinely wrong for
a case, say so rather than rephrasing the command to slip past it.

Two quirks worth knowing. These rules match on raw command text, so they also
fire when you _write about_ the pattern — documenting the bad form through a
bash heredoc trips the same block. Edit such files with the Write/Edit tools
instead, which the bash rules do not inspect. And the em-dash rule deliberately
covers commit text only: em dashes are this repo's house style in files (180+
server sources, `en.json`, `CONTRIBUTING.md`), so a file-level dash rule would
fight upstream.

## Fork-specific notes

- Record fork-only behavior in `FORK-CHANGES.md`, never `CHANGELOG.md`, and note
  whether the change patches a file upstream also edits — those are the ones a
  merge can silently revert.
- `pnpm check` runs the fork guards, so run it after every upstream merge.
- Node 24+ is required by `engines`. If Node 22 is installed, every pnpm command
  warns and everything still works — but it is the first thing to suspect when
  tooling behaves strangely.
- New file-backed tables do **not** need a `STORAGE_VERSION` bump; that gate is
  for layout changes to existing rows. Global (unsharded) tables register in
  `FILE_BACKED_TABLES` only, never `SHARDED_TABLES`.
