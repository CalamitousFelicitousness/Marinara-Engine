# Fork Changes

Changes that exist only in this fork (`CalamitousFelicitousness/Marinara-Engine`), kept here rather than in `CHANGELOG.md` so syncing with `upstream/staging` does not conflict on every merge.

Upstream is [Pasta-Devs/Marinara-Engine](https://github.com/Pasta-Devs/Marinara-Engine). Syncs merge `upstream/staging` into `staging`; `.claude/skills/marinara-upstream-sync/SKILL.md` has the procedure.

## Patches to upstream files

These live inside files upstream also edits, so an upstream merge can silently revert them. Re-check after every sync.

### Dev-server port resolution

Upstream resolves `PORT` and `VITE_PORT` from the server's `.env` itself (`resolveServerPort` in `scripts/dev.mjs`, `readEnvOrRootEnv` in `packages/client/vite.config.ts`, #10054). The fork still loads the whole file with `process.loadEnvFile` in both, so the non-port keys (`AUTO_OPEN_BROWSER`, `VITE_HOST`, `VITE_CACHE_DIR` and the rest) reach Vite's module-load reads and the processes `dev.mjs` spawns. Without the load, `AUTO_OPEN_BROWSER=false` in `.env` does not stop Vite opening a tab.

`process.loadEnvFile()` never overrides a value already in the environment, so an exported value still wins over the file. In `vite.config.ts` the load must stay above the `DEV_SERVER_*` constants, which evaluate at module load. A relative `MARINARA_ENV_FILE` resolves from the repo root, as upstream's reader does.

Guarded by `pnpm dev-ports:check`, which runs inside `pnpm check` and pins the load and its place above those reads.

### Shared message action button carries gesture handlers

`packages/client/src/components/chat/MessageActionButton.tsx` accepts a `triggerProps` prop and
spreads it on the button ahead of `onClick`.

Upstream introduced that component in "feat: unify chat controls and reasoning presentation" and
routed `ChatMessage`'s `ActionBtn` through it. The fork's multi-swipe regenerate menu passes
right-click and long-press handlers down that path, and the shared component had nowhere to put
them, so adopting it unchanged would have dropped the menu silently. Keeping the fork's raw
`<button>` instead was the alternative, at the cost of drifting from upstream's chrome.

The spread must stay above `onClick` so the explicit click handler wins.

### Log output writes through process.stdout

`packages/server/src/lib/logger.ts` exports `createLogDestination()`, and the shared pino singleton is built on the returned stream instead of pino's default destination. Fastify logs through that same singleton (`loggerInstance` in `app.ts`, upstream's), so one stream covers request lines too.

Upstream gives the logger `transport: { target: "pino-pretty" }` outside production and nothing inside it. Both resolve to a bare file descriptor: a transport formats in a worker that writes fd 1, and `normalize()` in `pino/lib/tools.js` falls back to `buildSafeSonicBoom({ fd: 1 })` when no stream is passed. Sonic-boom writes with `fs.write`, which reaches a Windows console through `WriteFile`, and `WriteFile` decodes the bytes with the console's OEM code page. UTF-8 is then read as CP850 or CP437, so a Polish prompt logs as `Uczy┼ä opcje znacz─àco zr├│┼╝nicowanymi`. `process.stdout` is a TTY stream writing through `WriteConsoleW`, which carries Unicode whatever the code page is, and still emits plain UTF-8 once redirected to a file or a pipe.

Both modes needed it, so the built server behind `start.bat` was affected as well as `pnpm dev`. Formatting now runs in-process rather than on a transport worker, with upstream's `ignore: "hostname,bootId"` carried into the in-process stream; log volume is low at the default `LOG_LEVEL=warn`. `protectTerminalLogger` wraps the same stream and is a no-op on Windows.

Guarded by `scripts/regressions/server/log-encoding.regression.ts`.

### Regression lanes that assume a POSIX path layout

`scripts/regressions/restart-supervisor.regression.ts`,
`scripts/regressions/server-signal-shutdown.regression.ts` and
`scripts/regressions/request-timeouts.regression.ts` wrap the resolved `tsx/esm` path in
`pathToFileURL(...).href` before handing it to Node's `--import`.

The first two arrived with the 2026-09-11 sync, `request-timeouts` with the 2026-09-27 one. `require.resolve` returns an absolute path, and on
Windows that is `E:\AI-Text\...`, which the ESM loader parses as a URL with the scheme `e:` and
rejects: `Only URLs with a scheme in: file, data, and node are supported`. Neither lane could start
its server. A `file://` URL is correct on every platform, so this is portable rather than a Windows
branch.

`scripts/regressions/avatar-mmd-client.regression.ts` (2026-10-30) does the same for the modules it
loads with `import(require.resolve(...))`.

`restart-supervisor` passes with it. `server-signal-shutdown` gets as far as booting and then fails
on a separate Windows limit recorded in `.claude/skills/marinara-validation/SKILL.md`: the lane needs
a child process to observe `SIGINT`, and Windows terminates the target instead of delivering a signal
it can handle.

### Client regression lane needs Vite's ambient types

`scripts/regressions/tsconfig.client-lanes.json` adds `../../packages/client/node_modules` to
`typeRoots` and `vite/client` to `types`.

Upstream added `tsc -p ../../scripts/regressions/tsconfig.client-lanes.json` to the client `lint`
script in this sync. The lane type-checks `tts-safari-play-guard.regression.ts`, which reaches
`lib/tts-service.ts`, whose `void import("./tts-error-notice")` is type-checked like any other edge
and pulls in `localization/i18n.ts` and `locale-loader.ts`. That file reads `import.meta.env` and
`import.meta.glob`, which the lane's `"types": ["node"]` does not describe, so it failed with
`Property 'env' does not exist on type 'ImportMeta'`.

Upstream never hits it: `tts-error-notice.ts` is a fork-only file, so upstream's `tts-service.ts`
has no edge into the localization subtree. The typeRoot is needed because `types` resolves through
`typeRoots` when they are set, and pnpm links `vite` only into `packages/client/node_modules`.

### Speech, sound effects, and music each pick their own engine

Speech runs on `audio` connections, as before. Music and sound effects run on upstream's
`audio_generation` (Music & Sound Effects) connections through `generateAudioAsset` in
`services/audio/generative-audio.service.ts`, which Game, Roleplay `/sound` and packages share. Two
fork additions sit on top of upstream's stack: per-lane routing and NanoGPT.

Each lane resolves down its own chain. `resolveGenerativeAudioConfig(db, requestedId, kind)` takes
the requested connection first, then that lane's own default and fallback (`defaultForSfx`,
`fallbackForSfx`, `defaultForMusic`, `fallbackForMusic`), then upstream's shared Music & Sound
Effects pair. A lane nobody pointed anywhere behaves exactly as upstream does. Speech resolves the
audio default and fallback in `services/tts/audio-config-resolution.ts` and has no lane pair.

- **The lane flags live on generation rows.** `connection-role-flags.ts` scopes the sfx and music
  pairs to the `audio_generation` category, so a speech connection cannot hold one, and a row that
  becomes a speech connection releases them. The one exclusivity helper in that file serves every
  default/fallback pair; `connections.storage.ts` calls it instead of repeating the sweep per pair.
- **`POST /api/tts/game-audio` resolves by `kind`**, so a request without a connection id reaches
  its lane's engine. A provider 429 answers 429 with `code: "rate_limited"`, and generation waits
  for the connection's requests-per-minute slot before the provider deadline starts.
- **`GET /api/audio/config?kind=`** answers for one lane. The setup wizard previews the sfx and
  music lanes from it, and `GameSurface` gates generation on it (`useGameAudioLaneReadiness` in
  `hooks/use-tts.ts`). `GET /api/tts/effective-config` and `/effective-request` are speech-only.
- **A game pins one connection per lane.** `GameSetupConfig` has `voiceConnectionId`,
  `sfxConnectionId` and `musicConnectionId`, stored as `gameVoiceConnectionId`,
  `gameSfxConnectionId` and `gameMusicConnectionId`. The names end in `ConnectionId` because the
  dangling-reference sweep matches that shape at any depth. `audioConnectionId` still covers every
  lane a game does not pin, new wizard runs never write it, and a share file written before the
  split fills all three lanes on import. On import the sfx and music lanes resolve only Music &
  Sound Effects connections, and a speech id saved before the split lands on the connection it was
  split into (`resolveGameSetupImport` in `lib/game-setup-share.ts`); the server follows such a pin
  the same way.
- **A running game can be repointed** from the Game Audio card in the chat settings drawer
  (`components/chat/GameAudioSettingsCard.tsx`), which also owns the two generation switches. The
  wizard's audio card is `components/game/GameAudioSetupSection.tsx`.
- **The speech editor only does speech.** It has no game audio switches and never saves
  `audioSoundEffects` or `audioMusic`; its parameter section edits speech parameters only.

Upstream's split migration runs at startup (after the fork's preset pass), after a speech connection
is saved, and lazily, as upstream wires it. The fork's copy also carries a row's lane flags to the
connection it creates and releases them on the speech row, and it splits a NanoGPT row whose
parameters name a music or sound-effect model (`audioParameters.music.model`,
`audioParameters.sfx.model`), using those as the new row's model and sound-effect model.

NanoGPT is a fourth `GENERATIVE_AUDIO_SOURCES` entry. `generateNanoGptAudio` in
`generative-audio-providers.ts` submits to `{api}/v1/audio/speech` with a Bearer key, takes inline
audio when the model answers with it, and otherwise polls `{api}/tts/status` with an `x-api-key`
header until it gets an `audioUrl` or `audioUrls[0]`, then downloads that without credentials.
These shapes were recorded from the live API on 2026-08-29, not taken from its docs: run ids are a
UUID or 32 bare hex and the audio host varies per run, so neither is validated. The model picks
music or a sound effect, so both models are required and never guessed; `duration` is seconds and
is sent for music only. NanoGPT audio goes through upstream's MP3 check like every source.

Per-connection extra parameters for sound effects and music are gone with the speech-side
generator; upstream's generator has no parameter bag. Persona voices and Eleven v4 speech are in
"Personas take a voice from the speaking connection's cast".

Patches to upstream files, all of which a merge can revert silently:

- `services/audio/generative-audio.service.ts`, `generative-audio-providers.ts`,
  `routes/audio.routes.ts`: the lane argument, request pacing, NanoGPT, and `kind` on `/config`.
- `services/connections/generative-audio-connection-migration.ts`: lane flags and NanoGPT rows.
- `services/storage/connections.storage.ts`, `connection-role-flags.ts`, `db/schema/connections.ts`,
  `shared/src/schemas/connection.schema.ts`, `shared/src/types/connection.ts`: the four lane flag
  columns (no `STORAGE_VERSION` bump: they default to `"false"`), the shared exclusivity helper,
  NanoGPT in `GENERATIVE_AUDIO_SOURCES` and `audioConnectionSupportsGeneration`. **On a conflict
  inside `create()` or `update()`, take upstream verbatim outside the exclusivity blocks and
  re-express upstream's change as a helper argument or a new `RoleFlagPair`.**
- `routes/tts.routes.ts`: `/game-audio` reads `debugMode`, keeps the 429 mapping, and
  `generateRoleplaySoundEffect` is upstream's. The rest of the file is the fork's speech code.
- `app.ts`, `routes/connections.routes.ts`: the migration's call sites, as upstream has them.
- `client/src/components/panels/ConnectionsPanel.tsx`: the Sound effects and Music rows list Music &
  Sound Effects connections that can serve the lane, plus any that still hold the flag so it can be
  cleared, and an empty row names the connection type that would fill it.
- `client/src/components/connections/ConnectionEditor.tsx`: the Music & Sound Effects editor's model
  field is labelled Music model (upstream's label, which the fork's wrapper had dropped), NanoGPT
  has its own sound-effect model help, and speech rows never save the generation switches.
- `client/src/components/game/GameSurface.tsx`, `GameSetupWizard.tsx`, `chat/ChatSettingsDrawer.tsx`,
  `lib/connection-filters.ts`, `lib/game-setup-share.ts`, `hooks/use-tts.ts`: lane pins and lane
  readiness. `GameSurface`'s `/tts/game-audio` call is pinned as source text by
  `open-issues.regression.ts`.

Proven by `generative-audio-lanes.regression.ts` (lane order, NanoGPT's recorded shapes, the
migration's lane flags and NanoGPT rows), `tts/tts-audio-purpose-routing.regression.ts` (routes by
kind and pins), `tts/connection-role-flag-exclusivity.regression.ts`, and
`tts/tts-audio-connection-ux.regression.ts`. Upstream's `generative-audio-client` lane asserts the
three lane pins instead of `audioConnectionId`, and `startup-audio-migration-isolation` passes the
fork's preset pass as a no-op.

### Personas take a voice from the speaking connection's cast

Upstream (#8370) stores a persona's voice as a row in `voiceAssignments`, keyed by the persona id,
and reads it from the app-level TTS settings. The fork keeps casting on the audio connection, so a
persona row lives in that connection's Voice casting, next to the characters
(`connections/audio/AudioVoiceCasting.tsx` lists personas as "Name (Persona)"). The client code
reads `voiceAssignments` from the effective config, so upstream's lookup works unchanged on the
fork's cast.

- **The user's own message is read only with a persona row.** `ChatArea` autoplays a newly sent
  user message when the mode's auto-play is on and the message's persona (its `personaSnapshot`,
  else the chat's persona) has a voice row; without one it stays quiet. Readings queue, so the
  persona line ends before the reply starts. Before this, the merge's `notifyTTSUserMessageReady`
  fired on every send and the fork's autoplay read the user's message in the default voice.
- **A persona line inside a reply** ("You", "Player" or the persona's name) takes the persona's
  row; a persona without one takes the shared voice, never a same-name character's row.
  `resolveTTSUtteranceVoice` in `lib/tts-dialogue.ts` holds that rule once for both builders;
  upstream repeats it in `buildTTSVoiceRequests` and the speaker extractor.
- **Game narration voices player lines** only when the persona has a row, and holds its own voice
  while a persona line from chat autoplay plays.
- `buildTTSVoiceRequests` takes the persona in its options object (`{ fastFirstChunk, persona }`),
  where upstream passes it as a sixth argument.

Eleven v4: `eleven_v4` joins the ElevenLabs fallback model list
(`connections/audio/audio-catalog.ts`), the provider asks upstream's shared
`elevenLabsModelSupportsSpeed`, which leaves speed out for Eleven v3 and v4, and the Synthesis
defaults Speed slider is off for those models with a note.

Patches to files upstream also edits: `lib/tts-dialogue.ts`, `lib/tts-roleplay-speaker-extractor.ts`,
`chat/ChatArea.tsx`, `chat/ChatMessage.tsx` and `game/GameNarration.tsx` carry upstream's persona
code on the fork's effective config; take upstream's persona logic on a conflict and keep the
fork's `resolved.config` / `resolvedConnectionId` reads. Proven by `tts-source-persistence` and
`game-tts-emotion` (upstream's persona assertions, adapted to the options object),
`tts/tts-provider-registry` (no speed for v4) and `e2e/persona-tts.e2e.ts`, which casts through
the connection editor and mocks `/api/tts/effective-config` instead of upstream's TTS card and
`/api/tts/config`.

### The narrator source is a connection in Voice casting

Upstream's Narrator source (#9970) sends narrator lines to another voice model and stores the choice
in the app-level TTS settings, with `tts-source:<source>` picker values for this device's sources.
In the fork, `narratorSource` holds an audio connection id and lives in the speaking connection's
cast: `audioConnectionSettingsSchema` is built from the shared TTS profile schema, so the field
arrives there without a list of its own. `AudioVoiceCasting.tsx` hosts the select and its voice
picker; empty means the character voices' connection. The built-in model is already a connection
here, so the device values are not carried.

- `resolveNarratorSource` (`services/tts/audio-config-resolution.ts`) checks the row with
  `connections.getWithKey` before resolving it, because `resolveAudioConfig` falls back to the default
  connection for a missing id. A deleted or under-review connection, or ElevenLabs with no voice, hands
  narration back to the speaking connection, never to the audio default.
- `/speak` sends narrator lines there with `narratorSourceVoice`; `/effective-config` reports
  `narratorSourceIdentity` in `config`, which keys narrator clips and gates the narrator marking.
- `use-generate.ts` holds Roleplay sound cues for the reading when the effective config has
  `speechEnabled` and `autoplayRP`, the same gate as ChatArea's Auto-play. Upstream reads the
  app-level `/tts/config` cache, which the fork rarely loads.
- `ChatMessage` keys Speak clips with the resolved audio connection id, so Speak replays the clips
  Auto-play cached, and `buildMessageTTSVoiceRequests` keeps `fastFirstChunk`.

Patches to files upstream also edits: `routes/tts.routes.ts`, `types/tts.ts`, `hooks/use-generate.ts`,
`chat/ChatMessage.tsx`, `lib/tts-roleplay-speaker-extractor.ts`. Proven by
`tts/tts-narrator-source` (routing, fallbacks, the effective-config field).

### Launchers stop a running copy cleanly and take its place

On Windows, Ctrl+C in a `pnpm start` or `start.bat` terminal cut the server off before it saved. The
console event reaches both `scripts/run-server.mjs` and the server, and the supervisor then called
`child.kill(signal)`, which Windows implements as `TerminateProcess`: the server's SIGINT handler
never ran, the writer lease stayed behind, and up to `SAVE_DEBOUNCE_MS` (750 ms) of writes could be
lost. The supervisor forwards signals only off Windows; upstream arrived at the same fix
independently, so `scripts/run-server.mjs` is upstream's file again. Closing a WezTerm pane still
terminates the process tree without a console event, so that path stays abrupt.

A second start against the same data directory failed with `StorageWriterLeaseError`. A supervised
start now asks the lease holder to shut down:

- `StorageWriterLeaseError.holderPid` names the holder when it is a live process on this host
  (`packages/server/src/platform/writer-lease.ts`, which also exports `pidDefinitelyExited`).
- `POST /api/admin/shutdown` in `packages/server/src/routes/admin.routes.ts` is loopback-only,
  requires `{ confirm: true, pid }` naming the server's own PID, and exits 0 through the same
  graceful close and deadline as Restart.
- `main().catch` in `packages/server/src/index.ts` calls `takeOverRunningCopy`
  (`packages/server/src/lib/running-copy-takeover.ts`), which posts to `127.0.0.1` on the configured
  `PORT`, waits for the PID to exit, and exits 75 so the supervisor starts the server again.

The holder's PID is trusted only when the lease records this machine's ID, which
`readStableMachineId` reads on Windows by running `reg.exe` once at module load. Without it the
lease can neither name the holder nor reclaim a crashed writer's lease by PID. Upstream's lookup
(2 s, one retry on timeout, #7801) covers the cold first `reg.exe` start.

Unsupervised starts (`node dist/index.js`, `start-local.bat`, the dev watcher) keep the lease error,
as does a holder on another port, host binding, or self-signed TLS. `docs/TROUBLESHOOTING.md`
describes the takeover. Covered by `scripts/regressions/launcher/running-copy-takeover.regression.ts`.

### Apply to all accepts the chat connection default

Connections -> Defaults -> Agents offers "Use the active chat connection", and `handleApplyToAllAgents`
in `packages/client/src/components/panels/ConnectionsPanel.tsx` refused to apply it: the button needed
a non-null default id. Once Apply to all had pinned every agent to a real connection, the only way
back was each agent's own editor.

Upstream's bulk control (#5539) had an "Agent default connection" option writing `connectionId: null`.
Moving it into the Defaults card (#5828) bound it to the selected default and lost that option. The
button now applies whichever default is selected, and the chat-connection choice writes `null`, the
same value the Agent editor saves for "Use chat connection".

`null` follows the agents default rather than pinning the chat connection. Agents reset this way move
with a real default picked later; agents given a connection by Apply to all keep it.

The picker's empty label is now `ui.panels.connectiondefaultssection.useTheActiveChatConnection`
instead of a hardcoded string, and `bulkConnectionAgentDefault` became `bulkConnectionChatConnection`
for the confirm dialog and toast. `en.json` is upstream-hot as well.

### NanoGPT receives Top K and Min P

`shouldSendTopK()` in `packages/server/src/services/llm/providers/openai.provider.ts` sent `top_k`
and `min_p` only to the bundled sidecar and generic custom endpoints, so a NanoGPT connection showed
a Top K field that never reached the request. NanoGPT's chat completion reference documents both,
and NanoGPT connections now send them; a value of 0 still omits them. Pinned in
`scripts/regressions/provider-compat.regression.ts`.

Upstream's table of settings each provider sends
(`packages/shared/src/constants/generation-parameter-relevance.ts`) lists Top K as never sent by
NanoGPT and hides the control. The fork's copy gives NanoGPT no never-sent entries and adds `topK`
to the settings hidden for models that take no sampling, since `top_k` sits behind the same
`isNoTemperatureModel` gate as `top_p`. The table's `generation-parameter-relevance` lane compares it
against the real request builders, so a revert fails there.

Live probe, 2026-10-01: NanoGPT accepted both on `openai/gpt-5.4-nano`,
`anthropic/claude-haiku-4.5` and `google/gemini-3.1-flash-lite` without an error. Whether the
upstream host applies them varies by route. With `top_k: 1` at temperature 1, `google/gemma-4-31b-it`
returned 3 of 3 identical replies, and `z-ai/glm-5.3` pinned to the `zai` provider returned 2 of 3;
unconstrained controls returned 3 distinct replies on both. Default-routed `z-ai/glm-5.3` ignored
both samplers. No route tested applied `min_p`.

### Web search picks its engine, including SearXNG

The built-in `web_search` tool scraped DuckDuckGo Lite's HTML from a fixed URL. A **Web search** job
in the Connections panel's Jobs box now chooses the engine from a dropdown, DuckDuckGo or SearXNG
(its JSON API, `/search?format=json`), and Test runs one search with the values in the form before
they are saved. The job opens its card in place rather than a Model picker, because a search engine
is not a Model. Each engine's fields are kept while another is selected, and a new engine is one
`WEB_SEARCH_PROVIDERS` entry plus its fields.

The choice is server-wide, so it is stored like the request timeouts, in `.env.web-search.json`
beside the active `.env`, not in the synced database. `SEARXNG_URL` sets SearXNG for headless
installs, and a value saved in the app wins over it.

The `/api/admin/web-search` routes are privileged, reading included, since the address may carry
basic-auth credentials. Those are sent as an `Authorization` header and stripped from the URL before
any message is built, because tool results reach the model and chat history. A typed address follows the connection base-URL rule, so a LAN or loopback
instance needs `PROVIDER_LOCAL_URLS_ENABLED`, which is on by default. SearXNG answers a JSON request
with an HTML 403 when `json` is missing from `search.formats`, so the status is checked before the
content type and the error names that setting.

Upstream-owned files touched: `platform/env.ts` (the settings file, with the atomic write pulled out
of `saveRequestTimeoutSettings` into `writeSettingsFile`; only `runtime-config.ts` may import
`env.ts`, so the three public functions are re-exported there), `services/tools/tool-executor.ts`
(`runWebSearch()` and one function per engine), `routes/admin.routes.ts`, `lib/connection-jobs.ts`
and `ConnectionDefaults.tsx`. The card (`settings/WebSearchSettings.tsx`), its hooks and the shared
schema are fork-owned. Covered by `scripts/regressions/agents/web-search-searxng.regression.ts`.

### Arli AI receives reasoning effort, Top K and Min P

`applyChatCompletionsReasoning()` in `openai.provider.ts` sent `reasoning_effort` to an Arli
connection only for OpenAI-family model ids, which Arli does not serve, so effort never reached the
request and upstream's settings table (`generation-parameter-relevance.ts`) hid the control. Arli's API
reference documents `reasoning_effort` for chat completions and maps it onto the chat template's
`enable_thinking`, and its `/model/all` marks every model `"reasoning": true` (166 of 166 on
2026-11-08). Arli connections now send the level, and `none` on an explicit disable, as DeepSeek's
do. `xhigh` and `maximum` step down to `high` through `resolveProviderReasoningEffort`.

The same reference lists `top_k` and `min_p`, so `shouldSendTopK()` admits Arli as it does NanoGPT
(see "NanoGPT receives Top K and Min P"), and the table no longer lists Top K as never sent by Arli.
Pinned in `scripts/regressions/provider-compat.regression.ts`.

Both files are upstream-owned; the `generation-parameter-relevance` lane compares the table against
the request builder, so reverting either half fails there.

### Trackers show only in the Tracker Panel

`RoleplayTrackerWindow.tsx` gates upstream's Trackers window off with `trackersWindowAvailable =
false`. Upstream shows that window on a computer whenever the Tracker Panel is closed, each of its
drawers pops out into a window of its own, and World State minimizes to a banner, all beside the
panel's own window and pop-out. The panel is now the only computer surface: the Chat Settings
dice opens and closes it, and closing it from its header leaves upstream's Trackers button, which
reopens it. Beholder's control windows render from the same component and stay. Phones never had
the window.

The gate leaves upstream's window code in place, so a sync conflicts only when upstream edits that
line, and the source-shape lanes that read the file keep passing.

With the window gone, a computer with the Tracker Panel switched off in Settings shows no trackers
until the dice turns it back on. The switch's subtitle therefore reads `offUntilTurnedOn` instead of
upstream's `inATrackerWindow`, and Tracker text size sits in the drawer's fieldset with the panel's
other settings.

Eleven upstream tests (twelve desktop runs) exercise the window. `e2e/fork-excluded-tests.ts` lists
their titles, and `playwright.config.ts`, an upstream file, passes them to `grepInvert` anchored to
the desktop projects. A project's `grepInvert` replaces the top-level one, so upstream's phone
projects carry the list beside their `@desktop-only` filter, joined into one `RegExp` because
upstream's `tooling/playwright-config` lane reads that filter as a single pattern. `e2e/tracker-panel-only.e2e.ts` covers the dice instead and fails with the
gate open.

### Client builds skip the type check and size their own heap

`packages/client/scripts/build.mjs` runs only `vite build` and the multiplayer guest build; `tsc -b`
moved into the client `lint` script, beside the server's `tsc --noEmit`, so `pnpm check` and CI still
type-check through `pnpm lint`. `packages/client/scripts/build-heap.mjs` now also gives desktop builds
a heap: 2048 MiB, or half of device (or container) memory but never under 1536 MiB, unless
`NODE_OPTIONS` already sets one. The `NODE_OPTIONS` reading (`splitNodeOptions`, quoted and
`-percentage` forms) and the container limit come from upstream #7786.

Upstream type-checks in every client build and gives desktop builds 3072 MiB through
`resolveDesktopClientBuildHeapMb`, which the client build does not use: without `tsc` the build needs
only Vite's heap, and that function keeps Node's default whenever half of memory does not exceed it,
with no 1536 MiB floor. The function stays in `build-heap.mjs`, as upstream's, for the server build's
`tsc` (#10634), which runs out at 1984 MiB; `packages/server/scripts/build.mjs` is upstream's file. The client tsconfig has
`noEmit`, so in a launcher or in-app-updater build the check produces nothing, yet a full
`tsc -b --force` runs out of memory at 2048 MiB and passes at 2560. Node's default limit is about
2 GiB on an 8 GB machine, so `start.sh` failed with `JavaScript heap out of memory` while rebuilding
the client. Vite with PWA generation runs out at 1280 MiB and passes at 1536; the build also drops
from about 2.5 minutes to 35 seconds.

Destined for upstream. Guarded by `scripts/regressions/launcher/termux-client-build.regression.mjs`.

### Avatar color extraction saves an opaque message box color

`packages/client/src/lib/avatar-color-extraction.ts` returns the box color as hex, like the name and
dialogue colors. Upstream saves it as `rgba(..., 0.25)`, a transparency written before
`5c679e847a`, which made Roleplay Messages Background Opacity replace the alpha of authored
colors. Under the slider's 90% default that 25% never applied, and a light avatar gave a nearly solid
light bubble. The opaque value says what the bubble shows.

### A served build's new service worker takes over without reloading

Upstream's #8212 lets a waiting worker take over quietly with `updateSW(false)` when the page already
runs the build the server serves. vite-plugin-pwa 2.0.0's prompt mode ignores that argument: once
the new worker controls the page, it calls `onNeedReload` or, with none given, `window.location.reload()`.
So the first load after every rebuild, and any hard reload with a worker waiting, reloaded on its own
a few seconds later. `main.tsx` now passes an `onNeedReload` that reloads only after the update
prompt is accepted. `app-update-served-build.regression.ts` pins both the plugin's behavior and the
gate, so a plugin upgrade that honors the argument fails there and the gate can go.

Destined for upstream.

### Voice script & takes closes the voice controls menu

Upstream's #10351 put the Voice script & takes button inside the message's Voice controls menu
(`MessageAudioMenu` in `ChatMessage.tsx`). Popovers stack above windows (`POPOVER_Z_INDEX`), so the
menu stayed on top of the takes window it opened and covered a line's New take button.
`MessageAudioMenu` now hands its `close` to `MessageAudioMenuWindowButton` through context, and both
takes buttons use it; Speak, Clear cached voice and the volume slider keep the menu open as before.
`e2e/voice-takes-window.e2e.ts` opens the window from the menu and checks the menu is gone.

Destined for upstream.

## Fork-only additions

### Preset variables resolve in every mode, not only Roleplay

`{{narration}}` and the rest of a preset's choice-block variables reached the
Roleplay prompt and nothing else. Two separate gaps produced that.

`buildAgentPromptMacroContext` in
`packages/server/src/services/agents/agent-executor.ts` built its macro context
with `variables: {}`, so an agent prompt asking for choices "in {{language}}
language" sent the model those braces.

The values themselves were also a side effect of assembly. `generate.routes.ts`
runs the assembler only for Roleplay, gating it on `chatMode !== "conversation"
&& chatMode !== "game"`, and copied the resolved variables back out of
`assembled.macroVariables` afterwards. Game and Conversation never resolved a
choice block at all, in their prompts or anywhere else.

`packages/server/src/services/prompt/preset-variables.ts` resolves a preset's
variable namespace without assembling a prompt, reading each choice block through
the shared `parseChoiceOptions` and `resolveChoiceVariableValue` (upstream moved
those out of the assembler into `utils/preset-choices.ts`). Generation, the prompt peek, the dry run,
and the retry-agents route each seed their macro context from it, so card
fields, lorebook entries, regex scripts, depth prompts, and agent prompts read
the same values in all three modes.

Resolution happens once per request and the Roleplay branch then refreshes it
from `assembled.macroVariables`. A Random Pick block rolls a fresh option on
every call, so a second independent resolution would have handed the agent, or
the peek, a different value than the one the prompt used. `AssemblerInput`
accepts the resolved record for the same reason; callers that omit it resolve as
before.

Seeding the variable map is safe for every consumer because the catch-all pass
in `macro-engine.ts` runs after every built-in macro: a choice block named
`user` or `description` never reaches it, so resolution can only change text
that used to stay literal. The engine-owned `gameStoryboardKeyframeCount` is
written after the spread for the same reason.

One conditional changes meaning outside Roleplay. `{{#if narration}}` used to
test the unresolved token, which is always truthy, and emit `{{narration}}` into
its own body. It now tests the selected value and reads a choice the user turned
off as absent.

An agent setting of the same name still wins, because `renderAgentSettingsMacros`
runs ahead of the shared resolver. Preset variables are escaped with the same
`escapeValues` pass as every other agent macro value.

### A route builds its macro context from the chat, not from memory

There was never a second `buildPromptMacroContext`; there were eight call sites
and fifteen optional inputs, and each site dropped a different subset. Every
omission silently disabled one macro on that path. Generation passed all of
them, the chat export passed neither `variables` nor `localVariables`, the
lorebook preview and the Game setup scan passed neither those nor
`macroSources`, and only generation passed `timeZone`. `{{lorebooksize::ID}}`
resolved to 0 wherever `macroSources` was missing, because that pre-scan is what
triggers the count query.

`buildChatMacroContext` takes the chat row and its metadata and derives the
fields a chat always owns: the id, the local variable store, the timezone
(Conversation schedule, then request, then the chat's remembered zone), the
group scenario override, and the storyboard keyframe count. `presetVariables` is
required rather than optional, so a caller with no preset has to say so. The
eight sites are now six routes on the new builder plus the assembler and the
builder itself on the old primitive, which keeps taking explicit inputs because
it has no chat row to read.

`resolveChatPresetVariables` in `prompt-preset-selection.ts` answers which
preset applies to a chat and resolves its variables in one call, so the lorebook
preview, the Game setup scan, the chat export, and the retry route no longer
each need the candidate-order rules.

Two paths that resolve text no pre-scan can see, the lorebook preview and the
Game setup scan, ask for entry counts explicitly with
`alwaysLoadLorebookEntryCounts`.

`AssemblerInput.localVariables` is required for the same reason. `macro-engine`
aliases the local store onto `variables` when none is given, so a `{{setvar}}`
would write over a preset variable of the same name. The two callers with no
chat behind them, the preset preview and the Professor Mari workspace render,
pass an empty record deliberately.

### Importing a name you already have asks what to do with it

Nothing stopped a duplicate. Neither the characters nor the lorebooks table
constrains its name, and every importer called `storage.create` unconditionally,
so importing the same card twice produced two of it and said nothing. One of the
three options this adds is therefore the behaviour that was already there; it
needed a name, not new import logic.

`POST /import/name-conflicts` answers which incoming names exist, per kind, for
characters, personas, lorebooks and presets. The character inspect route carries
its answer inline instead, because it already parses the card to report an
embedded lorebook and so already knows the name. Names match trimmed and
case-insensitively: a card exported with a trailing space is common, and "Mari "
is not a second character.

Overwriting updates the row rather than replacing it. The id survives, so chats,
gallery images and linked lorebooks stay attached, which a delete and recreate
would have broken silently. For characters and personas the previous card always
goes into version history, even with Automatic versioning off, so the overwrite
can be undone, as the question promises. Card fields are replaced while
`extensions` merges, and what the library owns rather than the card stays as it
was whatever the file says: the favourite star, the versioning switch, and which
alternative each chat picked.

A native file's Card Field Alternatives merge by id. One with an id the card
already has replaces it and keeps its chat picks, one the card lacks is added,
and the card's alternatives the file lacks stay, picks and all, so an updated
card from its author never takes a chat's variant away. A file without a list
leaves the card's alone. A pick never follows an alternative into a different
field, where the chat may already use another one. A compatible card keeps the
whole list as it was (`USER_OWNED_EXTENSION_KEYS` in `st-character.importer.ts`).
The native rules live in `import-overwrite.ts` (`overwriteCharacterCard`,
`overwritePersonaCard`), which read and write the card under the card update
queue, and `characters/import-name-conflicts` pins them for both libraries.

Lorebooks and presets keep no snapshots, so replacing one is final. That
asymmetry is carried in the contract as `recoverable` rather than left to the
dialog to remember, and the dialog says which is which. Their content lives in
child rows. A preset is emptied first through `emptyPresetForOverwrite`. A
lorebook gets its new folders and entries beside the old ones, and one
transaction then updates the row and deletes the previous entries and folders,
so a failed import leaves the lorebook as it was. The catch path removes only
the rows the import added: upstream's rollback deletes the lorebook it was
writing, which on an overwrite is the user's own.

`importSTLorebook` already took an `existingLorebookId` for character re-import
and cleared only the entries, so every re-import left the previous run's folders
behind, empty. Its swap transaction now deletes those folders too. Covered by
`scripts/regressions/lorebook/lorebook-import-overwrite.regression.ts`, which forces the
swap to fail.

One dialog serves a whole batch, with a per-row choice and an apply-to-all,
because a folder drop can collide a dozen times and answering the same question a
dozen times is how people stop reading it. Every row starts on keep-both, so
dismissing the dialog changes nothing.

Personas live in the `characters` table under `library: "persona"` (storage
format 12), so `name-conflicts.ts` matches each kind against its own library,
and both importers treat an overwrite target in the other library as absent and
create instead. `characters/import-name-conflicts` pins the separation.

Persona cards also arrive through the character card routes
(`/st-character/inspect` and `/st-character/batch` with `?library=persona`,
upstream #10439). Inspect reports the conflict kind from that `library`, and
`importCharacterBuffer` overwrites a target only in the import's own library; a
persona Replace writes through `overwritePersonaCard`, sharing the card merge with
the character path through `cardUpdateWrite`. Without the library check a persona
named like a character offered Replace and overwrote the character.

A persona overwrite runs inside upstream's wardrobe-picture rollback (cd49cea5fa) in
`importPersona`. That catch deletes only the files the import wrote, under fresh ids,
never pictures the persona being replaced still uses.

Upstream-hot files touched: `routes/import.routes.ts` (the lookup route, the
conflict on the inspect response, a ninth argument on `importCharacterBuffer`,
and the per-file targets on both character routes), `services/import/marinara.importer.ts`,
`services/import/st-character.importer.ts`, `services/import/st-lorebook.importer.ts`
and `ImportCharacterModal.tsx`. The lookup, the overwrite helpers and the dialog are
fork-owned modules so a merge has small surfaces to reconcile. `importCharacterBuffer`
gained a positional argument rather than an options object: upstream owns that
signature and both its call sites, and reshaping them would conflict on every sync.

### Audio model pickers show what a call costs

Text model prices come from upstream's catalog (`services/connections/model-catalog.ts`, shown by
`CostBadge`). Audio needs its own shape: there is no unit field on an audio row, the vendor names the
unit by which key it fills, and across NanoGPT's 80 published audio models it fills six of them. A flat
per-generation fee and a per-second rate cannot be expressed as each other, so `AudioModelPricing`
carries the unit with the amount. A block price (`per_prompt_char_block: 0.09` over
`prompt_char_block_size: 300`) becomes `$0.30 per thousand characters`.

A rate of zero is how this catalog says a dimension does not bill. Six music models publish
`per_second: 0` beside the `minimum` that is their entire price, and `vibevoice` publishes
`per_thousand_chars: 0` beside a flat `per_generation`. Dropping the zeros leaves exactly one rate or
none across all 80 models; where none is left, the floor is the price and it bills per generation.

The same listing fixed a filter that never filtered. `parseNanoGptModelOptions` rejected a row only
when `capabilities.text_to_speech === false`, but only the 26 speech rows carry that flag and the other
37 omit it, so every music, lyrics, voice-clone and analysis model reached the voice dropdown. Rows now
carry a `lane` read from their category, with a positive capability claim outranking it, and the voice
picker keeps speech.

Surfaces: the speech model help line in `AudioSourceFields.tsx` and the sound-effect and music lanes in
`AudioParameterSection.tsx`. Readers: `services/tts/audio-model-pricing.ts`, `lib/model-cost.ts`.
Upstream-hot files touched: `routes/tts.routes.ts` (carrying lane and pricing through) and
`types/tts.ts`.

### Profile import marker coverage beyond upstream's lane

`scripts/regressions/server/profile-import-native-marker.regression.ts` pins the root
(`game-assets/.native`) and nested (`game-assets/music/combat/.native`) marker
paths. Upstream's `profile-import-asset-security` lane covers only the flat
`game-assets/sprites/` case.

The validator fix itself is upstream's (#5587). This fork shipped an equivalent
fix independently in `011468e1a` and dropped it at the 2026-08-29 sync for
upstream's, which scopes the exemption to `game-assets/` rather than any
`*/.native`. That narrower scope is complete: `platform/seed-game-assets.ts` is the
only writer and it recurses from `GAME_ASSETS_DIR` only, so no marker reaches
the top-level `sprites/` root the fork's version also allowed. Do not re-add the
broader match.

### Author's note presets

Author's notes were a single free-text string per chat (`chatMeta.authorNotes` plus
`authorNotesDepth`). They are now backed by a reusable library: presets live in a new global
`author_note_presets` table, and each chat records which of them are switched on in
`ChatMetadata.activeAuthorNotePresetIds`.

Several presets can be active at once and each carries its own injection depth, so a standing
style note can sit deep in the history while an urgent plot beat sits at depth 0. Where two
notes share a depth, presets come first in library order and the chat-local note comes last,
so the ad-hoc note sits closest to the model's turn and wins a contradiction by recency. The
chat-local note is unchanged and still always-active, so existing chats need no migration.
Clicking a preset loads it into the panel's text box for editing.

Saving is explicit: the box never writes on blur, on close, or on switching away. A changed
note is marked `(edited)` beside **Save** and on its row in the list. Leaving it for another
preset raises a three-way guard — **Save and switch**, **Discard**, or **Keep editing** — and a
failed save keeps the editor where it is with the text still marked, since there is no global
mutation error handler. Promoting a typed note with **Save as preset** prompts for the name
rather than deriving one from the first line. Unsaved text survives the panel closing: the
draft is parked in memory per chat, never written, so collapsing the drawer or closing Chat
Settings cannot destroy it, and a reload drops it like any unsaved edit. The panel is the Author's
Notes drawer in upstream's movable Chat Settings window; it was a toolbar popover before upstream
moved the chat tools there.

Patches to upstream files: `packages/shared/src/types/chat.ts` (`ChatMetadata` gains the three
fields — note that `authorNotes` and `authorNotesDepth` were previously read via untyped casts
and declared nowhere), `packages/server/src/routes/generate.routes.ts`,
`packages/server/src/routes/generate/dry-run-route.ts`,
`packages/server/src/routes/generate/retry-agents-route.ts`,
`packages/server/src/routes/chats.routes.ts`, `packages/server/src/db/file-backed-store.ts`
(table registration only; no `STORAGE_VERSION` bump, since new tables are additive),
`packages/client/src/components/chat/ChatRoleplayPanels.tsx`, and `e2e/core-flows.e2e.ts`.

The 2026-08-20 sync conflicted in `retry-agents-route.ts`: upstream replaced the synchronous
`resolveRoleplayChatSummary(chatMode, chatMeta)` with a precomputed `activeChatSummary` from the
async `resolveRoleplayChatSummaryForPrompt`, inside the same object literal that carries
`authorNotes`. The two sides fail asymmetrically — keeping the fork side is a compile error
(the old resolver is no longer imported), keeping upstream's is a silent revert of preset
injection on agent retry. Resolve as upstream's `chatSummary` plus the fork's `authorNotes`.

`ChatRoleplayPanels.tsx` also conflicted: upstream renamed `ROLEPLAY_POPOVER_*` to
`NEUTRAL_PANEL_*`. Fork-only code referencing the old names auto-merges cleanly and then fails
to compile, so rename every reference, not just the conflicted hunks.

Those three generation routes each re-derived the note and re-hardcoded the default depth of
`4` independently. They now share `packages/server/src/services/prompt/author-notes.ts`, and
the default lives in `packages/shared` as `DEFAULT_AUTHOR_NOTE_DEPTH`. Covered by
`scripts/regressions/prompt/author-note-presets.regression.ts`, which runs in `pnpm regression:prompt`.

Chat metadata holds only the ids of active presets, so upstream code that scans `chatMeta.authorNotes`
or `JSON.stringify(chatMeta)` misses their text. `loadAuthorNoteTexts` supplies it: `buildChatMacroContext`
adds it to the macro sources (`{{include::}}`, `{{lorebooksize::}}`, character references), and
generation, dry runs and Peek Prompt plan `{{#if decision:...}}` from it. Character activity agents get
the same notes with macros resolved. A sync that restores `chatMeta.authorNotes` at any of these reads
drops preset notes silently. Covered by
`scripts/regressions/prompt/author-note-preset-sources.regression.ts`.

Named preset sets switch several presets at once. A set is a name plus a list of preset ids,
stored as one JSON array in `app_settings` under `author-note-preset-sets` and served by
`GET`/`PUT /api/author-note-presets/sets`; the `PUT` replaces the whole list. The panel shows
sets as a chip row above the preset list. A set is on when all its presets are enabled, and its
chip is highlighted. Clicking an off chip adds the set's presets to the chat's
`activeAuthorNotePresetIds`; clicking an on chip removes them, except presets another on set
still holds. An on set that is a subset of the clicked one holds nothing, since nothing tells
whether it was turned on itself. `+` saves the presets enabled now as a new set, and the `⋯`
toggle turns the next chip click into update, rename, or delete. Sets are snapshots: a chat never
records which set it came from, so editing a set changes no chat. Both rules are
`isAuthorNotePresetSetActive` and `toggleAuthorNotePresetSet` in `packages/shared`. Ids of
deleted presets are ignored on both sides; a set emptied by deletions is never on, while one
saved empty is on when nothing is enabled and clears the chat when clicked.

Sets live in `app_settings` because a new table would need registering in both
`FILE_BACKED_TABLES` and the launcher's `SHARDED_TABLES` copy. Chat settings profiles still carry
`activeAuthorNotePresetIds`, so applying a profile from the settings drawer also replaces a
chat's enabled presets.

Upstream files patched for sets: `ChatRoleplayPanels.tsx` (the chip row), `en.json` (17
`ui.chat.authornotespanel.*` keys), and `e2e/author-notes.e2e.ts` (a third test). Matching and
list validation are covered in `author-note-presets.regression.ts`.

Each note also carries a message role: System, User, or Assistant, picked beside the depth for
the chat note (`ChatMetadata.authorNotesRole`) and for each preset (a `role` column on
`author_note_presets`). Missing or unrecognized values read as System through
`normalizeAuthorNoteRole`, and the file store fills the column default for older rows on load,
so neither the chats nor the table need a migration or a `STORAGE_VERSION` bump. System is still
subject to the preset's Post-Processing Messages: under Apply,
`appendNonLeadingSystemMessagesToLastUser` sends any system message after the first chat turn as
user, so the panel says so while System is selected. Preset rows show a role badge for User and
Assistant. Upstream files patched: `chat.ts`, `ChatRoleplayPanels.tsx`, `en.json` (5 keys), and
`e2e/author-notes.e2e.ts` (a fourth test, which reads the role back from a dry run). The lane
pins role normalization and what Apply does to each role.

Popped out of Chat Settings, the panel fills its window: the note box takes whatever height the
window gains, and below its four starting rows the window scrolls instead. This uses upstream's
`Drawer` `fill` prop (#7788), set only on the Author's Notes section, so other popped-out sections
keep their look. At narrow widths the depth and role controls wrap as label-and-field pairs.
Upstream files patched: `ChatRoleplayPanels.tsx` and `e2e/author-notes.e2e.ts` (a fifth test,
which resizes the window).

### Peek Prompt shows where each sampling parameter came from

A sampling parameter passes through the preset (roleplay-style chats only), connection defaults,
chat Advanced Parameters, scene forcing, Claude model rules, per-parameter send
switches, Custom Parameters, provider rules, and a fallback connection. Nothing showed the
outcome, so a top_p set to 0.95 could reach the model as 1 with no way to tell which layer did it.

Every saved reply now carries `generationInfo.parameterTrace`. For temperature, max tokens, top_p,
top_k, min_p, both penalties, reasoning effort, and verbosity it records the value handed to the
provider, the layer that set it, the send switch and the layer that set that, and the path and raw
value found in the request body actually sent. Agent requests made through `completeAgentCall`
record the same shape in `agentTraces` on the reply's swipe, one entry per request, with every
member of a batch listed. Peek Prompt replaces the sampler pills with a table and a Main, Agents,
Both filter, remembered per browser as `parameterTraceView`. Replies saved earlier keep the pills.

`ChatOptions.onRequestBody` fires just before the first `llmFetch` of each OpenAI, Anthropic, and
Google request, after Custom Parameters and sampler stripping. Consumers keep only the sampler
fields (`extractSentParameters`), never the prompt. `fallbackOptions` wraps the callback to name
the fallback connection, and a rate-limit retry fires it again, so the last request wins. The
Claude and Grok subscription providers never call it and show as not observable. Direct
`chatComplete` calls outside the agent executor are not traced: game tool planning, automatic
summaries, illustrator prompts, captioning, selfies, turn-game bots, and group responder selection.

Layer labels are added beside the overrides in `resolveGenerationProviderRuntime`, leaving the
override lines as upstream wrote them; `storedParameterSources` repeats their presence tests. Agent
labels come from `agentParameterSources`, which mirrors `resolveAgentTemperature` and the max-token
caps. An agent retry replaces saved traces that include a re-run agent and keeps the rest.
`completeAgentCall` also accepts bare progress descriptors, as Advanced Memory passes; those calls
are never traced.

Upstream added its own source tracking (`parameterSources` as plain strings) for the connection
editor's **Effective** line. The fork keeps its typed trace, and the `POST /generate/parameters`
resolver in `services/generation/parameter-preview.ts` is rebuilt on `resolveGenerationParameterRuntime`,
mapping each trace layer onto upstream's `generationParameters.source.*` labels. Upstream moved that
resolver out of `routes/generate/parameter-preview-route.ts` (e959d95428); the route is upstream's
unchanged. Professor Mari's `chat.effective` (#10221) reads the same resolver.

Upstream then built a second resolver, `resolveGenerationParameters`, so agent and package calls
could send the connection's saved parameters (#7131, `services/generation/agent-generation-parameters.ts`).
Only the fork's resolver survives: that module calls `resolveGenerationParameterRuntime`, and the
Codex Default rule (`keepsCodexDefaultEffort`, labelled `default`) and Codex's unsent null effort
were ported into it, so dry run and Peek Prompt match `/generate` for Codex. Its connection-only
baseline passes `reasoningEffort: undefined`, meaning nothing chose a level yet, which
`GenerationParameterInitial` allows and `resolveGenerationProviderRuntime` turns into `null`.
`agentParameterSources` labels the connection's saved values (`config.generation`) as
`connection`, and thinking room added to an agent's budget as `agent rule`.

Patches to upstream files: `packages/shared/src/types/chat.ts`, `packages/shared/src/types/agent.ts`,
`packages/server/src/services/llm/base-provider.ts`,
`packages/server/src/services/llm/connection-fallback-provider.ts`, the OpenAI, Anthropic, and
Google providers, `packages/server/src/services/generation/generation-parameters.ts`,
`packages/server/src/services/generation/provider-generation-runtime.ts`,
`packages/server/src/services/generation/parameter-preview.ts`,
`packages/server/src/services/agents/agent-progress.ts` (the original body is now
`observeAgentCall`), `packages/server/src/routes/generate.routes.ts`,
`packages/server/src/routes/generate/multi-swipe-candidates.ts`,
`packages/server/src/routes/generate/retry-agents-route.ts`,
`packages/server/src/routes/chats.routes.ts`,
`packages/client/src/components/chat/PeekPromptModal.tsx`,
`packages/client/src/components/chat/chat-area.types.ts`, `packages/client/src/hooks/use-chats.ts`,
`packages/client/src/stores/ui.store.ts`, and `packages/client/src/localization/locales/en.json`.

Covered by `scripts/regressions/prompt/parameter-trace.regression.ts`.

### Chat parameters follow the connection unless the chat says otherwise

A chat's Advanced Parameters saved the whole send-switch map and every edited value on first edit,
and New Chat setup, saved wizard defaults, chat profiles, and game creation saved full snapshots.
Chats stopped following their connection without saying so: a top_p of 0.95 on the connection
could reach the model as the provider default because a copied chat switch was off.

Each chat parameter now has a state, stored as top-level chat metadata `chatParameterOverrides`:
Connection (follow the layers below the chat), Override (use the chat's value), or Off (send
nothing). Sampling parameters, both prefills, thinking tags, and managed numeric parameters have all
three; Post-Processing and Service Tier have Connection and Override. The chat's Custom Parameters
JSON still merges with the connection's and stays in `chatParameters`. The connection editor keeps
its two-state Send switches.

`resolveGenerationParameterRuntime` resolves start values, the roleplay preset, the connection, game
setup (game chats), the chat's remaining `chatParameters`, scene values, then the chat's overrides,
managed parameters, the model's output cap in Game, and Claude model rules. Scene values therefore
sit below a chat's Override and Off. Game mode forces nothing (upstream #6511). Main generation, Peek Prompt's dry run, and game side calls read the same overrides; the
dry run now uses the live route's start values and resolver.

`GET /api/generate/parameter-baseline` resolves the layers below a chat, for a saved chat or for
choices New Chat setup has not saved yet. The panel shows each value and its source in a locked
field ("0.95 · from connection", "1 · from preset", "1 · app default", "game mode", "scene"). Off
strikes through a value only when one would really be sent, otherwise it reads "Not sent in this
chat".

The panel offers only the settings the connection's request builder sends, read from upstream's
`relevantGenerationParameters` with the effort the chat would send, and draws its effort and
verbosity buttons from upstream's `reasoningEffortChoices` and `verbosityChoices`, as the connection
editor does. With no single connection (a random pool, or none chosen) every setting is offered.

Existing chats: `migrateLegacyChatParameters` runs at startup. Saved sampling values and switches are
dropped; other saved fields equal to what the connection side would send become Connection, and the
rest become overrides. Until it runs, `effectiveChatParameterOverrides` reads those fields as
overrides. Chat profiles and saved wizard defaults strip sampling values when read, and game creation
no longer copies connection and setup values into the chat. Save as Connection Default writes the
chat's overrides to the connection and clears them; Reset to Defaults clears both chat keys.

New files: `packages/shared/src/utils/chat-parameter-overrides.ts`,
`packages/server/src/services/generation/parameter-baseline.ts`,
`packages/server/src/services/generation/legacy-chat-parameter-migration.ts`,
`packages/server/src/routes/generate/parameter-baseline-route.ts`,
`packages/client/src/components/ui/ParameterSourceControl.tsx`, and
`packages/client/src/hooks/use-parameter-baseline.ts`.

Patches to upstream files: `packages/shared/src/index.ts`, `packages/server/src/app.ts`,
`packages/server/src/services/generation/provider-generation-runtime.ts` (the parameter layers are
now a pure `resolveGenerationParameterRuntime`), `packages/server/src/routes/generate.routes.ts`,
`packages/server/src/routes/generate/dry-run-route.ts`, `packages/server/src/routes/game.routes.ts`,
`packages/server/src/services/prompt/assembler.ts` (exports `parsePresetParameters`),
`packages/server/src/services/storage/chat-presets.storage.ts`,
`packages/client/src/components/ui/GenerationParametersEditor.tsx`,
`packages/client/src/features/chat-settings/sections/AdvancedParametersSection.tsx`,
`packages/client/src/components/chat/ChatSettingsDrawer.tsx`,
`packages/client/src/components/chat/ChatSetupWizard.tsx`,
`packages/client/src/lib/chat-wizard-defaults.ts`, `packages/client/src/lib/generation-parameter-errors.ts`,
`packages/client/src/hooks/use-connections.ts`, `packages/client/src/hooks/use-presets.ts`,
`packages/client/src/hooks/use-custom-generation-parameters.ts`,
`packages/client/src/localization/locales/en.json`, `docs/prompts/generation-parameters.md`,
`docs/TROUBLESHOOTING.md`, `docs/chats/sending-and-streaming.md`, `e2e/core-flows.e2e.ts`,
`e2e/prompt-controls.e2e.ts`, and `e2e/issue-sweep-settings.e2e.ts`.

Covered by `scripts/regressions/prompt/chat-parameter-overrides.regression.ts` and
`scripts/regressions/prompt/parameter-trace.regression.ts`.

### A re-run Character Tracker gives the user their avatar

`retry-agents-route.ts` passes the user identity to the tracker effects, as normal generation does, so
a tracked character with the persona's name takes the persona's avatar and crop instead of an initial
or a similarly named library character. The crop travels in `agentContext.memory._personaAvatarCrop`
beside upstream's `_personaAvatarPath`. Covered by
`scripts/regressions/characters/character-identity.regression.ts`.

### Multiswipe: several alternatives per turn, agents deferred until you pick

One turn can now produce up to 4 alternatives in a single request, whether it is a regenerate or
a message the user just sent. Candidate 1 streams and saves exactly like a stock turn; candidates
2..N are generated sequentially and appended as silent swipes (`chats.addSwipe(..., silent)`), so
the active swipe and the message row never move while the tail runs. The existing swipe chevrons
then browse the spread.

Upstream declined the feature because multi-swipe "would work terribly with agents", which is
accurate for the obvious implementation: `AgentContext.mainResponse` is a single string anchored
to one `(messageId, swipeIndex)`, agents sharing a provider and model are batched into one call
built from `agents[0]`'s context, and post-processing side effects (Discord mirroring, lorebook
writes, chat metadata, music, illustrations) are not idempotent. Running them per candidate would
multiply those; running them once against an arbitrary candidate would attach wrong results.

So this fork defers instead. During a multiswipe request **no** parallel or post-processing agent
runs. Every candidate swipe carries a `multiSwipe` marker in its extra listing the agent types
that were skipped. Committing to a swipe clears **that swipe's** marker and replays exactly those
agents against it through the existing `POST /api/generate/retry-agents`, which already rebuilds
the full agent context from storage and anchors to the message's active swipe. Running agents that
never ran is an established path here: `manualTrackers` already strips tracker agents from the
pipeline for the same reason. Committing happens automatically inside `generate()` when the chat
moves forward (send, continue, or regenerating a different message), and on demand from the
"Agents pending" badge or the message's gesture menu. The marker is persisted, so a reload
mid-decision still finalizes.

Markers are per swipe, not per run. Alternatives the user did not commit to keep theirs
indefinitely, which is what keeps swipe semantics equal to stock: a swipe is either agent-coherent
or visibly pending. Clearing the whole run at the first commit would leave the other candidates as
text with no tracker, game, or expression state, so browsing to one and sending would advance the
story on that text while the injected agent context still described the committed candidate.
`setActiveSwipe` already mirrors a swipe's extra onto the message row, so browsing to an
un-agented candidate resurfaces its marker with no extra plumbing.

Agents run only at commit boundaries: sending or continuing from a swipe, or clicking the badge.
Navigating between swipes never triggers them, which keeps browsing a spread free of both dialogs
and surprise side effects. There is no staleness cutoff, because reaching a commit boundary is
deliberate at any age and `resolveRetryAgents` already drops agent types deactivated since the
defer; the marker's `createdAt` is recorded should one ever be wanted.

Sequential rather than a provider-side `n`: Anthropic, the Claude and Grok subscription
providers, and the local sidecar expose no multi-candidate parameter, and a single streamed
generator cannot be demultiplexed per candidate. Repeating one prompt is also the ideal
prompt-cache case. The run holds the chat's generation slot until every candidate is saved, which
falls out of ordering alone: the loop sits inside `generateForCharacter`, and
`assistant_message_ready` (which releases the roleplay composer, nulls the client abort
controller, and starts TTS) is only sent after that function returns.

A new turn fans out onto the message it creates. `resolveMultiSwipeCount` originally returned 1
for anything without a `regenerateMessageId`, on the reasoning that a new turn has no message to
append swipes to. That was never true of the code: the non-regenerate save branch ends at
`chats.createMessage`, which always inserts swipe row 0, so the `savedMsg`/`savedSwipeIndex` pair
the tail needs already existed. Dropping that gate, and the matching one on the tail's own `if`,
is the core of the change; the only difference from a regenerate is that candidate 1 owns swipe 0
instead of sitting after a pre-existing original, so the tail starts at index 1 rather than 2. Without it, multiswipe was
unreachable until the chat already held an assistant message to reroll, which is exactly the
first turn where picking between openings is most useful.

Two fresh-turn side effects had to be suppressed, because a regenerate never reached them and
candidate 1 is provisional until the user picks:

- The Discord webhook mirror. Posting is irreversible and the user is being shown N options, so a
  fanned-out send posts nothing rather than publishing a candidate they may discard. Marked
  `ponytail:` in place: the upgrade path is posting the committed swipe from the finalize route,
  which would need the webhook config and an already-posted guard taught to it.
- The Professor Mari fetch follow-up, which re-runs the entire generation up to twice more. Since
  `isMultiSwipe` is computed per request, each follow-up would have fanned out too, turning one
  send into three spreads and up to twelve generations. Same treatment the automatic roleplay
  summary already had, for the same reason.

The repeated-Conversation-response discard is a knowing gap rather than a suppression: it guards
candidate 1 only, so a tail candidate on a new conversation turn may repeat an earlier reply. That
is a weak option in the spread, not corrupt state, and the user can pick another swipe.

Off by default. Settings > General > Input & Editing > "Multiswipe reroll options" sets the cap;
at `1` (Off) nothing changes anywhere. Above that, right-click (long-press on touch) the send
button, the regenerate button, or the create-next-swipe chevron for the count menu. A plain click
is always a single candidate.

The gesture itself is one hook. `useMultiSwipeCountMenu` owns the right-click, the long-press
timer, the suppressed follow-up click, and the menu, and knows nothing about what a count is used
for; `useMultiSwipeRegenerateMenu` and `useMultiSwipeSendMenu` are thin adapters over it. That
split is what let the send button reuse the gesture without touching the regenerate path, and it
is why the file is now `MultiSwipeMenu.tsx` rather than `MultiSwipeRegenerateMenu.tsx`. Which
counts a surface may offer moved to `multiSwipeCountOptions` in `multi-swipe-policy.ts`, shared by
both adapters and directly testable; it applies only the one exclusion visible from a chat alone
(game mode), leaving the request-level matrix to the server, which re-clamps regardless. Both
composers thread an optional `candidateCount` through their own `handleSend` into every branch
that actually generates, so the empty-input "generate the next reply" path fans out too; branches
that only create rows (manual response order, slash commands, the presence-delayed conversation
path) never do.

While the active swipe still holds a marker, an "Agents pending" pill sits beside the swipe
control and runs the deferred agents when clicked. It is suppressed while that message's own
spread is still generating, where the progress pill speaks for it instead. Like the existing
manual agent-retry buttons, it has no client-side double-fire guard: two fast clicks can start two
retry-agents runs, because `activeAgentRuns` tracks runs for aborting rather than rejecting
concurrent ones. Worth fixing server-side for every manual trigger at once, not just this one.

Deliberate scope limits: game mode and group individual mode force a count of 1, because
save-time map parsing and per-swipe game-state snapshots do not replay at finalize, and because
individual mode writes one message per speaker. Continue, impersonate, turn-game bot turns, and
tool-call generations are single-candidate for the same class of reason. Conversation commands,
`<ooc>` blocks, and spatial directives inside candidates 2..N are stripped and logged, never
executed, since finalize replays agents rather than commands. Per-candidate agent execution (the
opt-in "re-roll agents on every swipe" mode) is not implemented.

Roleplay commands split by what they do. Whispers, notes, memories and documents only store text, so
a candidate keeps them in its own swipe's `roleplayCommandActivity` and they apply once it is picked.
Sounds, pictures, videos, music, HTML, rolls, combat, interruptions and DMs start work, so they are
stripped and logged. `keepsRoleplayActivity` repeats candidate 1's permission checks from the command
loop in `generate.routes.ts`; re-check it when upstream changes that loop. Candidates also carry
`roleplayPrivateContext`, which keeps their reasoning out of later prompts.

Upstream's Advanced Memory splits a new Roleplay reply at scene and POV breaks into one message per
part (#7481, `save-generated-reply.ts`). A multiswipe turn is not split, because its alternatives
are swipes of one message: `generate.routes.ts` passes `advancedMemoryEnabled && !isMultiSwipe`
to `saveGeneratedReply`. A swipe of a split reply's earlier part keeps only the text before the
first break; candidates 2..N do the same through the sanitizer's `firstSceneOnly`.

New files: `packages/shared/src/utils/multi-swipe.ts`,
`packages/server/src/routes/generate/multi-swipe-candidates.ts` (the candidate loop, the gating
guard, and a display-only sanitizer),
`packages/server/src/routes/generate/multi-swipe-finalize-route.ts`,
`packages/client/src/lib/multi-swipe-policy.ts`, `packages/client/src/hooks/use-multi-swipe.ts`,
`packages/client/src/stores/multi-swipe.store.ts`, and
`packages/client/src/components/chat/MultiSwipeRegenerateMenu.tsx`.

Patches to upstream files: `packages/server/src/routes/generate.routes.ts` (six modified lines,
listed below, plus four insertions: the import, the count guard, the hoisted `mainChatOptions`
declaration, and the candidate-loop call), `packages/server/src/routes/index.ts`,
`packages/shared/src/schemas/chat.schema.ts` (`candidateCount`),
`packages/shared/src/types/chat.ts` (`MessageExtra.multiSwipe`),
`packages/client/src/hooks/use-generate.ts`,
`packages/client/src/lib/message-cache-reconciliation.ts`,
`packages/client/src/stores/ui.store.ts` (no persist version bump: zustand merges persisted
state over the initial state, so stores written before the field fall back to the off default,
and `roleplay-streaming.regression.ts` pins the current `version:` line),
`packages/client/src/components/panels/SettingsPanel.tsx`, and the message chain
(`ChatArea.tsx`, `ChatMessage.tsx`, `SwipeJumpControl.tsx`, `ChatConversationSurface.tsx`,
`ChatRoleplaySurface.tsx`, `ConversationView.tsx`, `ConversationMessage.tsx`,
`ConversationMessageShared.tsx`, and the Bubble/Grouped/Line layouts).

The `generate.routes.ts` edits are deliberately small, because that file is 10k lines and
upstream rewrites it constantly. Re-check these after every sync:

- `holdForTextRewrite` gains `!isMultiSwipe`, which is what keeps every rewrite-hold behavior
  and the transient `postProcessingPending` payload consistent from one edit.
- The `provider.chat(initialProviderMessages, {...})` options literal is captured into
  `mainChatOptions` so candidates reuse candidate 1's exact options. The literal body is
  byte-identical; only the two frame lines changed, so upstream edits to option fields still
  merge cleanly. `mainChatOptions` is declared `null` above the tool-call branch and set only by
  the plain streaming path, which is why tool-call generations stay single-candidate.
- The parallel-agent gate, `hasPostProcessingAgents`, and the automatic roleplay summary each
  gain `!isMultiSwipe`. Note the gate is on `hasPostProcessingAgents`, not on `hasPostWork` or
  its `if`: `agent-activation.regression.ts` pins both of those by source shape, and with the
  three inputs already false the derived expression is false anyway. The summary guard sits
  outside the `hasPostWork` block and needs its own.
- `persistChatMacroVariables` writes the turn's chat-variable changes to every candidate swipe,
  not only candidate 1's. Upstream records them per swipe and replays them when the active swipe
  changes; with candidate 1 alone holding them, browsing to another candidate undid every
  `{{setvar}}` the shared prompt ran. The candidate indices come from the run summary, keyed by
  message id. Covered by `scripts/regressions/chat/multi-swipe-chat-variables.regression.ts`.
- Candidates carry candidate 1's saved `lorebookTimingChanges` through `sharedSwipeExtra`, read
  from candidate 1's saved swipe so a stale reroll's `null` comes through too. Upstream records
  lorebook timing per swipe (#10245) and replays it on swipe change; without the copy, browsing to
  candidate 2..N undid the turn's sticky, cooldown and delay state. Same lane.
- Every fork use of the abort signal reads `generationSignal`, which also carries the multiplayer
  room's cancellation. `abortController.signal` still compiles, so a revert would be silent.

Covered by `scripts/regressions/chat/multi-swipe-generate-route.regression.ts`, which drives the real
`POST /api/generate` against a mock OpenAI-compatible provider and asserts the whole wiring: three
sequential provider calls, two silent swipes behind an unmoved active swipe, markers on every
candidate, and `candidateCount: 1` producing byte-for-byte stock behavior with no multiswipe
events and no marker, plus a new turn fanning out onto the message it just created (four provider
calls, swipes appended at 1..3 behind an unmoved active swipe 0, markers on all four) and an
ordinary send leaving no marker at all. Plus `multi-swipe-candidates.regression.ts` (silent appends against real
file-backed storage, per-candidate extra, abort mid-loop, partial and total failure),
`multi-swipe-gating.regression.ts` (the count matrix, the sanitizer, marker round-trips),
`multi-swipe-finalize.regression.ts` (the finalize route through a real Fastify app: committing a
browsed-to candidate leaves its siblings marked, a marked sibling never makes a committed swipe
look pending, browsing back to an unchosen candidate re-exposes and then commits its own agents,
and a committed swipe is not re-marked when the user switches away), and
`multi-swipe-client-state.regression.ts` (commit triggers, the explicit `multiSwipe: null` that
finalize writes reading as committed, swipe-count cache merging, and the count options each
surface offers including the game-mode exclusion). The browser wiring has its
own fork-owned spec, `e2e/multi-swipe.e2e.ts`, kept out of `core-flows.e2e.ts` so it never
conflicts on a sync: it asserts the count menu appears from the setting, that the chosen count
reaches the request, that appended silent swipes become visible on the swipe control, that a plain
click still rerolls exactly once while the menu is armed, that the pending badge replays the
deferred agents against the message it sits on and then disappears, and that right-clicking send
in a chat holding no assistant message at all sends the typed text with the chosen count and no
regenerate target. That last spec needs a connection on the chat, because `ChatInput.handleSend`
refuses to send without one, a guard the regenerate specs never meet since they call `generate()`
directly. Its `seedClient` also retires both first-run overlays through localStorage: the
onboarding tour and the What's New modal both cover the composer, and dismissing either by
clicking persists to the shared server and changes what sibling specs load into.
Note the setting rides the existing server settings sync (`pickSyncedSettings`), so it outlives a
browser context; a spec cannot assume it is off just because that context never set it.

### Tracker presets

Every character card carried its own `trackerCustomFieldDefaults` and `rpgStats.pools`, and there
was no way to give a whole library the same tracker layout short of editing each card. A new
global `tracker_presets` table now holds reusable layouts: character text fields, character stat
bars, persona text fields, and persona stat bars. `app_settings.activeTrackerPresetId` selects one
app-wide and `ChatMetadata.trackerPresetId` overrides it per chat.

A preset is a base layer, never a replacement. One chain runs identically for characters and the
persona: `preset -> card -> live tracker state`. `mergeTrackerNamedEntries` puts preset rows first
so every card lays out identically, and later layers win a collision, so card values beat preset
values and a value the chat already tracks beats both. Applying is therefore additive and
idempotent: pressing Apply twice, or mid-chat, never resets a tracked value.

The card layer is read inside the service rather than inherited from
`seedNewRoleplayChatTrackerDefaults`, which runs only at chat creation and character-add. Without
it the two halves diverged: Apply on an existing chat picked up persona card edits, because that
branch reads the persona row directly, but not character card edits. Cards are read only, never
written.

Preset stats deliberately ignore a card's `rpgStats.enabled` toggle, the one intentional break in
the symmetry, because that toggle defaults off and is untouched on most libraries; gating on it
would make preset stats a no-op exactly where they are wanted. A card's own stats still respect
it.

Seeding is the whole mechanism, not a convenience. `buildLoreBlock` in `agent-executor.ts` emits
`Configured RPG pools` and `Configured persona stat bars` but has no custom-field equivalent, so
the tracker agent learns a text field exists only by seeing it in current tracker state.

Persona cards gained tracker text fields, which had no card-level equivalent before: the tracker
rendered `PlayerStats.customTrackerFields` but they could only be added by hand, per chat. They
ride inside the existing `personaStats` JSON blob rather than a new `personas` column, because
every stage on that column already passes unknown keys through: `normalizePersonaStats` and its
siblings are spread-first, `personaStatsSchema` is `.passthrough()`, and `mari-db.service.ts`
already lists `personaStats` among its structured fields. Their editor block sits in `PersonaStats`
in `components/cards/CardStatsSection.tsx`, since upstream folded the persona editor into one card
editor (73a1a442dd), and saves through the card route as `extensions.personaStats.fields`.

The persona half reads the chat's player card from either library (`chatPlayerCardId`:
`personaCharacterId` before `personaId`). A Personas card brings its `personaStats` bars and fields;
a Characters card played as the player brings its `trackerCustomFieldDefaults` and, with RPG Stats
on, its pools, read the way the character half reads a cast card. A card moved to the other library
keeps its id in the chat and reads as its new library.

Upstream's Character Tracker **Default custom fields** (#10303) coexist with presets. Presets seed
the chat's cast with values, stats and persona rows at chat creation, character-add and Apply; the
Default custom fields add empty named fields only to characters the tracker sees for the first
time, such as discovered NPCs, plus a prompt line asking for them. A later Apply can duplicate a
field name that differs only in case or spacing.

Application runs from `services/tracker/tracker-preset.service.ts`, kept out of `chats.routes.ts`
on purpose. That file is upstream-owned and actively edited, and `buildRoleplayTrackerDefaultCharacters`
was last touched by an upstream review commit, so the fork's only lines there are two calls to
`applyTrackerPresetToChat` plus the metadata read, and the two auto-adopt learning calls in the
`PATCH /:id/game-state` handler (one before the write, one after). The card-owned seeding pass is
untouched and still runs first; the preset layers under whatever it wrote.

`trackerPresetId` is deliberately not validated in the `PATCH /chats/:id/metadata` route, to add no
lines to that upstream-hot handler. `readChatTrackerPresetId` is the guard instead: anything that
is neither a non-empty string nor `null` degrades to "inherit the global selection", so a bad
value cannot disable presets for a chat.

New files only, apart from four small patches: `packages/shared/src/types/chat.ts`
(`ChatMetadata.trackerPresetId`), `packages/shared/src/types/persona.ts` (`PersonaStatsConfig.fields`),
`packages/shared/src/utils/custom-tracker-fields.ts` (`comparableTrackerName` extracted from the
existing dedup rule, plus `mergeTrackerNamedEntries`), `packages/server/src/routes/chats.routes.ts`,
`packages/server/src/db/file-backed-store.ts` (table registration only, no `STORAGE_VERSION` bump
since new tables are additive), `packages/client/src/components/panels/SettingsPanel.tsx` (one mount),
and `packages/client/src/components/cards/CardStatsSection.tsx`.

Covered by `scripts/regressions/roleplay/tracker-presets.regression.ts`, which runs the routes and the
service against real storage and pins the additive merge, idempotent re-apply, chat override
versus global fallback, persona seeding, a Characters card played as the player, and the cleared
pointer on delete.

**Adopt tracker rows automatically.** An app setting (`trackerAutoAdoptFields`) that removes the
preset from the loop entirely: new Roleplay chats are seeded from a learned row list
(`trackerAdoptedRows`, the same four lists as a preset), folded in as an extra layer. Add a field
once in any chat's tracker panel and every later chat starts with it; delete it in any panel and
new chats stop getting it. The list is shown and editable under the toggle in Tracker preset
settings, through `GET`/`PUT /api/tracker-presets/adopted-rows`.

The list is learned from manual edits, never from tracker state. `PATCH /api/chats/:id/game-state`
is the one path panel and HUD edits take; agent, seeding, and preset writes go straight to storage.
`prepareTrackerRowLearning` reads the snapshot the PATCH is about to overwrite, and once the write
lands `foldManualTrackerEdit` compares row names: a name that appears on a character present before
and after the edit is learned, one that disappears is forgotten. Characters the edit adds or removes
are skipped and `clearOverrides` edits are ignored, so Clear and character deletion never empty the
list. Only `manual: true` writes count, and only while the setting is on. Values are not learned:
fields start blank and bars start full.

Tracker state cannot be the source. Every seeded chat's first snapshot carries the adopted rows, the
tracker agent keeps every field it sees, each message gets its own snapshot, and agent runs merge
over the chat's earlier snapshots (`mergeTrackerStats`). A scan of recent snapshots therefore
re-adopts its own output, and a row inside the scan window can never age out.

Adoption is a layer inside the existing pipeline rather than a second path: learned rows are
appended behind whatever a selected preset already names, so an explicit preset keeps its layout
order and starting values, and with no preset selected the learned rows stand alone. The chain
stays `preset -> learned -> card -> live state`.

Worth knowing why this matters at all: the stock Character Tracker prompt (the `character-tracker`
capability package) ends with "Do not add, rename, or remove custom fields", so the agent never
creates a custom field, it only echoes existing ones. Rows enter tracker state because a person
added one in the panel or something seeded it. That is why seeding is the mechanism rather than a
convenience.

Covered by `scripts/regressions/roleplay/tracker-adopted-rows.regression.ts`, which drives learning through
the real PATCH route: seeded rows are never learned, a deletion sticks while other chats still hold
the row, Clear leaves the list alone, and an explicit message target compares against that swipe's
snapshot rather than the newest one.

**Build from this chat.** The preset editor can derive its rows from a chat's live tracker:
`GET /api/tracker-presets/from-chat/:chatId` reads the latest game-state snapshot and returns the
union of `presentCharacters[].customFields` keys, `presentCharacters[].stats` names,
`playerStats.customTrackerFields`, and `personaStats`, which is a 1:1 map onto a preset's four
lists. Deterministic rather than model-driven on purpose: the tracker agent's accumulated output
already names every field, and those names must match the tracker prompt exactly, so a generated
guess would be strictly worse than reading what is there. Field values are dropped and stat bars
reset to full, because mid-story play state is not a default for every future chat. The button
only appends rows the draft does not already name, so pressing it twice is a no-op and it never
rewrites a hand-tuned value. Pure read; the user still saves explicitly.

**Random stat colors.** A stat bar added in the tracker panel or the preset and learned-row editors
starts with a random color from `lib/random-stat-color.ts`: any hue, saturation 65-85 and lightness
55-65, so every roll reads on both themes. Each stat row in those editors has a dice button that
re-rolls its color. The panel's adds used `var(--primary)`, which fails the `#rrggbb` pattern the
preset and learned-row schemas require, so a learned stat lost its color; a hex starting color
survives learning. Patches two upstream files, `features/tracker-panel/hooks/use-tracker-mutations.ts`
(`addPersonaStat`) and `features/tracker-panel/hooks/use-character-card-mutations.ts`
(`addCharacterStat`), one line each. Covered by `scripts/regressions/roleplay/random-stat-color.regression.ts`.

`tracker_presets` is registered in both table lists: `FILE_BACKED_TABLES` in
`db/file-backed-store.ts` and the hand-maintained `SHARDED_TABLES` copy in
`scripts/protect-launcher-data.mjs`, which `launcher/format-guard.regression.mjs` pins
`deepEqual`, order included. Adding this table is what surfaced that `author_note_presets` had
never been registered there, fixed separately; see that commit for why the omission loses data.
Every future table added to `FILE_BACKED_TABLES` needs the same entry at the same position.

### Nested tracker data from custom Character Tracker prompts

A custom Character Tracker prompt can define a schema richer than
`PresentCharacter`: clothing layers with heel type and height, body state, action traces. The
agent's output was already persisted verbatim into the game-state snapshot, but only
`customFields` and `stats` were ever read back, so everything else rendered nowhere and vanished
on any turn the agent omitted it. Confirmed against a live snapshot whose character carried six
prompt-defined top-level keys alongside an empty `customFields`.

`packages/shared/src/utils/tracker-extras.ts` makes those keys first class. Every key not in
`KNOWN_PRESENT_CHARACTER_KEYS` is an "extra", a JSON tree that is rendered, edited, locked, and
preserved on omission. A denylist rather than a required `extras` container, because prompts
already in use emit their schema at the top level of each character and a container would break
every one of them.

Three rules, each pinned by `scripts/regressions/roleplay/tracker-extras.regression.ts`:

- **Preserve on omission**, matching `customFields`. A key the agent stops mentioning keeps its
  previous value. Arrays take their length from the agent, which is authoritative about list
  membership, but surviving elements merge by index so an element's unmentioned sub-keys persist.
- **Lock by dotted path**, reusing the existing lock-key scheme:
  `characters.id:nova.extra.clothing.footwear.0.heel_height_cm`. Locking a container freezes its
  subtree. The `extra` namespace segment keeps a prompt-defined key named `stats` clear of the
  real stat locks, and segments are URI-encoded so a dot inside a key cannot fracture the path.
- **Edit immutably**, cloning only the touched spine, with add and remove for array members. A new
  row copies the first element's shape with its leaves blanked rather than being an empty object
  the agent has to infer.

`CharacterTrackerExtras.tsx` renders the tree generically, driven by the data rather than by any
schema, since the shape belongs to the user's prompt. Numbers stay numbers on edit so a heel
height does not silently become a string.

Patches to upstream files, 39 added lines and no deletions across three:
`packages/shared/src/utils/tracker-field-locks.ts` (extras lock application inside
`mergeCharactersWithLocks`), `packages/server/src/routes/generate/generate-route-utils.ts`
(extras merge inside `preserveTrackerCharacterUiFields`, so both the post-turn and re-run paths
get it), and `CharacterTrackerCard.tsx` (one mount). `tracker-extras.ts` keeps its own copy of the
private `encodeSegment` from `tracker-field-locks.ts` rather than importing it: that module
imports this one, and closing the cycle risks a bundler TDZ failure. The regression pins the two
encodings equal.

Both upstream patches are verified by mutation: removing either the merge or the lock application
fails the lane.

Follow-up, after the first render landed and the tree proved unreadable against real prompt output:

- **Empty containers are skipped.** A prompt that re-emits the same always-present empty lists each
  turn painted one chevron over nothing per key. `isEmptyTrackerExtraContainer` hides them at render
  time only; the merge still carries the key forward.
- **Typography comes from the list wrapper**, matching `CHARACTER_CUSTOM_FIELD_LIST_CLASS`. The
  per-row `text-[0.5625rem]` resolved against the panel's reduced root size and landed near 6px,
  which read as blank space next to the card's own rows.
- **Rows stack under 176px** and split into label/value columns above it, on the container-query
  breakpoint the card already uses, so a long key is not truncated into a fixed fraction of a
  narrow card.
- **Default open state follows subtree size** via `countTrackerExtraLeaves` rather than depth, so a
  40-leaf `body` stays folded while `clothing` unfolds.
- **Array rows borrow their own descriptive field** (`item`/`name`/`title`/`label`/`type`) instead
  of rendering as a bare ordinal.
- **`FeaturedCharacterTrackerCard.tsx` gained the mount it was missing.** Only the compact card
  rendered extras, so a featured character showed none of the data the API returned. This is a
  fourth upstream file patched.

### Tracker panel width and density become independent

`trackerPanelSizeProfile` picked both the panel's pixel width and its type scale, so widening the
panel enlarged its text instead of showing more of it. That is also why a resize handle would have
been pointless: more width bought nothing.

Width and density are now separate persisted settings. `packages/client/src/lib/tracker-panel-size.ts`
is a new store-free module holding the whole model -- clamping, preset pairing, legacy migration --
so it is unit-testable (`ui.store.ts` touches `localStorage` at module load and cannot be imported
from a regression) and so the upstream-hot store shrinks to re-exports plus state.

- The three profiles survive as one-click presets that set both fields. `resolveTrackerPanelPreset`
  returns null once the user drags off a preset, so no button falsely claims to be active.
- Width range is 240-640px, deliberately wider than the 280/340/420 presets. On a computer the
  window's own width writes it.
- Persist migration v95 -> v96. The old `migrate` ended with an unconditional
  `delete persisted.trackerPanelWidth` from when upstream removed free width; leaving it would have
  wiped the new field on every rehydrate, so it is gone.
- The server-synced blob had the same leftover. `use-settings-sync.ts` (an upstream file) converted
  a synced `trackerPanelWidth` into `trackerPanelSizeProfile` and deleted the width, so the width
  never reached another device. It now calls `migrateSyncedTrackerPanelSize`, which migrates legacy
  keys only when present and otherwise clamps the width.

Pinned by `scripts/regressions/roleplay/tracker-panel-size.regression.ts`, mutation-verified.

### Thoughts read at the size of the fields beside them, and stop being cut off

Thought text sized itself fluidly against its own container with `cqw`, and picked the step from the
text's length: `getThoughtTextFit` returned a bigger font for a short thought than a long one. So a
bubble never matched the mood, appearance and outfit rows around it, and two thoughts on different
characters did not match each other.

All four detail values now share `TRACKER_DETAIL_TEXT_CLASS`, keyed on the card's own container
rather than on text length or the panel-width preset. Measured on the compact card: outfit and
thoughts both 13.81px, previously 13.81 against a length-dependent value.

Both bubbles also capped their height and hid the overflow, so a long thought was simply cut:
`max-h-[2.95rem]` on the compact one, `max-h-[3.25rem]` on the floating one. Both caps are gone. The
floating bubble keeps a ceiling, but as `max-h-[min(22rem,calc(100vh-2rem))]` with `overflow-y-auto`,
so it stays on screen and scrolls rather than truncating.

Line budget follows the card, matching what the fields already do: the compact bubble clamps with
`TRACKER_DETAIL_VALUE_CLAMP_CLASS` because two cards share a grid row and one long thought would make
its neighbour tall too; the featured bubbles are unclamped, because that card owns its width.

`FEATURED_FIELD_TEXT_CLASS_BY_PROFILE` is deleted with the rest of it, which removes the last of the
featured card's type sizing keyed off `TrackerPanelSizeProfile`.

### Placeholder tracker rows can be filtered out

A tracker prompt emits a fixed schema, so a field that does not apply comes back as a placeholder
rather than absent. Footwear on a barefoot character is six rows of `-`, `brak` and `0` that say
nothing, and a wide schema fills the card with them.

`trackerBlankValues` is a user-editable list of values that read as "nothing here". The list is the
user's rather than a shipped one on purpose: placeholder conventions live in their prompt and follow
its language, and no built-in set covers `brak`. Defaults are the language-neutral placeholders (a
hyphen, a double hyphen, an em dash, `n/a`, `none`, `null`); an empty or whitespace-only value is
always blank with no configuring.

Matching is whole-value after trim and lowercase, never substring, so `brak` does not also hide
`brakuje`. Numbers match only when listed, so a real `0` on a heel height or a charge count survives
the defaults and collapses only once the user adds `0` themselves.

Blankness cascades: a container whose every descendant is blank is itself blank. That is what turns
the six-row footwear group into nothing rather than into six empty rows, and it reuses the renderer's
existing "no visible children" path rather than adding a parallel one.

**Edit mode reveals them.** Without that a placeholder could never be typed over, which would make
the filter a trap. It composes with the read-only edit mode from the previous entry.

Scope is extras and custom fields, the prompt-authored surfaces where placeholders happen. Stat bars
are left alone: they are gauges rather than rows, and `0` is meaningful there.

The setting lives in the UI store, not server app settings: nothing about the stored data changes, so
it is a display preference and rides the existing settings sync. Its editor sits beside the
auto-adopt toggle in Tracker preset settings.

One consequence worth knowing: a newly added custom field has an empty value, so it disappears when
edit mode is switched off until something is typed into it.

`scripts/regressions/roleplay/tracker-blank-values.regression.ts` covers the predicates directly, including
the footwear case both with and without `0` in the list, plus that edit mode reveals blank rows and
that the lookup Set stays memoized, since it is passed down the extras tree past a memo boundary.
Verified in a browser: a custom field with an empty value renders in edit mode and not outside.

### Tracker rows are read-only until edit mode

Every tracker value used to be editable all the time, while "add mode" gated only the `+ Add row`
affordances. The mode therefore guarded the harmless action and left the destructive one -- typing
over a value -- permanently live, and the add rows appeared whether or not the mode was on.

`TrackerEditMode` drops `add` for `edit`, which turns on inline editing and reveals the add rows
together. `delete` stays its own mode so a row cannot be removed by mistake while editing. The
toolbar button keeps its position and becomes a pencil.

The gate rides `TrackerLockContext`, which every tracker surface already consumes, rather than a new
prop through the twenty call sites that pass `lockMode` by hand. `InlineEdit` and `InlineNumber` read
it themselves.

One subtlety worth keeping: both check `editMode === false`, never `!editMode`. Both controls are also
used by `RoleplayHUDPanels`, which sits outside `TrackerLockProvider` and so reads `undefined` --
under a truthiness check that would silently make the HUD read-only. The regression lane pins the
explicit comparison, and pins that the lock toggle is still checked before the read-only gate so lock
mode keeps working.

Verified in a browser: inside edit mode, one add row and one live input; outside, zero of each.

The four retired `...AddMode` catalog keys are removed from `en.json`, `ko.json` and `zh-Hans.json` --
a locale carrying a key `en.json` lacks fails `check-locales` as an unknown key.

The nested-extras `+ Add row` was the one add control the mode did not govern: it was gated on the
node being an array and nothing else, so it showed in every mode and had done since extras shipped.
`CharacterTrackerExtras` never received `addMode`. It does now, through the shared section tail, so
one gate covers both card layouts. An audit of the other six `AddRowButton` sites and the quest
objective button found them already gated; the regression lane pins all of them.

Still to do: hide and lock remain their own toggles. Folding them into edit mode as per-row buttons
needs hidden-field keys for the world, persona, quest and inventory surfaces, which only have lock
keys today.

### Featured card fields size to their own content

The previous entry stopped the compact card truncating, but the featured card kept cutting off, for
two reasons that only its layout had.

**Every field was forced to the same height.** `FeaturedFieldList` set
`gridTemplateRows: repeat(N, minmax(0, 1fr))` as an inline style, so an empty mood tile stood as tall
as a nine-line appearance and the details column ran three times longer than its content. Measured:
mood 146.5px against 17px of actual content. Being an inline style, it beat every class, which is why
`align-content`, `grid-auto-rows` and a definite minimum all failed to move it. Rows are `auto` now
and pack with `content-start` -- mood drops to 27.5px and the long fields keep their full height.

**The details column was capped at the portrait height.** `h-[9rem] max-h-[9rem]` plus
`overflow-hidden` down the chain, with `items-center` on the tiles, so a long value was sliced at the
top _and_ the bottom rather than merely truncated. The column now has no fixed height, the tiles are
top-aligned, and the card's own grid row keeps it at least as tall as the portrait.

**No clamp on featured values.** The compact card keeps `TRACKER_DETAIL_VALUE_CLAMP_CLASS` because two
cards share a grid row, so one long field makes its neighbour tall too. The featured card owns its
width, so it shows the value in full.

`TRACKER_PROFILE_PORTRAIT_FRAME_STAGE_MIN_CLASS` is added beside the existing `_MAX_` constant;
`PersonaInventoryPanel` still uses the max form, so its portrait stage is unchanged.

Verified in a browser with a long Polish appearance and outfit: the details column grows from 179px
to fit, neither field clips, and the empty mood tile no longer inflates. The regression lane pins that
the featured list has no `gridTemplateRows` and that only the compact card clamps.

### Detail fields flex, and the persona resolves a tracker portrait

Two changes that make a single unified Character Tracker prompt -- one that lists the user's persona
as a present character -- work as well as it should.

**Mood, appearance and outfit truncated to one line.** `CompactCharacterField` gated wrapping on a
`readable` prop wired to `hasDenseContent` (`stats.length > 0 || customFields.length > 0 || addMode`),
so a detail value only wrapped when the card _also_ carried stats or custom fields. That is backwards:
the sparse card is the one with room to spare. Anything longer than a word or two was cut off with no
way to read it in place, and a fixed `h-3.5` / `h-4` on the value would have clipped a wrap anyway.

Detail values now always wrap, from a min-height rather than a fixed one, with the line budget in one
shared `TRACKER_DETAIL_VALUE_CLAMP_CLASS`. The budget follows the _card's_ container width, not the
panel-width preset -- `FeaturedCharacterFields` still keyed its 2-or-3 line count off
`TrackerPanelSizeProfile`, which is the width/density coupling the size split removed.

Measured in a browser: the value box goes from a fixed 15px to 93px on a long outfit, `white-space`
from `nowrap` to `normal`, `text-overflow` from `ellipsis` to `clip`. Compact cards sit two to a grid
row, so a 420px panel gives each card roughly 200px and lands it on the middle (6-line) tier; the
8-line tier is for single-column and featured cards. Six lines is about 180 characters of outfit.

Still bounded rather than unbounded, deliberately: compact cards share a grid row, so one verbose
field would make its neighbour tall too. Raising `TRACKER_DETAIL_VALUE_CLAMP_CLASS`, or dropping the
clamp from it entirely, is a one-line change if a prompt legitimately needs more.

**The persona had no tracker portrait.** Avatar enrichment (`fillAvatars` in
`services/generation/agent-result-effects/character-tracker.ts`) walks the chat's character cards,
then stored NPC avatars, never the wider library. A persona is neither, so a persona tracked as a
present character fell back to the initial placeholder. It is now matched by normalized name -- the
tracker agent emits names -- and slots between the chat card and the stored NPC portrait: a card in
this chat stays more specific than the persona, but the persona beats an NPC portrait saved under
the same name. `avatarCrop` follows the same order.

This was the one practical obstacle to folding the persona into the Character Tracker prompt instead
of building persona/character parity in code. Seeding already covers both sides
(`collectAdoptedTrackerRows` gathers `personaFields` and `personaStats`), but the persona path has no
row-level preserve-on-omission and no nested extras -- tracking the persona as a character sidesteps
both rather than duplicating them.

`scripts/regressions/roleplay/tracker-field-flex.regression.ts` pins the clamp's three rising tiers, that
neither card truncates a detail value or reintroduces a fixed row height, and the position of the
persona avatar lookup in the chain. Verified non-vacuous by restoring `truncate`.

`character-tracker.ts` and both card files are upstream-edited.

### One changed character no longer re-renders every card

Measured with the repo's own `mari-perf` diagnostic, six characters present, adding a seventh:

|        | Cards that re-rendered | Card renders |
| ------ | ---------------------- | ------------ |
| Before | 7 of 7                 | 8            |
| After  | 1 of 7                 | 2            |

The six untouched cards were re-rendering their whole subtree -- portrait, stats, custom fields and
the recursive extras tree -- on a patch that changed none of them. The waste scales with the cast,
and issue #3104 is a freeze report from chats running the tracker agents.

Four independent causes, all of which had to go together. Any one left in place restores the full
fan-out, and none of them fails visibly:

1. **The card map built four closures per card per render.** `onUpdate`, `onRemove`,
   `onToggleFeatured` and `onUploadAvatar` were fresh identities every time, so a `React.memo` on the
   card would have compared them, found them different, and re-rendered anyway. `useCallback` is not
   available in a `.map`, so the index moved into memoized `CompactCharacterCardSlot` /
   `FeaturedCharacterCardSlot` components that build their own callbacks from index-taking parents.
2. **The lock context churned every render.** `normalizeTrackerFieldLocks` allocates on every call
   and `TrackerDataSidebar` called it unconditionally, so `TrackerLockProvider`'s memoized value
   changed identity every render. Context updates bypass `React.memo` entirely, so this alone would
   have made the memo boundaries measure as zero improvement. `useStableRecord` now holds both lock
   records at their previous reference while their content is unchanged.
3. **`StatIconLookup` was rebuilt every render.** It returned a bare object literal, and it is a prop
   on every card. It is an API over moving state rather than a derived value, so it is now memoized
   with no dependencies and resolves against a single `latest` ref at call time.
4. **The character mutations closed over the rendered snapshot.** `updateCharacter`,
   `removeCharacter` and the featured-card toggles listed `presentCharacters` (or a `Set` rebuilt
   from chat metadata) in their dependencies, so every patch changed their identity. They read those
   through refs now. That is equivalent rather than approximate: a card that did not re-render holds
   the same character object the ref does, because a changed object would have re-rendered it.

The memo boundary is the slot, not the card. Same effect, and it keeps the change out of
`CharacterTrackerCard.tsx` and `FeaturedCharacterTrackerCard.tsx`, which upstream edits often.

`contain-intrinsic-size` moves from `10rem` to `auto 10rem`. The bare value is a fixed guess for a
card whose height varies with its stats, custom fields and extras, so off-screen cards reserved the
wrong space and the list jumped as they scrolled in. `auto` reuses each card's last rendered height
and keeps the `content-visibility` saving.

Both cards keep a permanent `useRenderTimer` under the existing `// [#3104 diagnostic]` convention.
To re-measure: `localStorage.mariPerfVerbose = "1"`, reload, and watch the `[mari-perf]
tracker-card:<n>` lines while a tracker turn streams. It is inert unless that key is set.

`shallowRecordEqual` moves to `lib/shallow-record-equal.ts`; `use-tracker-mutations.ts` had its own
copy and `useStableRecord` needed the same thing.

`scripts/regressions/roleplay/tracker-render-cost.regression.ts` pins all four causes plus the containment
placeholder, and covers `shallowRecordEqual` directly. Verified non-vacuous by removing a memo
boundary, which fails the lane.

The prop-drilling-to-selectors item from the plan was dropped. The props `TrackerSectionList` passes
are mostly stable store values already; the churn came from the four causes above, so converting
them would have carried a large merge cost against upstream-edited files for no measured gain.

Three stale assertions from earlier fork phases were fixed in the same pass, each a real failure this
work surfaced rather than caused:

- `roleplay-streaming.regression.ts` pinned `version: 95` in `ui.store.ts`; three tracker migrations
  have since taken it to 98.
- `open-issues.regression.ts` expected a migrated `trackerPanelTextSize` of `s`; the default became
  `l` when the size steps widened.
- The `desktop Tracker scales into either Roleplay gutter` e2e spec seeded `trackerPanelSizeProfile`,
  which is no longer persisted, and asserted a font size that predates the independent Text size
  axis. It now seeds `trackerPanelWidth` plus `trackerPanelPlacement: "scale"` -- the mode it
  actually covers -- and reads `--tracker-text-scale` instead of hardcoding it.

Every file except the three new ones is upstream-edited, so a merge can revert these call sites. The
memo boundaries and the ref reads are the parts that fail silently if lost, which is what the
regression lane is for.

### Character cards share one section tail and one set of mutations

`CharacterTrackerCard.tsx` and `FeaturedCharacterTrackerCard.tsx` each carried their own copy of
`updateCustomField`, `addCustomField`, `removeCustomField` and `addCharacterStat`. The copies had
already drifted: the compact `removeCustomField` typed its working object `Record<string, unknown>`
while the featured one cast at the `onUpdate` call, and the featured card kept a thoughts-only
specialisation of the compact card's generic hidden-field toggle.

That duplication had already shipped a bug. `CharacterTrackerExtras` was mounted in the compact card
only, so a featured card rendered none of the nested data the tracker agent had already stored.

Two new files own what was duplicated:

- `hooks/use-character-card-mutations.ts` -- the four handlers, the extras write, and the
  hidden-field toggle. Lock and hidden-field updaters come from `TrackerLockContext` rather than
  arguments, since both cards already consume that context.
- `components/character-card/CharacterCardSections.tsx` -- custom fields then nested extras, the two
  sections that trail the card body in both layouts. A third trailing section can now only be added
  once. Per-variant chrome sits in three `Record<CharacterCardVariant, ...>` tables in that file, so
  the compact and featured styling are read side by side.

Stats deliberately stay out of the shared tail. The featured card places its `StatList` inside the
portrait grid rather than after the body, so sharing it would mean parameterising layout, not
sharing it.

Two behaviour changes fall out of unifying:

- Featured custom-field values now honour the readable density (`twoLinePreview` at expanded width)
  instead of always scrolling one line on hover. The featured card's own extras already used that
  expression; its custom fields had simply never been given it.
- Hiding a field keeps its value (upstream #10269): `toggleFieldHidden` sets only the hidden flag and
  the lock, and the server leaves hidden fields out of prompts (`compactPresentCharactersForHiddenFields`).
  The fork-only `CollapsedCharacterRow.tsx` applies the cards' rule to mood, showing a hidden one only
  in hide mode; `CharacterTrackerPanel.tsx`, an upstream file, passes it `characterIndex` for the
  hidden-field key. The row also honours the Character Tracker field switches (#10303).

Net line count is roughly flat -- 342 lines leave the two cards, 331 arrive in the two shared files.
The win is that each behaviour exists once, not that there is less code.

`scripts/regressions/characters/character-card-sections.regression.ts` pins the de-duplication: both cards mount
the shared tail, neither mounts `CharacterTrackerExtras` or renders field rows itself, neither
re-declares a handler, and hiding never calls `onUpdate`. Verified non-vacuous by reintroducing the
original bug, which fails the lane on the extras assertion. `roleplay/tracker-character-collapse`
pins the collapsed row's hidden-mood rule.

Both card files are upstream-edited, so a merge can revert the call sites. The two new files are
fork-only and cannot collide.

### Clearing trackers now actually clears them, plus a global reset

"Clear trackers" wrote an empty snapshot and stopped there, which does not retire anything: every
tracker run merges its output over `characterTrackerHistory`, built from `getRecent(chatId, 100)`, so
a field the prompt stops emitting is restored from history on the very next turn. The button looked
like it worked and did not.

- **Per chat.** The menu action now deletes the chat's snapshots via `DELETE /chats/:id/game-state`
  before writing the cleared state, behind a destructive confirm. Messages are untouched. The client
  side is `useClearTrackers` in `hooks/use-agent-activity.ts`, an upstream file. Upstream later added
  its own confirm; the fork's `clearTrackersConfirm` opens with upstream's question ("Clear all
  trackers for this chat?") so upstream's `core-flows.e2e.ts` finds the dialog.
- **Globally.** Settings gains "Reset all tracker data", which posts the existing admin expunge with a
  new narrow `trackers` scope. The `chats` scope already dropped `game_state_snapshots`, but it takes
  every message and chat with it, which is not what retiring a tracker schema needs.

The use case is switching a tracker prompt to another language: without a purge the old field names
survive forever through the merge, so the panel ends up bilingual.

Pinned by `scripts/regressions/roleplay/tracker-data-reset.regression.ts`, mutation-verified that the per-chat
purge stays scoped to its chat.

Note for anyone writing a regression here: `createFileNativeDB()` takes test hooks, not a path. It
reads `FILE_STORAGE_DIR`, so a directory passed as its argument is silently ignored and the real
install is opened instead. The writer lease refused that here, but only because a server was running.

### Thought bubbles follow the text-size control

Thought text is sized fluidly against its own container with `cqw`, as six hardcoded `clamp()` values
in inline styles rather than Tailwind classes, so the token migration did not reach it. It stayed at a
fixed size at every step of the Text size control, and at XL it rendered _smaller_ than the rows
around it: 14.9px against 15.9px.

Each clamp is now multiplied by the same two scales the tokens use, which keeps the fluid
container-query behaviour and restores the ~1.4x ratio the bubble was designed to have against a row.
Measured across the control: 13.8 / 16.4 / 19.3 / 22.3px against rows of 9.8 / 11.7 / 13.8 / 15.9px,
where before it was 14.9px at all four.

`WorldEditableTile` also sizes itself in JS, but reads the inherited computed size, so it already
followed the tokens.

### Tracker panel reflows instead of shrinking its text

The panel adapted to a narrow gutter by scaling type down, floored at 0.65. Measured on a 1600px
viewport that produced 6.2px labels; at 1500px the gutter is 89px and nothing readable fits at any
size. It also made the resize handle pointless, because more width bought bigger glyphs rather than
more content.

Three changes, chosen from an interactive width explorer built for the decision:

- **Reflow.** `lib/tracker-row-layout.ts` holds one label/value grid shared by the compact card, the
  featured card, and the nested extras tree: stacked below 176px, tight two-column to 259px, roomy at
  260px+. Narrowing now costs columns, not legibility.
- **Text size**, a four-step S/M/L/XL control in the panel header beside the width control, default L.
  Spacing and line clamps ride along, so one control moves the whole card. There is deliberately no XS:
  it would land near 7.6px labels, the state this work exists to fix.

  Both ends of the scale are anchored to measured numbers rather than picked by feel. The panel's row
  token is `0.625rem` and the app's default root is 17px, so S (0.925) lands at 9.8px. XL is 1.5, which
  puts row text at 15.9px, level with the 16px chat body (`chatFontSize` default) -- XL previously
  stopped at 13.3px and read as smaller than the prose beside it. The middle steps are geometric, so
  every press is the same proportional jump.

The nine-rule font-size allowlist in `globals.css` is gone. It matched literal Tailwind class strings
such as `[class~="text-[0.5625rem]"]`, so it silently missed any size not listed -- `0.4375rem`,
`0.5rem` and `0.875rem` were all in use and none of them scaled. Type now comes from one token per
size on the panel root, each multiplied by the user's text scale and by `--tracker-panel-font-scale`,
which nothing sets any more and so stays 1:

    --tracker-fs-0-5625: calc(0.5625rem * var(--tracker-text-scale) * var(--tracker-panel-font-scale))

88 occurrences across 25 files moved onto those tokens. `rem` rather than `em` on purpose: the extras
tree nests arbitrarily deep and `em` would compound at every level.

A token resolves where it is declared, and an undeclared one leaves `font-size` invalid, so the text
silently inherits its parent's size. The HUD's agent activity rows use `TRACKER_TEXT_ROW` outside the
panel, so the tokens are declared on `:root` at scale 1 and again on the panel at its Text size.

Text size is also a row in Settings → Appearance → Roleplay → Tracker Panel, below Desktop size.

How the panel sits beside the chat is now the desktop window's job; see "The desktop Tracker Panel is
a floating window".

Persist migration v96 -> v97 folds the short-lived density setting into the text scale
(compact/standard/comfortable -> S/M/L). Width presets set width only now; pairing them with a text
size would re-conflate the axes this work separated.

### The desktop Tracker Panel is a floating window

On a computer the Tracker Panel was a fixed aside pinned to one edge of the chat, placed by its own
top calculation, gutter measurement and resize handle. It could not be moved, and once it floated
over the chat column its top cleared the HUD row but not the bubble row, so the chat's control
bubbles sat on its header.

It now renders through `FloatingWindow` like Chat Settings
(`features/tracker-panel/components/TrackerPanelWindow.tsx`): moved by its title bar, resized from
any edge, pinned by default so a press in the chat leaves it open, and remembered per chat. Its
window id is the existing `TRACKER_PANEL_BUBBLE_ID`, so `TrackerPanelBubble` stays its button. An
unplaced window opens full height on the chosen side, below the chat's top controls and the bubble
row. The phone sheet and the pop-out to a separate browser window are unchanged.

The window's width is the panel's width setting, which picks the size profile its sections lay out
by. A resized window writes the setting; a preset (Settings, or the header's size button) resizes a
placed window. A ref on the last mirrored value keeps the two from feeding back into each other.

The window root carries `mari-tracker-panel` and the accent ring the aside had, so the border still
follows the app's accent animation. AppShell sets `--tracker-panel-overlay-clearance` to the window's
width while it is open, which is what upstream's Chat Settings window and control bubbles read to
open beside a right-side panel instead of under it; without it, Chat Settings opened under the
window and the window covered the Tracker Panel dice.

Removed with the aside: the dock/float/scale placement setting (`trackerPanelPlacement`, dropped
from persisted and synced settings), the "Dock Tracker Panel to edge" toggle with its search and
omnibar entries, the tracker resize handle, and the column-room and HUD clearance variables. Upstream
components read those with a `0px` fallback, so they are left as they are.
`lib/tracker-panel-layout.ts` is back to upstream's version.

`e2e/tracker-panel-window.e2e.ts` replaces `e2e/floating-tracker-panel.e2e.ts`: an unplaced window
clears every chat bubble at 1024px and 1440px, the title bar moves it and the place survives a
reload, and window width and the width setting follow each other both ways. Six upstream tests of the
edge-docked panel and of the column making room for it are listed in `e2e/fork-excluded-tests.ts`
for the desktop projects; phones keep the sheet, so their runs stay.

Two fixes found while testing the window on scrubbed data (see "Sandbox instance on scrubbed
data"):

- **Agent activity rows were flush with the window edge.** They are bare text, unlike the bordered
  tracker cards, and the panel variant's `px-1` left 4px; `TrackerAgentActivitySection` now insets
  them.
- **World tiles split words at narrow widths** ("RECORD / ED"). `WorldValueText` shrinks its type to
  a line limit, but measured with `overflow-wrap: anywhere`, so a split word counted as fitting. The
  fit now measures with normal wrapping and also requires no sideways overflow; it falls back to
  splitting only for a word too long to fit at the smallest scale.

Patches upstream files: `AppShell.tsx` (the aside replaced by the window), `ui.store.ts`,
`SettingsPanel.tsx`, `settings-registry.ts`, `omnibar-settings-toggle-bindings.ts`,
`WorldEditableTile.tsx`, `e2e/core-flows.e2e.ts` (a removed setting in a seed) and
`roleplay-streaming.regression.ts`, whose AppShell source assertion now checks for the window.

### Branches can be read without switching to them

Branch rows in the Chat Branches drawer (Chat Settings) showed only a name and a timestamp, and every
new branch is named "New Branch", so siblings were told apart by opening each one. Each row now shows
its message count and the newest visible line with its speaker (`ChatBranchTail`, reading the same
four-message `useChatMessagePeek` window as the sidebar hover peek), plus a preview button. A button
above the list opens the same browser on the active branch.

The browser (`components/modals/ChatBranchBrowserModal.tsx`, modal type `chat-branch-browser`)
lists the branches beside a transcript of the selected one. The transcript pages backwards 30
messages at a time through `useChatTranscriptPreview`, keyed under `messagePeek` so a finished
generation refreshes it, and inside a `flex-col-reverse` scroller so it opens at the newest message
and holds its place as older pages load. A divider marks the branch point (`branchMessageId`), and
the header names the parent branch. Below `sm` the list and transcript are separate screens.

Branch dates in the drawer and the browser come from `getChatActivityTime` (last message, then
creation), the same value `orderBranches` sorts by. Upstream's drawer printed `updatedAt`, which
`setActiveChatId` bumps through `POST /chats/:id/touch` on every open, so switching between
branches restamped each one with the time it was viewed.

Patches to upstream files: `packages/client/src/features/chat-settings/ChatBranchesPanel.tsx`,
`packages/client/src/components/layout/ModalRenderer.tsx`, `packages/client/src/hooks/use-chats.ts`,
and `packages/client/src/localization/locales/en.json`.

Covered by `scripts/regressions/chat/chat-branch-preview.regression.ts`.

### Branches can be searched and promoted to chats

SillyTavern imports put every chat file of a character in one group, so a group can hold hundreds of
branches named after the time their file was created.

- **Search.** The Chat Branches drawer and the branch browser search the text and names of the whole
  group (`useBranchSearch`). It is the Search All Chats engine with a `groupId` filter, one excerpt per
  branch for the 100 most recent matches. Opening a match goes to that message.
- **Rows.** A generated name (`isGeneratedBranchName`) gives up the title to the last-activity date.
  Both lists are windowed: every row reads its own tail and count, which sent 965 requests for a group
  of 319 and ran into the rate limit.
- **Promote.** `POST /chats/group/:groupId/promote` moves a branch, with the branches made from it, out
  of the group under a new name. Nothing is copied. `branchParentChatId` stays, because capability
  packages read it. Game groups are refused: their sessions find each other through the group.

Patches to upstream files: `ChatBranchesPanel.tsx`, `packages/client/src/lib/chat-display.ts`, `en.json`,
and on the server `routes/chats.routes.ts`, `routes/chat-insights.routes.ts`,
`services/chat-insights/chat-insights.service.ts` and `services/storage/chats.storage.ts`, plus
`scripts/regressions/chat-global-search.regression.ts`.

Covered by `chat/chat-branch-promote`, `chat/chat-branch-preview` and `chat-global-search`.

### Sync with upstream, 2026-12-13

568 upstream commits, merge base `df475515be`, through `de8c0d4ca7`. v2.5.3 on both sides; storage
format 12 to 13 (chat summary entries in their own table, #10640; no fork writer returns them). 181
overlapping files, 58 conflicts. Upstream moved logic out of route files and into `platform/`, so most
fork patches followed their code into files no conflict pointed at.

- **Moved with upstream's refactors.** `author_note_presets` and `tracker_presets` register in
  `db/file-table-rows.ts` (#10730); without them every generation throws `Unsupported table`, and only
  `launcher/format-guard` notices. `holderPid` and `pidDefinitelyExited` live in
  `platform/writer-lease.ts` (#10695), the web search settings file in `platform/env.ts` (#10684),
  `TTS_SOURCE_IDS` in `services/backup/profile-rows.ts` (#10736), and the audio test and model-list
  branches in `services/connections/connection-tests.ts` (which takes `db`) and the `/:id/models`
  route (#10742).
- **Retired names.** `game.routes.ts` reads `trimmedStringOrNull` (#10661) and the NanoGPT music poll
  uses `sleep` (#10653). `services/tts/tts-endpoints.ts` re-exports upstream's `isNanoGptBaseUrl`,
  `openAiVoiceUrl` and header helpers, so upstream's host check applies to the fork's TTS paths.
- **Saves report failure.** `ConnectionDefaults.tsx` returns `setRole(...)`, so the picker's "now uses"
  toast waits on the save (ad1655636a); `BuiltinTtsDetail.tsx` awaits `onChange` the same way.
  `use-tts.ts` takes #10553's queued `/tts/config` writes without the optimistic Voice job write.
- **Message actions (5767ae4d6d).** Upstream's pinned bar and More menu render inside the fork's
  extracted bars. Regenerate keeps the multiswipe gesture, Attach is a More action (`attach` in
  `message-action-pins.ts`, unpinned by default) picked through `lib/pick-files.ts`, the voice item
  opens takes through `MessageAudioMenuWindowButton`, and the chunk counter renders outside the bar.
  Tap-to-reveal (#10589) stays off while a message speaks.
- **Trackers.** `use-stat-icons.ts` keeps upstream's persona pools key (ed105fbb5e) inside the fork's
  memoized lookup.
- **Voice job.** Upstream's "Choose a model" shows in `VoiceJobSettings` only while speech is off, and
  its four Voice job e2e tests drive the fork's per-connection surface.
- **Gates.** `node-imports:check` and `helper-copies:check` run in `pnpm check` beside
  `dev-ports:check`; the fork's six private `isRecord` copies import the shared helper.
- **Kept out.** `settings-registry.ts` keeps the `tracker-replace-hud-icons` deletion, and 29 catalog
  keys the fork deleted stay deleted although upstream reworded them. `connections-panel-controls` is
  gone upstream (#10619), so no lane pins audio's Max requests per minute.
- **Restored.** The job labels read "Voice" and "Dictation", as upstream made them in 631659a34d. An
  earlier sync kept the old "Voice (Text to Speech)" and "Dictation (Speech to Text)" in `en.json`, so
  the settings dialogs carried names upstream's specs never look for.
- **Multiswipe spec.** `e2e/multi-swipe.e2e.ts` seeds the store through `seedUIState` and
  `isolateSyncedUISettings`. Its hand-written v95 blob missed the fixture's defaults, so the chat window
  introduction covered the composer on fresh data, and a sibling spec's synced settings replaced the
  seeded candidate count.
- **Excluded.** Upstream's `a narrow Connections page keeps Connections pinned...` (186a341294) opens
  the "On this device" PocketTTS row the fork removed, so it joins `REPLACED_DESIGN_TESTS`.
- **Lanes.** `group-prompts` and `speaker-tag-grammar` expect `<speaker name="...">`,
  `profile-import-native-marker` imports from `platform/profile-import-staging.ts`, and
  `characters/import-name-conflicts` covers persona Replace. Upstream's `chat/chat-profile-bulk-apply`
  seeds temperature as `chatParameterOverrides`. `localization-key-literals` reads a literal that
  prefixes catalog keys as a key builder (`KEY` in upstream's `composer-command-forms.ts`).
- **Tracker line height.** The persona stats field editor in `PersonaInventoryPanel.tsx`
  (ed105fbb5e) takes the tracker font scale and a unitless line height, as
  `roleplay/tracker-line-height-scale` requires of every tracker surface.

Patches in upstream files from this sync: `file-table-rows.ts`, `writer-lease.ts`, `env.ts`,
`runtime-config.ts`, `profile-rows.ts`, `connection-tests.ts`, `connections.routes.ts`,
`generate-route-utils.ts`, `game.routes.ts`, `generative-audio-providers.ts`, `speaker-segments.ts`,
`markdown-code.ts`, `message-action-pins.ts`, `ConnectionDefaults.tsx`, `BuiltinTtsDetail.tsx`,
`ChatMessage.tsx`, `ConversationMessageActions.tsx`, `ConversationMessageGrouped.tsx`,
`MessageActionButton.tsx`, `use-stat-icons.ts`, `PersonaInventoryPanel.tsx`, `build-heap.mjs`,
`playwright.config.ts`, and the lanes `group-prompts`, `chat-profile-bulk-apply`, `settings-grouping`,
`add-connection-voice`. `multi-swipe.e2e.ts` is the fork's own.

### Sync with upstream, 2026-12-07

395 upstream commits, merge base `a81b2274b5`, through `272e6cede7`. v2.5.3 and storage format 12 on
both sides. 100 overlapping files, 34 conflicts.

- **One card editor (#10276, #10315, #10323).** `PersonaEditor.tsx` is gone upstream; the persona
  Tracker Custom Fields block moved into `PersonaStats` in `CardStatsSection.tsx` (see "Tracker
  presets"). Preset seeding reads the player from either library (#10211, #10219).
- **Parameter preview (e959d95428).** The fork's resolver moved with upstream's into
  `services/generation/parameter-preview.ts`; see "Peek Prompt shows where each sampling parameter
  came from".
- **TTS script editor and takes (#10351).** `playMessageTTS` and `TTSScriptModal` pass the resolved
  `audioConnectionId`, the synthesis `policy` and `concurrency`, and `hasCachedAudio` checks under the
  connection's identity; without them every new take rolled back as evicted. The takes key prefix is
  `chat-voice-line-v3:`, matching `tts-dialogue.ts`. `buildMessageTTSVoiceRequests` keeps the options
  object with `fastFirstChunk`.
- **Full endpoint URLs and Own speech server (#10204).** `openAiVoiceUrl` lives in
  `services/tts/tts-endpoints.ts` and is re-exported from `tts.routes.ts`; `openai.provider.ts` and
  `audio-connection-catalog.ts` build their URLs with it. Upstream's #10193 cases moved to
  `tts/tts-provider-registry`; `tts-audio-connection-source` stays deleted.
- **Local voice servers.** Upstream's exemption of OpenAI-compatible voice from
  `TTS_LOCAL_URLS_ENABLED` (c0ce56a1cf) is not taken: `url-policy.ts` stays the one policy.
  `tts-local-voice-server` asserts that `false` refuses openai and ElevenLabs on a LAN address while
  loopback still speaks.
- **Connection editor (#10254).** The Advanced grid's media gate also admits audio
  (`!isMediaGenerationProvider || isAudioProvider`), so audio keeps Max requests per minute;
  `connections-panel-controls` pins it.
- **Voice job.** Upstream's new `useMigrateVoiceJob()` call in `useJobsHasAttention` (#10353) is
  dropped with the rest of the Voice job migration (see the 2026-11-18 sync).
- **Hidden tracker fields (#10269)** keep their value; see "Character cards share one section tail
  and one set of mutations".
- **Multiswipe.** Candidates carry candidate 1's `lorebookTimingChanges` (#10245); see the
  Multiswipe section. `generate.routes.ts` keeps the fork's `mainChatOptions` capture before
  upstream's `replyStart` (#10327).
- **Game setup.** Upstream's audio "Add account" button lives in `GameAudioSetupSection.tsx`, where
  the fork moved the wizard's audio step.
- **Kept out.** `assembler.ts` drops upstream's choice-variable loop (the fork resolves them in
  `buildPresetVariables`). The chat transcript export takes upstream's `personaPromptFields` and
  drops `groupScenarioOverrideText`, which `buildChatMacroContext` derives.
- **Music tiles (#10205).** The Add window maps every `GENERATIVE_AUDIO_SOURCES` entry to a Music
  tile, so the fork's NanoGPT gets one; `MUSIC_SERVICE_NAMES` in `create-connection/shared.tsx` names
  it, where upstream's two-way ternary labelled it "Own music server". `connection-add-adaptive`
  lists the fork's four tiles.
- **Lanes.** `capability-gm-verbs` counts 21 (one fork migration call, two map routes gone upstream).
  `mari/chat-app-data` seeds the chat's Top P as `chatParameterOverrides`, since the fork reads no
  sampler values from `chatParameters`.

Patches in upstream files from this sync: `CardStatsSection.tsx`, `CharacterTrackerPanel.tsx`,
`parameter-preview.ts`, `ChatMessage.tsx`, `TTSScriptModal.tsx`, `tts-audio-takes.ts`, `ChatArea.tsx`,
`tts-roleplay-speaker-extractor.ts`, `ConnectionEditor.tsx`, `ConnectionDefaults.tsx`,
`create-connection/shared.tsx`, `marinara.importer.ts`, `chats.routes.ts`, `generate.routes.ts`, and
the lanes `tts-script-and-takes`, `tts-local-voice-server`, `connections-panel-controls`,
`connection-add-adaptive`, `mari/chat-app-data`.

### Sync with upstream, 2026-12-03

578 upstream commits, merge base `55a7274a25`, through `a81b2274b5`. v2.5.3 on both sides, storage format
11 to 12. 92 overlapping files, 29 conflicts.

- **Card store (#10025, #10073, #10144, #10169).** Personas move into `characters` with their ids
  unchanged, so voice-cast rows, chats and presets keyed by persona id still match. The import overwrite
  path is scoped by library (see "Importing a name you already have"). `tracker-preset.service.ts`
  reads persona tracker fields from `data.extensions.personaStats`.
- **Narrator source (#9975).** Carried as a connection in Voice casting; see "The narrator source is
  a connection in Voice casting". Upstream's TTS card picker and `tts-source:` values are not taken.
- **Author's notes on agent retry.** Retry passes the fork's combined note text with upstream's
  `authorNotesDepth`, so agents place the whole block at the chat note's depth, as the main generate
  path does.
- **Ported by hand.** Upstream's `savedConnectionMaxTokens` (#10028) takes the fork's
  `GenerationParameterRuntime`. `capability-agent-lorebook.service.ts` keeps `buildChatMacroContext`
  beside upstream's `withActiveSwipes`.
- **Dev ports (#10054).** Upstream now reads `VITE_PORT` from `.env`; `dev-ports:check` no longer pins
  the old `resolveDevProxyPort` body.
- **Lanes.** `scene-participants` expects `<speaker name="Al">` where a merged turn re-writes an encoded
  tag through `formatSpeakerTag`; cut replies keep the model's own spelling. The manual Illustrator
  case in `agent-tracker-context` reads `<current_game_state>`, the block upstream's shared writer
  (#10146) now emits.

Patches in upstream files from this sync: `retry-agents-route.ts`, `agent-generation-parameters.ts`,
`marinara.importer.ts`, `st-character.importer.ts`, `tts.routes.ts`, `use-generate.ts`, `ChatMessage.tsx`.

### Sync with upstream, 2026-11-30

758 upstream commits, merge base `52abdf1e1d`, through `55a7274a25`. v2.5.2 to v2.5.3, storage format 11 on
both sides. 133 overlapping files, 41 conflicts.

- **Spoken macros (#9602).** Upstream moved ChatMessage's TTS block below `displayMacroContext`; the
  fork's effective-config block moved with it, `spokenContent` gated on `speechEnabled`.
  `ConversationMessage` gates on `useEffectiveTTSConfig`, `useMessageSpeech` takes `spokenContent` beside
  the connection cache key, and ChatArea autoplay passes `text` in the options-object call. `prepareAudio`
  (#9585) already runs through `getAudioBlob`.
- **Jobs page (#9760).** Taken, with Web search kept in `JOB_SETTINGS`. Sound effects and Music on the
  shared Music & Sound Effects default show that model as their own with a hint, and legacy speech and
  Web search without admin access are not muted, so `summarizeJobs` sorts them as own model. Docs point
  at the Jobs page.
- **Generation parameters (#9604, #9840).** Upstream's refusal memory is taken; a refused field is
  stripped even under a chat Override. `onRequestBody` runs once per attempt inside
  `postChatCompletions`, so Peek's trace shows the body that was answered. Min P shows for NanoGPT and
  Arli (`MIN_P_PROVIDERS`). The dry run keeps reading `resolveGenerationParameterRuntime`; the Claude
  4.5/4.6 rule no longer sets `topK`.
- **Author's notes (#9682, #9931).** Every active note, presets included, goes to Peek's injected blocks
  and to `sharedReferenceSources`. Multiswipe candidates 2..N store labelled `cachedPrompt` parts.
- **Floating windows (#9610, #9837).** The Tracker Panel keeps its own pop-out under upstream's
  `DetachedWindow` names, not `FloatingWindow`'s `poppable`. `usePanelResize` takes `edgeOffset`, so the
  sidebar drag subtracts Prof. Mari's same-side dock. `ui.store.ts` keeps `parameterTraceView` beside
  upstream's `mariFloat*`; the Mari window size settings are gone with upstream's floating Mari.
- **Trackers (#9734, #9542, #9817).** Scene portraits land in the compact, featured and collapsed cards;
  the portrait mutations read `renderedCharactersRef`. `scenePortraitPath` and `idAliases` are known
  PresentCharacter keys, not extras. `allowlistCharacterRowsForContext` appends `readCharacterExtras`, so
  nested extras still reach agents; upstream's `agent-tracker-context` canary uses nested data. Preset
  apply layers the card onto an NPC row that already tracks it instead of appending a blank card row.
- **Ported by hand.** Profile import's local speech servers loop over `TTS_SOURCE_IDS`
  (`backup.routes.ts`). `buildAgentPromptMacroContext` keeps `presetVariables` beside upstream's tracker
  `agentData`. The Min P e2e test seeds `chatParameterOverrides`.
- **e2e.** Add models on an audio row opens the Voice job picker (#16), so upstream's test for it replaces
  the fork's audio-editor one. Upstream's "game chat inherits connection send switches" test drives a
  Send switch the chat panel does not have and is in `REPLACED_DESIGN_TESTS`.
- **Not taken.** Upstream's PCM settings-card test and `e2e/tts-request-timeout.e2e.ts`.

Patches in upstream files from this sync: `openai.provider.ts`, `generation-parameter-relevance.ts`,
`provider-generation-runtime.ts`, `agent-tracker-context.ts`, `tracker-extras.ts`, `use-panel-resize.ts`,
`backup.routes.ts`, `ConversationMessage.tsx`.

### Sync with upstream, 2026-11-19

214 upstream commits, merge base `8b8939d931`, through `52abdf1e1d`. 29 conflicts.

- **Built-in TTS model.** Upstream's Kokoro-82M and Supertonic 3 run as the audio connection source
  `builtin` (`TTS_SOURCE_DEFINITIONS`), not through its Voice job. `BuiltinTtsDetail.tsx` reads
  `/tts/effective-config`, "Use for voice" makes or picks a `builtin` audio connection and sets it as the
  speech default, and "Make default voice" writes that connection's `audioVoice`. The speech request
  preview (`/tts/effective-request`) still builds an OpenAI-shaped request for it.
- **Character import.** Upstream's card update step runs first; the fork's name prompt asks only about
  files it did not match. An Overwrite runs through upstream's `updateCharacterFromCard` (same id, version
  snapshot, lorebook replaced) with Creator's Notes taken from the card.
- **One sidebar.** Upstream's single docked sidebar resizes through the fork's `usePanelResize`; the
  Tracker Panel resize handle follows `chatUiInsetLeft`/`chatUiInsetRight`.
- **Ported by hand.** Game voice, sound effect and music connection ids in the shared
  `gameRouteSetupConfigSchema`; the persona tracker portrait in `agent-result-effects/character-tracker.ts`
  (generate only); the game audio card in `GameAgentsSection.tsx`; the trackers clear as a step of
  upstream's Clear data job; `writeSettingsFile` on `writeFileAtomicSync`.
- **Viewport check.** The fork's tracker heights read `--mari-visual-viewport-height` instead of raising
  the allowance in `check-viewport-height.mjs`.

### Sync with upstream, 2026-11-18

848 upstream commits, merge base `11489b413`, through `8b8939d931`. v2.5.2 on both sides, storage format
10 to 11 (personas stored as character cards, #9023). 138 overlapping files, 61 conflicts, most from
upstream's Connections jobs rework and its Voice job.

- **Voice job.** Upstream's Voice job as the speech switch is not taken: it stores `connectionId` and a
  built-in source in the TTS settings, which `audio-config-resolution.ts` does not read. Its job settings
  window, Modal and found-models counts are taken; the Voice row keeps the fork's flag and
  `/tts/effective-config` reading. `voiceJobMigration`, `voiceSources`, `useFollowVoiceJob`,
  `useMigrateVoiceJob`, the "On this device" PocketTTS voice row and the shared `TTS_SOURCE_DEFAULTS`
  table are gone; the TTS card keeps its switch and drops upstream's draft-dropping on a Voice job move.
- **Web search** is a job settings window like Voice and Dictation (`JOB_SETTINGS` in
  `ConnectionDefaults.tsx`).
- **Speak buttons.** Upstream's one-tap Speak sits in the fork's extracted message bars; its Conversation
  hook (`use-message-speech.ts`) speaks through the resolved audio connection, cache keys, concurrency
  and synthesis policy.
- **Illustrator chat reasoning** (59dc0b1599) reads the chat's Override or Off for Reasoning Effort
  through `effectiveChatParameterOverrides`, not `chatParameters`; `assigned-chat-sweep.regression.ts`
  seeds `chatParameterOverrides`.
- **Ported by hand.** The Chat Settings Drawer moved to `features/chat-settings/` (#9120): Apply to all,
  the game audio card (now in `RoleplayAgentsSection.tsx`) and the chat parameter Override props came
  across. The tracker projection moved from `open-issues.regression.ts` to
  `ui/ui-store-persistence.regression.ts`. The persona name lookup in `name-conflicts.ts` reads the card.
- **Taken from upstream.** The Mari composer focus attribute (now on `GlobalOmnibar`) and the sprite
  folder hover rule (`globals.css`) replace the fork's root attributes. The override Post-Processing
  control uses the shared Select.
- **Regression layout.** Upstream's `regression:layout-check` runs in `check`; the fork's top-level lanes
  moved into area folders, and lanes that read source carry a `regression-layout: source-path` reason.
- **Admin shutdown** keeps its own scheduled flag beside upstream's `isRestartPending()`.

### Sync with upstream, 2026-11-07

896 upstream commits, merge base `e7bdce93e`, through `11489b413`. v2.5.1 to v2.5.2, storage format 8 to
10 (connection accounts, GLB and FBX avatars; no row conversion). 131 overlapping files, 52 conflicts,
most from the account-first Connections redesign (#8456).

- **Connections Defaults box.** Upstream's panel is taken. Its Voice job writes the same
  `defaultForAgents`/`fallbackForAgents` flags on speech connections that the fork resolves, and the
  fork adds **Sound effects** and **Music** jobs on the lane flags (`connection-jobs.ts`). The Voice row
  shows the connection speech resolves to (`/tts/effective-config`), not the settings blob's
  `connectionId`, and its gear opens the playback card (`TTSConfigCard`).
- **Audio connection editor.** Upstream's account-first `ConnectionEditor.tsx` is taken with the fork's
  `AudioSourceFields`, Synthesis defaults, Engine parameters and voice casting mounted for speech rows.
  `AUDIO_SOURCE_OPTIONS` derives from `TTS_SOURCE_DEFINITIONS`, so NanoGPT speech can be added.
- **Accounts and audio keys.** A speech row linked to an account detaches when its source or key
  changes and keeps the typed key (`connections.storage.ts`); audio getters skip blocked accounts.
- **Rate limits.** Upstream's account-scope pacing runs through the fork's `outbound-request-pacer.ts`
  (`reserveOutboundSlot` takes an optional `maxRpm`).
- **Model prices.** Both lineages built text model pricing; upstream's catalog reader and `CostBadge`
  stay, the fork's `readTextModelPricing` and its lane are gone. Audio pricing stays the fork's.
- **Ported by hand.** Game mode no longer speaks the sprite emotion (#8641) through the fork's
  ElevenLabs and OpenAI providers; ambiguous speaker names (#8650) through the fork's options object
  on `buildTTSVoiceRequests`; the resize cursor (#8621) in `use-panel-resize.ts`; the streaming swipe
  guard (#8636) on the fork's relocated swipe controls.
- **Logging.** Upstream's `LOG_FORMAT` decides pretty or JSON inside the fork's `createLogDestination`;
  upstream's pino transport is not taken.
- **Saved Settings.** `authorNotesRole` is excluded beside upstream's author's note text and depth.
- **Not taken.** `e2e/tts-request-timeout.e2e.ts` and `tts-audio-connection-source.regression.ts` stay
  deleted (#7711, #7848).

### Sync with upstream, 2026-10-31

1026 upstream commits, merge base `8e8f14636`, through `04e328e06`. v2.5.1 and storage format 8 on
both sides. 57 overlapping files, 9 conflicts; `GameSetupWizard.tsx` conflicted only on upstream
re-indentation.

- **Split description on import (#8543).** Taken beside the fork's import overwrite: every import path
  passes both `overwriteId` and `splitDescription`, and the split is saved as a version of the
  overwritten character as well as a new one.
- **Export macros.** Upstream's `groupScenarioOverrideText` on the export context is not taken;
  `buildChatMacroContext` derives it.
- **Speech timeout tip.** Upstream's "No audio after 60 s" troubleshooting line names the
  request-timeout fields the fork dropped at #7711, so it is not taken. Both docs take upstream's
  **Agents > Agent Organizer** path.
- **Branch drawer.** Upstream's range export joins the drawer; branches still sort through
  `orderBranches`, so `compareChatsByActivityDesc` stays out.

### Sync with upstream, 2026-10-30, second merge

31 upstream commits, merge base `98ae0c8f9`, through `8e8f14636`. Still v2.5.1; storage format 7 to 8
(MMD avatars), so the launcher's downgrade guard now refuses an older build on this data. One
conflict, an import beside the fork's `SECRET_FIELD_PROPS` in `TranslationSection.tsx`. Upstream's
MMD chunking in `vite.config.ts` merged around the fork's dev proxy patch.

### Sync with upstream, 2026-10-30

1620 upstream commits, merge base `0d44d2867`, merged in two steps: through `8042ef6ec` (the v2.5.1
release point, 23 conflicts), then through `98ae0c8f9` (59 conflicts). v2.5.0 to v2.5.1, storage
format 7 on both sides. Upstream moved to pnpm 12 and native Zod 4.

- **Speech connection Source (#7848).** Not taken; speech resolves its engine through the audio
  connection defaults. See "A TTS engine is a saved connection, not a settings page".
- **Music and sound effects (`audio_generation`).** Taken, with the fork's lanes and NanoGPT on top;
  see "Speech, sound effects, and music each pick their own engine".
- **Token limits outside presets, stock preset (`04ed6eaa4`, `0751ef760`).** Applied to the fork's own
  parameter path: `presetGenerationParameterValues` never supplies `maxTokens` or a context limit,
  and the stock Universal preset supplies no parameters in the live route, dry run, parameter
  preview, `parameter-baseline.ts`, `{{reasoning}}` and the prompts route.
- **World state in macros.** Upstream's `worldState` passes through `buildChatMacroContext`; the two
  new `game.routes.ts` builders and the capability lorebook read use it with their preset variables.
- **Log output.** Upstream's private error fields hook into the fork's `createLogDestination` logger.

Losses with no conflict marker, fixed in the merge: fork-only `z.record(z.unknown())` failed under
Zod 4; Zod 4's `.partial()` keeps field defaults, so `audioConnectionSettingsSchema` (now built with
upstream's `partialInput`) filled every connection setting and stopped inheriting the app-level
value; `filterAudioGenerationConnections` changed meaning under the same name; upstream's persona
voices reached `ChatArea`, `ChatMessage`, `GameNarration` and `tts-roleplay-speaker-extractor.ts`
through clean hunks; `capability-gm-verbs` pins 24 opaque metadata writes because each lineage
bumped the shared count for its own call in both steps.

`e2e/roleplay-chat-width.e2e.ts` seeds `trackerPanelWidth` instead of the size profile.

Upstream's new avatar director (`features/avatars/director/reply-text.ts`) reads speaker tags through
the shared `speaker-tags.ts` helpers, as `speaker-tag-grammar` requires. Upstream's
`tts-sequence-cache-identity` found that the Game voice text alias ignored the speaking connection;
`buildVoiceLineTextCacheKey` now includes it, and the lane passes the connection the fork's way, beside
the config. `preset-token-limits` and `stock-preset-parameters` call `resolveGenerationParameterRuntime`
and seed chat values as `chatParameterOverrides`.

### Sync with upstream, 2026-10-16

126 upstream commits (24 PRs), merge base `c7a34b8cf`, through `f4a0a7722`. v2.5.0 and storage
format 7 on both sides. 183 upstream-changed files, 51 overlapping fork changes, 17 conflicts.

- **TTS request timeout (#7711).** Built on both sides; the fork's `timeoutMs` stays, upstream's
  card and connection fields are dropped. See "TTS honours a configured timeout".
- **`{{reasoning}}` (#7705).** `resolveReasoningMacroValue` runs on `resolveGenerationParameterRuntime`
  with `chatParameterOverrides` and game setup parameters, and takes the preset's level only where
  `usesPresetAssembly` holds. Its four callers keep `buildChatMacroContext`.
- **Video notes (#7651).** `formatSentVideoNotes` sits beside `describeAttachmentsForNonUserTurn`,
  which replaces upstream's `[Sent a photo]` line.

Losses with no conflict marker, fixed in the merge: `chats.routes.ts` destructured
`normalizeChatMacroVariables` twice and passed `localVariables` twice to `assemblePrompt`; both
sides had added them.

`package.json#pnpm` is unchanged. `reasoning-macro` seeds the chat's Off as a
`chatParameterOverrides` Override instead of legacy `chatParameters`.

Regression suite after the merge: 953/961. The eight failures are the same eight as on 2026-10-15.

### Sync with upstream, 2026-10-15

2479 upstream commits (153 PRs) over six days, merge base `f17f1c1f6`, through `c7a34b8cf`. v2.5.0
and storage format 7 on both sides. 1529 upstream-changed files, 101 overlapping fork changes, 35
conflicts, one merge; no release tag in the range to split at.

Upstream moved code the fork patches into new modules, so three conflicts resolved to upstream's
side plus a port:

- **Omnibar and Professor Mari overhaul.** `HomeProfessorMariChat.tsx` is upstream's file; the
  attachment removal by key moved into `mari/use-mari-message-actions.ts`. The settings search
  catalog moved to `lib/settings-registry.ts`, which now carries the fork's `multi-swipe-max`,
  `tracker-text-size` and `message-controls-above` entries with their `settings.search.*` keys.
- **`generate.routes.ts` split into `generate/*` (#7573).** The fork's speaker-tag unwrap moved to
  `reply-text-cleanup.ts`; `onRequestBody` rides `runToolRounds`' `requestOptions`; the parameter
  trace is set on the result of `buildGenerationInfoExtra`. Multiswipe candidates reuse the fitted
  `maxContextForSend`.
- **Split replies.** See the Multiswipe section for how multiswipe and #7481 combine.

Losses with no conflict marker, all fixed in the merge:

- `ConnectionEditor.tsx` called `useNanoGptSubscriptionUsage`, renamed to `useSubscriptionUsage`,
  whose readings now include Claude and ChatGPT plan windows without an `active` field.
- The chat panel's effort and verbosity buttons read upstream's raw level labels; they now go
  through `generationLevelLabel` like upstream's editor.
- Chat profiles synced `chatParameters` to follower chats but not `chatParameterOverrides`.
- `ChatArea`'s TTS autoplay lost the fork's fast first chunk on the speaker-extractor fallback and
  was missing upstream's `chatId` for avatar lip sync.
- The Character Tracker card's new Generate portrait button is threaded through
  `FeaturedCharacterCardSlot`.
- `ui.store.ts` migrate: upstream still deletes `trackerPanelWidth`, the fork's saved width; the
  delete is dropped.

`package.json#pnpm` is unchanged. Upstream's Pi runtime brings `@google/genai`, whose only install
script is a no-op echo; `allowBuilds` sets it to `false`, which is what pnpm 10 does with it.

Lanes adapted to the fork's shapes: `chat-profile-followers` seeds the sampler value as a
`chatParameterOverrides` Override (a profile strips it from `chatParameters`) and checks the
overrides travel with the parameters; `tracker-edit-mode` no longer counts the Trackers window's
`enterTrackerAddMode`/`exitTrackerAddMode` keys as retired. TTS autoplay's dead-engine check moved
ahead of request preparation, which keeps `roleplay-streaming`'s pinned shape and skips the speaker
extractor when the engine is down.

Regression suite after the merge, app stopped: 935/943. The eight failures are the six known ones
(`launcher/update`, `decision-sidecar-runtime`, `gallery-previews`, `lorebook-images`,
`server-signal-shutdown`, `multiplayer-peer-server-security`) and two new upstream lanes that cannot
run on Windows (`mari-appearance-pack` passes a URL pathname to `sharp`; `zip-reader` sets
`GIT_CONFIG_GLOBAL` to `\\.\nul`). `capability-agent-runtime` and `ruleset-combat-director` failed
only under full-suite load and pass alone.

Playwright, desktop: 37 of 38 tests in the merge-touched specs pass (attachment removal, Author's
Notes, reply checkup, roleplay commands with upstream's `/send` tests, avatar setup). The failure,
the malformed private whisper in `roleplay-commands.e2e.ts:845`, fails the same way on a clean
`upstream/staging` worktree.

### Sync with upstream, 2026-10-09

1016 upstream commits (583 non-merge, 133 PRs) over seven days, merge base `ed542bc56`, through
`f17f1c1f6`. v2.4.6 to v2.5.0, storage format 7 on both sides. 768 upstream-changed files, 113
overlapping fork changes, 45 conflicts: 43 content, `ChatBranchSelector.tsx` modify/delete, and the
`.agents/skills` symlink replaced by upstream's real folder (#7227). Splitting at v2.5.0 would have
been 34 conflicts and then at least 11, with the three hard collisions all in the first half, so it
ran as one merge.

Upstream's v2.5.0 moved the chat tools into one movable Chat Settings window with drawers (#7049).
The fork's toolbar features followed: branch preview now lives in the Chat Branches drawer
(`ChatBranchesPanel.tsx`), Author's Notes presets in the Author's Notes drawer, and the Clear
Trackers fix in `useClearTrackers`. See each section.

Three features both lineages had built:

- **Per-character voices.** Upstream's Character Editor Voice section wrote the app-level TTS
  settings, which the fork's per-connection casting overrides. Its routes now edit the speaking
  connection's cast; see "A TTS engine is a saved connection".
- **Parameter resolution.** Upstream's second resolver for agent calls (#7131) is folded into the
  fork's; see "Peek Prompt shows where each sampling parameter came from".
- **Docked Tracker Panel in a narrow pane.** Upstream narrows the chat column for a 96px panel; the
  fork floats below a 176px gutter. The column room is now per placement; see "Tracker panel reflows
  instead of shrinking its text".

Losses with no conflict marker, all fixed in the merge:

- Model prices: dropped by upstream's saved model lists (`SAVED_MODEL_EXTRA_FIELDS`) and its
  `mergeConnectionModelOptions`; the quick model picker now shows them too.
- `AppShell` passed upstream's `minWidth` to the fork's `resolveTrackerPanelGutterWidth`, which
  ignores it; the floor now applies to the panel width.
- Multiswipe candidates 2..N lost upstream's `referencedCharacterIds` (#7046, narrator avatars);
  `sharedSwipeExtra` carries it.
- `generation-parameter-relevance.ts`: upstream's `nanogpt: ["topK"]` would hide Top K for NanoGPT
  again; the fork keeps `nanogpt: []`.
- `openai.provider.ts`: the request-body trace now reads the body after `normalizeMistralRequest`,
  which deletes `reasoning_effort`.
- `scene.routes.ts`: package scene origins (#7119) replaced `chat` with `origin.chat`; the fork's
  `localVariables` now read from it.
- Four `ui.panels.ttsconfigcard.*` keys the fork had pruned are used again by upstream's voice
  picker and were restored; the branch browser's title moved to upstream's `chat.settings.branches`.
  So were `enterTrackerAddMode`/`exitTrackerAddMode`, retired with the fork's edit mode but used by
  the Trackers window's add button. Upstream's `localization-key-references` lane reads only the
  literal right after `localizeUi(`, so a key chosen by a ternary or passed to `t(` showed as raw text
  unnoticed; `localization-key-literals.regression.ts` checks every catalog-shaped literal, and found
  upstream's own dangling `ui.panels.connectionspanel.retry` too.
- `STT_LOCAL_URLS_ENABLED` arrived default-off; it now follows the fork's rule for typed URLs.

`package.json#pnpm`: `@fastify/busboy` 3.2.2, `@modelcontextprotocol/sdk` 1.32.1, `fast-copy` 4.1.1,
`proxy-addr` 2.0.8 and `source-map-js` 1.2.2 mirrored into `pnpm-workspace.yaml`. Upstream deleted
its own workspace `overrides` block as ignored by pnpm 10; for the fork on pnpm 11 it is the only one
read, so it stays.

Lanes adapted to the fork's shapes: `agent-connection-parameters` and `codex-reasoning-effort` seed a
chat's level as a `chatParameterOverrides` Override, and the Codex lane reads the fork's `default`
label; `decision-typesafe-address` sets `PROVIDER_LOCAL_URLS_ENABLED=false` before asserting
refusals; `chat-branch-preview` reads `ChatBranchesPanel.tsx`; `e2e/docked-tracker-panel.e2e.ts` and
`e2e/chat-position.e2e.ts` seed `trackerPanelWidth: 340` instead of the size profile;
`e2e/author-notes.e2e.ts` closes the Chat Settings window instead of the removed close button;
`e2e/ux-feedback-sweep.e2e.ts`'s Character Voice test reads the saved voice from the API instead of
the TTS card's casting rows, which the fork moved to audio connections, and so runs on phones too;
`e2e/drawer-popout.e2e.ts`'s popped-out Advanced Parameters test reads inherited values with their
layer label and sets Top P as an Override.

Regression suite after the merge, app stopped: 592/598 with the lanes above fixed. The six failures
are `launcher/update` (fork design), the Windows-only `gallery-previews`, `server-signal-shutdown`,
`decision-sidecar-runtime` and `lorebook-images`, and `multiplayer-peer-server-security` (new
upstream). That lane posts to its own TLS listener at `::1` and fails Node's identity check with
`ERR_TLS_CERT_ALTNAME_INVALID` on any machine with an IPv6 loopback; the lane and
`services/multiplayer/` are byte-identical to upstream.

Playwright, desktop: all 38 tests in the merge-touched specs pass (author's notes, docked Tracker
Panel, chat position, the connection model picker, the UX sweep), one skipped by its spec. On mobile
Chromium the author's-notes and Character Voice tests pass. Upstream added a `mobile-webkit`
project, which needs `playwright install webkit` before it can launch here.

### Sync with upstream, 2026-10-03

564 upstream commits (324 non-merge, 82 PRs) over six days, merge base `4629eb913`, through
`ed542bc56`. v2.4.6 and storage format 7 on both sides; upstream's two new tables
(`message_trash`, `lorebook_entry_activation_stats`) are additive. 633 upstream-changed files, 82
overlapping fork changes, 30 conflicts, all content. No release was cut in the window, so it ran as
one merge.

Resolutions worth remembering:

- **Upstream's rollback deleted what it was writing.** The lorebook importer's new `catch` removes
  the lorebook it created. With the fork's overwrite path inside that `try`, a failed re-import would
  have deleted the user's lorebook. The overwrite now swaps rows in one transaction; see "Importing a
  name you already have asks what to do with it".
- **Upstream's parameter table met the fork's chat panel.** `relevantGenerationParameters` hides
  settings a provider's request builder never sends. It complements the fork's
  Connection/Override/Off states rather than duplicating them, so the chat panel now uses it too,
  and NanoGPT Top K is no longer listed as never sent.
- **The generation route writes to a `GenerationOutput`**, upstream's sink that a multiplayer room
  can stand in for. The fork's `runMultiSwipeCandidates` took a `FastifyReply` and failed `tsc`;
  the abort signal rename beside it (`generationSignal`) compiled either way and was applied by hand.
- **Preset variable deferral kept both sides.** Upstream claims preset variable names until the
  assembler runs so a same-named chat variable cannot win early; the fork already seeds preset
  values before history. Keeping only the fork's side at the assembly point would have left encoded
  `{{#if}}` tokens in the real prompt, and upstream's lane checks only the dry run.
- **Two features combined into a bug.** Upstream's per-swipe chat-variable rollback and the fork's
  multiswipe candidates merged without a conflict and rolled variables back when browsing
  candidates. Fixed in the merge; see the Multiswipe section.
- **TTS PCM output** landed in the region the fork had moved into its provider layer and was
  re-homed there, with the format picker on the audio connection.
- **`package.json#pnpm`.** `hono` 4.13.11, `ip-address` 10.7.1, `fast-uri` 3.1.8 and 4.1.5,
  `sharp` 0.35.5 and the `brace-expansion` 2.1.7 and 5.0.12 ranges mirrored into
  `pnpm-workspace.yaml`. Upstream's own workspace `overrides` pins `protobufjs` 7.5.5; the fork keeps
  7.6.5.
- **Author's Notes.** Upstream's fix for notes landing in the wrong chat (#6817) is one flag,
  `useUpdateChatMetadata({ serialize: true })`, now on the fork's preset panel.

Lanes adapted to the fork's shapes: `capability-gm-verbs` counts both sides' opaque writes (22),
`nanogpt-glm-reasoning-off` seeds the chat's effort as an Override instead of `chatParameters`,
`e2e/author-notes.e2e.ts` saves through the panel's Save button, which stays disabled while a save
is in flight, and `e2e/tts-pcm-settings.e2e.ts` drives the audio connection editor. Upstream's new
`termux-sharp` lane installs a fixture `--offline` with the root's `packageManager`, and pnpm 11
verifies every lockfile entry against its release-age policy first, which needs registry metadata
an offline install does not have; the fixture's workspace now sets `minimumReleaseAge: 0`, pnpm
10's default. The fork's own `message-controls-position` had matched grouped messages' below-body
controls only by finding `messageControls` inside the next `!messageControlsAbove`, which upstream's
mark indicators pushed out of range; it now asserts the swipes and the action row directly.

Regression suite after the merge, app stopped: 531/540, then 534/540 with the three lanes above
fixed. The six failures are `launcher/update` (fork design), the Windows-only `gallery-previews`,
`server-signal-shutdown`, `decision-sidecar-runtime` and `lorebook-images` (new upstream; its
symlink guard is `O_NOFOLLOW`, which Windows ignores, and the fork is byte-identical to upstream on
that path), and `ruleset-combat-director`, which passes alone in 28.5 s against a 30 s budget.

Playwright, desktop: 21 of the 22 tests in the merge-touched specs pass (author's notes, TTS PCM,
generation parameter controls, multiswipe, chat variables, message marks and trash, chat insights).
`chat-insights.e2e.ts:72` fails identically on a clean `upstream/staging` worktree. The adapted
specs and `generation-parameter-controls` also pass on mobile.

### Sync with upstream, 2026-09-27

1141 upstream commits (865 non-merge, 133 PRs) over sixteen days, merge base `8906861ac`, v2.4.5 to
v2.4.6 and storage format 6 to 7. 1129 upstream-changed files, 130 overlapping fork changes. A
single merge simulated at 64 conflicts, so it ran in two: to the v2.4.6 release point `cc783dd19`
(252 commits, 36 conflicts), then to `4629eb913` (889 commits, 47 conflicts), each checked on its own.

Storage format 7 marks lorebook entry provenance fields. A data directory opened by this build is
refused by any earlier build of the fork, so back it up before the first launch.

Upstream deleted `CLAUDE.md` and made `AGENTS.md` its only agent guide (#6505). The fork stopped
tracking `CLAUDE.md` in the same window, carries upstream's `AGENTS.md` unmodified, and dropped the
generator that built one from the other.

Resolutions worth remembering:

- **Two lineages built the same feature three times.** Parameter source tracking (upstream's
  string `parameterSources`, the fork's typed trace), NanoGPT subscription coverage (upstream #6686,
  the fork's `/connections/:id/subscription`), and the SPA 404 for stale assets (upstream's
  `createClientNotFoundHandler`, the fork's `isNonSpaRequest`). The fork kept its trace and rebuilt
  upstream's preview route on it; adopted upstream's NanoGPT usage and its handler, retiring
  `nanogpt-subscription.ts`, `spa-fallback.regression.ts` and `nanogpt-subscription.regression.ts`.
  Upstream also moved NanoGPT's `detailed=true` into `modelsEndpoint`, which the fork's own query
  suffix would have doubled.
- **Upstream moved code the fork had also moved.** The preset choice helpers went to
  `utils/preset-choices.ts` in shared while the fork's copy sat in `preset-variables.ts`; upstream's
  copy carried a fix (an explicitly empty multi-choice separator is kept), so the fork now imports it.
  `ChatOptions` and its siblings went to `types/generation-integration.ts`; the only fork-only field
  was `onRequestBody`.
- **Game mode stopped forcing parameters** (#6511). The fork's runtime labelled the forced values
  as a trace layer, so the removal had to be applied by hand in `resolveGenerationParameterRuntime`,
  and the fork's `chat-parameter-overrides` and `parameter-trace` lanes, which pinned the forced
  values, now pin their absence.
- **New decision-model connections.** The fork's `enforceRoleFlagExclusivity` gained a `decision`
  category; a decision connection never takes the agents fallback.
- **Logging.** Fastify now logs through the shared singleton, so `createLogDestination` feeds one
  logger and keeps upstream's `bootId`, mixin and serializers. Fork startup migrations run under
  upstream's `startup.phase`.
- **New call sites against fork-required fields.** Upstream's scene planner called `assemblePrompt`
  without the fork's required `localVariables`, and Advanced Memory calls `completeAgentCall` with a
  partial context and bare descriptors. Both compiled only after adapting, which is the loud case.
- **`.agents/skills` is a symlink** to `.claude/skills`. With `core.symlinks=false` a Windows
  checkout writes it as a 17-byte text file and the Impeccable guard in `pnpm check` fails; the local
  config is now `core.symlinks=true`.
- **`package.json#pnpm`.** `nanoid@3` 3.3.19, `postcss` 8.5.28 and `adm-zip@<0.6.1` 0.6.1 mirrored
  into `pnpm-workspace.yaml`, with upstream's onnxruntime 1.30.0 pins.

Lanes adapted to the fork's shapes rather than repaired: `capability-gm-verbs` counts the fork's
legacy chat-parameter migration write (20), `game-satellite-connection-parameters` and
`game-generation-parameters` seed a chat Override instead of legacy `chatParameters`,
`message-controls-position` follows upstream's split of swipes and actions around the reaction row,
the tracker paint e2e spec seeds `trackerPanelWidth`, and the `tts-synthesis-policy` audio stub gained
the `src`, `removeAttribute` and `load` of upstream's single playback element. `request-timeouts`, new
upstream, joins the lanes that hand `--import` a file URL.

Regression suite after the merge, app stopped: 445/450. The five failures are
`launcher/update` (fork design), the Windows-only `gallery-previews`, `server-signal-shutdown` and
`decision-sidecar-runtime` (its fake runtime is a `#!/bin/sh` script; the fork is byte-identical to
upstream on that path), and the flaky `capability-agent-runtime`.

### Sync with upstream, 2026-09-11

240 upstream commits and 72 PR merges, merge base `00e4acbbd`, v2.4.5 on both sides. 405
upstream-changed files, 69 overlapping fork changes, 29 conflicts. Storage format stayed at 6, and
upstream touched neither `AGENTS.md` nor `CLAUDE.md`.

Half the commits of the 2026-08-20 sync produced four times the conflicts: 240 commits and 29
conflicts against 447 and 7. Commit count predicts nothing. The overlap list does.

Resolutions worth remembering:

- **Roughly 470 conflicted lines were re-indentation.** Re-running `git merge-tree` with
  `-Xignore-space-change` and comparing conflict-line counts per file sorted the real work from the
  churn: `ConversationInput.tsx` and `marinara.importer.ts` dropped to zero conflicts, and
  `ui.store.ts` went from 8 hunks over 1540 lines to 5 over about 260.
- **`ui.store.ts` hoisted `partialize` into a new file.** Upstream moved the persisted-field list to
  `lib/ui-persistence.ts` as `pickPersistedUIState`. Taking that hunk wholesale drops every fork
  field it does not know about, silently and with no marker: `trackerBlankValues`,
  `trackerPanelWidth`, `trackerPanelTextSize`, `trackerPanelPlacement`, `messageControlsAbove` and
  `multiSwipeMax`. Diff the two field lists with `comm` rather than reading them.
- **The fork numbered its own way to 100.** Upstream's store is at 101 with a character-sheet step
  guarded on `version <= 99`, which a fork store sitting at 100 would skip forever. The guard is
  widened to `<= 100`.
- **Multiswipe replayed the wrong messages.** Outside any conflict, upstream now rebuilds
  `narratorMessages` after a game tool plan, while the fork's multiswipe call site still passed
  `initialProviderMessages`. Candidates 2 and up would have been generated from a different prompt
  than candidate 1.
- **`game.routes.ts` gained an upstream call to a pre-refactor helper.** Upstream added a second
  `buildPromptMacroContext` call for lorebook resolution. The fork replaced that helper in routes
  with `buildChatMacroContext`, which derives the chat-scoped fields a call site is otherwise free
  to omit. Adding upstream's import would have compiled and reinstated exactly the omission the
  wrapper exists to prevent, so the call site was converted instead.
- **`SwipeJumpControl` now themes itself.** Upstream removed `buttonClassName`, `inputClassName` and
  `iconSize` and added `alwaysShow`. Only one of the two call sites in `ChatMessage.tsx` conflicted;
  the other kept passing the removed props and lost `alwaysShow`, which is what drives
  `alwaysDisplayRoleplaySwipeMenu`.
- **`tts-service.ts` guard versus upstream's stub.** The fork's #2647 false-failure guard reads
  `paused` and `ended`, which upstream's narrowed parameter and its regression stub both omit. The
  parameter now takes those two as optional and the guard tests `=== false`, so an element that does
  not report them falls through to upstream's retry path.
- **`package.json#pnpm` again.** `hono` 4.13.5 and `js-yaml` 4.3.2 arrived in a field pnpm 11 does
  not read. Mirrored into `pnpm-workspace.yaml`.
- **Bundled locale packs are gone.** Upstream #5865 replaced them with on-demand download through
  `/api/ui-languages/<locale>`, so `ko.json` and `zh-Hans.json` are deleted rather than merged.

Two fork regression lanes pinned pre-merge source shape and needed re-pinning, not repair:
`message-controls-position.regression.mjs` asserted a local `swipeControls` node in each Conversation
layout, which the merge replaced with a `controlsSlot` the parent fills, and
`roleplay-commands.regression.ts` stubbed upstream's audio helpers. Both were updated only after
confirming the behavior underneath still held.

### Sync with upstream, 2026-09-05

344 upstream commits and 98 PR merges, merge base `ff3415792`, v2.4.4 to v2.4.5. 266 upstream-changed
files, 59 overlapping fork changes, 16 conflicts. Storage format stayed at 6, and upstream touched
neither `AGENTS.md` nor `CLAUDE.md`, so two of the three silent losses did not arise. The third did:
`package.json#pnpm` gained five bumps that needed mirroring.

Resolutions worth remembering:

- **`package.json#pnpm` carried security patches.** `chore(deps): consolidate compatible updates and
security patches (#5848)` bumped `browserslist` (new), `postcss` to 8.5.26, `qs` to 6.16.0, `sharp`
  to 0.35.4, and replaced the `fast-uri@3.1.0` pin with the range pair `>=3 <3.1.6` and `>=4 <4.1.3`.
  This fork reads `pnpm-workspace.yaml` instead, so all five merged cleanly and applied nothing.
  Mirrored by hand and confirmed in the regenerated lockfile rather than assumed.
- **`ui.store.ts` persist version, again.** Both sides reached 99 from a shared 96, with different
  steps: upstream's were reasoning prefs, persona pickers, home browser chrome and the Noodle image
  move, the fork's were the tracker width/density split, reflow placement and always-float. The sync
  lands on 100 and widens every migrate guard to `<= 99`, because a fork store sitting at 99 would
  otherwise be treated as already migrated and skip upstream's four steps forever. Every one of those
  steps is guarded on its own data, so re-running them on an upstream-lineage store is a no-op. The
  assertion in `roleplay-streaming.regression.ts` and the one in `core-flows.e2e.ts:7404` both follow
  the store, and upstream had just moved the latter from 96 to 99.
- **`TTSConfigCard.tsx` was delete-vs-modify.** The fork had cut the card from 1747 lines to playback
  settings; upstream added 56 lines of keyboard-focus restoration inside the region the fork deleted.
  Taking the fork's side is correct and drops the fix, so the fix was re-homed instead. See below.
- **`package.json#check` became a genuine three-way.** Upstream added `check:e2e-types` and a root
  `typescript` devDependency. The merged script keeps the fork's `agent-docs:check` and
  `dev-ports:check` alongside it.
- **`chats.routes.ts` macro context.** The fork adds `chat`, `chatMeta` and `presetVariables`;
  upstream narrows `characterIds` to `assistantCharacterIds` and adds `groupCharacterIds`, from
  `fix: exclude user identity from roleplay speakers`. Both sides are kept, since taking either alone
  loses something.
- **`import.routes.ts`** dropped `MAX_FILE_SIZES` deliberately: upstream removed the import and its
  only use in `fix: make profile and card imports resilient (#5625)`. The fork's conflict-kind
  imports stay.
- **`retry-agents-route.ts`** conflicted on three additive hunks and auto-merged the part that
  matters. Upstream's `chatSummary: activeChatSummary` and the fork's `authorNotes` both survive, and
  no `buildPromptMacroContext` reference outlived the fork's migration to `buildChatMacroContext`.

### An upstream focus fix, re-homed after the fork moved its target

Upstream fixed keyboard focus in the TTS voice picker across two commits (#5633, #5642): focusing
synchronously races the panel unmount, and `focus()` on a disabled button is a silent no-op, so a
restore landing while a voices refetch holds the trigger disabled stranded focus on `<body>`
permanently.

Both fixes were written against `TTSConfigCard.tsx`, which this fork had already emptied when it
moved the voice controls to `components/connections/audio/voice-controls.tsx`. The relocated copy had
the same synchronous `triggerRef.current?.focus()` and the same effect closing the panel on
`disabled` without restoring focus at all, so it carried both bugs while the conflict pointed only at
the file the fork no longer uses.

`voice-controls.tsx` now carries upstream's bounded `requestAnimationFrame` retry and the
focus-was-inside guard on the disable path. Nothing in the suite covers this, and no conflict marker
would have raised it: the fix and its destination are in different files, so only reading what
upstream added to a gutted file finds it. `.claude/skills/marinara-upstream-sync/SKILL.md` records
the pattern.

### Sync with upstream, 2026-08-26

146 upstream commits, merge base `c276876dd`. 274 upstream-changed files, 44 overlapping fork
changes, 7 conflicts. Version and storage format were already equal on both sides (2.4.4, format 5),
and upstream touched neither `AGENTS.md` nor `CLAUDE.md`, so the two usual silent reverts did not
arise. `package.json#pnpm` gained nothing upstream, so `pnpm-workspace.yaml` needed no mirroring.

Resolutions worth remembering:

- **`ui.store.ts` persist version.** Both sides independently used 96: upstream for inline Roleplay
  reasoning prefs and per-mode chat help, the fork for the tracker width/density split. The sync
  lands on 99 so every store migrates. Upstream's `chatHelpSeenModes` seeding was widened from
  `version <= 95` to `<= 98`, because fork stores sit at 96-98 while the `delete
persisted.gameTutorialDisabled` below it is unconditional: without widening, those stores lose the
  signal without gaining the replacement and re-show help the user had dismissed.
- **`ChatMessage.tsx`.** The fork's `dark` prop on `ActionBtn` is retired, not reverted. Upstream's
  new `--marinara-chat-message-action-*` tokens are `40% / 70% / 10%` of the chrome text, which is
  exactly what `dark` selected, so the prop had no branch left. `triggerProps` survives through the
  shared button, see above.
- **`ChatRoleplayPanels.tsx`.** Author's-note depth field: the fork's `patchDraft` /
  `parseAuthorNoteDepth` handlers with upstream's `mari-chrome-field` classes. Upstream's side
  restored save-on-blur, which would have silently reverted the presets' explicit-save model.
- **`PersonaInventoryRow.tsx`** was deleted upstream in "unify tracker and settings controls"; the
  deletion is accepted and the fork's two now-unused class constants in `PersonaInventoryPanel.tsx`
  went with it.
- **`use-generate.ts`** auto-merged with a duplicate `import { translate }`, caught by `tsc` rather
  than by a conflict marker. Both sides added the same import at different anchors.

`tracker-edit-mode.regression.ts` was the one lane the merge broke, and it broke correctly:
`PersonaInventoryPanel` no longer renders its own `AddRowButton`, it hands `addMode` to `StatList`.
The lane now accepts either shape and asserts `StatList`'s own two gates, so delegation is only
allowed because the delegate is checked.

Nine further regression failures during validation were the writer lease, not the merge: a running
Marinara process held `packages/server/data/storage`. `launcher/update.regression.mjs` fails by fork
design, as `.claude/skills/marinara-validation/SKILL.md` records.

Left for later: upstream's new capability-package tracker CSS
(`.mari-tracker-capability-section .mn-tracker-title` and friends) scales font size and line height
by `--tracker-panel-font-scale` only, never `--tracker-text-scale`, so those titles ignore the S/M/L/XL
setting entirely. Same confusion as the line-box bug below, different symptom, and outside the reach
of `tracker-line-height-scale.regression.ts`, which only scans tracker-panel sources.

### A speaking message shows its progress and keeps its controls visible

A message is many chunks, and on a local engine the wait before the first word is the whole
synthesis. All the user saw was a spinner, with no way to tell a working engine from a hung one.

The engine now tracks `{ index, total }` for the active sequence and hands it to subscribers
alongside the state. It advances through generation as well as playback, because in prefetch-all
mode the generation pass is the silent stretch; which phase is running is already carried by
`TTSState`, so one counter serves both and the button icon says which. Unchanged values keep the same
object so a subscriber storing it in React state does not re-render on every notify.

The counter renders beside the speak button, suppressed for a single-chunk message where there is
nothing to count. It uses tabular figures and a fixed minimum width, because the action row wraps on
narrow phones and a counter that changes width as it passes 9 would shift the row under the pointer.

The message action row is hover-revealed, so an active message now pins its row open. Without that
the counter would be invisible during exactly the wait it explains, and so would the stop button:
until now there was no way to cancel a running synthesis without first hovering the message.

Not a live region. Announcing every chunk of a twelve-chunk message would be worse than silence, so
the full phrase sits in the label to be read on demand rather than interrupting.

Patches to upstream files: `packages/client/src/lib/tts-service.ts`,
`packages/client/src/components/chat/ChatMessage.tsx`, and the English catalog. Game surfaces are not
covered: they run their own playback loops and already have per-segment highlighting.

### Game voice synthesizes through the same engine as chat

Game narration and combat each carried their own cache lookup, retry loop, and abort wrapper around
`ttsService.generateAudio`. Narration's copy had the retry curve and the `#2647` orphaned-audio
fixes; chat had neither, because a fix applied to one copy reached none of the others. That is the
duplication that let the reported failure modes persist in chat for months after the game path had
already solved them.

Both now call `ttsService.synthesize`, which owns the cache lookup, the retry policy, and the abort
wrapper. Roughly 90 lines of scaffolding are deleted, including `waitForGameTTSBlob`,
`waitForGameTTSRetry`, and `GAME_TTS_CHUNK_ATTEMPTS`. Narration's behaviour is unchanged: same two
attempts, same 350ms linear backoff, now expressed as a policy object. Combat previously had no
retries at all and now shares the same curve, so a single transient failure no longer drops a line.

One deliberate difference in narration: a retry after the caller aborts is no longer cut short. That
matches how its first attempt already behaved, since an aborted job deliberately leaves its
generation running so the clip still lands in the cache.

Their playback loops stay local, and that is the intended end state rather than unfinished work.
Key-based highlighting, `audioManager` volume mixing, the serial promise tail, the bounded object-URL
maps, and the autoplay-blocked retry timers are game-surface semantics the chat engine has no
analogue for; moving them would rewrite working code with its own bug history for no user-visible
gain.

Patches to upstream files: `packages/client/src/components/game/GameNarration.tsx` and
`GameCombatUI.tsx`, both net-negative. Pinned by `tts-synthesis-policy.regression.ts`, which asserts
neither file reaches past the engine into the blob cache or the raw generator.

Upstream's `game-tts-emotion.regression.ts` lifts these functions out of both components by name and
stubs `ttsService.generateAudio`. The fork's copy of that lane extracts `GAME_VOICE_SYNTHESIS_POLICY`
in place of the deleted helpers and stubs `synthesize`; expect it to conflict when upstream edits the
lane.

### TTS has a provider layer instead of five parallel ternary chains

All TTS synthesis lived inline in `tts.routes.ts`, where choosing a backend meant five nested
ternary chains, one each for URL, headers, body, text preparation, and whether to send a speed
parameter. They were separated by dozens of lines and had to be edited in lockstep, so adding a
backend meant finding all five. LLM, image, and video generation all have a `services/` layer;
TTS had none.

`packages/server/src/services/tts/` now holds `BaseTTSProvider`, one file per backend, and a
`createTTSProvider` switch shaped like `createLLMProvider`. It is deliberately not a plugin
registry: four backends do not need a registration mechanism, and the switch is the thing a reader
can follow.

Providers build a request descriptor and perform no I/O. The route makes the single outbound call,
so the deadline, the abort chain, the URL policy, and the response cap cannot drift apart per
backend, and request shapes can be asserted without a live server. The whole registry regression is
plain function calls: no mock servers, no ports, no timers.

Two behaviours were nearly lost in the move and are now pinned by name. A NanoGPT base URL wins over
the configured source, so an ElevenLabs source pointed at nano-gpt.com sends NanoGPT-shaped
requests; dispatching on `cfg.source` alone would have broken those setups silently. And format
forcing keys on the configured source rather than the dispatched provider, so a saved WAV preference
never leaks into an ElevenLabs or xAI request. Per-model behaviour (ElevenLabs speed support, OpenAI
speech instructions, NanoGPT's ElevenLabs-branded models) stays in the providers, which is why the
shared source table carries none of it.

Voice and model listing stay in `tts.routes.ts`. Their fetchers are pinned by upstream regressions
that call them directly against live mock servers and read env flags at call time, and moving
working code purely for symmetry would risk that for no gain.

Every symbol the upstream regression imports is re-exported from `tts.routes.ts`, and every fragment
it asserts against by source text (the PocketTTS probe body, the config-save cache invalidation
pair, the extractor debug line) stays physically in place. That is what let roughly 24 helpers and
the entire dispatch move without editing an upstream-owned test.

Upstream's PCM output (#6709) wraps raw PCM in a WAV header inside `/speak`, and recognises it by
the `audio/pcm` content type or by the requested format when a backend labels it only as
octet-stream. Here the requested format is `TTSProviderRequest.responseFormat`, which the providers
that send `response_format` fill from `resolveAudioFormat`, so the forcing above applies: an
ElevenLabs-branded model asked for PCM still answers MP3 and is never wrapped. The PCM layout
fallback keys on the URL actually requested. The format picker is the audio connection's
(`AudioSynthesisDefaults`), and `e2e/tts-pcm-settings.e2e.ts` drives it there.

Patches to upstream files: `packages/server/src/routes/tts.routes.ts` only; everything else is new.
Proven by `scripts/regressions/tts/tts-provider-registry.regression.ts`.

### Chunk size, timeout, retries, and parallelism are settings

The tuning fields existed in the schema but nothing reachable set them. `TTSConfigCard` gains an
"Advanced synthesis" section, collapsed by default because the defaults suit hosted APIs and local
engines are the reason it exists. Every control is a bounded slider saved into the active source
profile, so a local engine's 300s timeout does not follow the user to ElevenLabs.

The chunk-size control is clamped to the source's `maxInputChars` as well as its own range, so a
legal setting can never become a 400 from `/speak`. It warns when WAV output is paired with chunks
long enough to breach the 20 MB response cap, and the parallel-requests control warns that a queued
request still spends its timeout while it waits, which is how a serial local engine starts reporting
timeouts that vanish at 1.

`splitTTSChunks` takes the limit as an argument instead of reading a module constant; the
newline-to-sentence-to-clause-to-word cascade is unchanged.

`cleanTTSInputText` now strips emoji. Engines either read them aloud by name or choke on them, and
bracketed emotion cues (which some providers do steer on) are protected separately by
`preserveEmotionIndicators`. Keycap sequences lose only their enclosing mark, so "press 1" survives
as speech. A message that is nothing but emoji now produces no requests at all, which leaves the
speak button correctly disabled instead of sending junk to the engine.

Progressive playback splits the opening chunk at the last sentence end within 220 characters, so
audio starts while the rest of the message is still rendering. It runs before the dialogue-pause
pass, which keys on the last chunk of an utterance and would otherwise attach the pause to the wrong
request. In prefetch-all mode it is skipped: there it would be one more request for no earlier sound.

Autoplay stops trying after three consecutive failed sequences and says so once, rather than turning
every generated message into minutes of silent loading against a dead engine. Any clip that actually
plays clears the count, and the manual speak button always tries.

Patches to upstream files: `packages/client/src/lib/tts-dialogue.ts`,
`packages/client/src/components/panels/settings/TTSConfigCard.tsx`,
`packages/client/src/components/chat/ChatMessage.tsx`,
`packages/client/src/components/chat/ChatArea.tsx`, and the English catalog. All are upstream-edited.

### The TTS engine retries, deadlines, and reports what went wrong

The chat playback engine had no retries: one transient 502 ended the whole sequence, while the game
engine has shipped two attempts with a 350ms linear backoff for months. It also had no deadline of
its own, so an engine that accepted the connection and never answered left the button spinning until
the server gave up. Failures reached the user as a silently flipped button state and a
`console.warn`; the settings card was the only surface that showed a reason.

`packages/client/src/lib/tts-synthesis-policy.ts` is new and holds the timeout, the retry loop, and
the failure classifier, so it can be exercised without the playback singleton and the engine's diff
against upstream stays small. Retries cover timeouts, unreachable hosts, and 5xx; never 4xx, which
would repeat identically, and never a caller abort. The classifier reads the `code` field `/speak`
now returns rather than matching English prose. The client deadline is the server's budget plus 15s
grace so the server's own answer wins the race and the user is told which engine timed out.

Both new knobs are inert unless a caller passes them: the engine defaults to no client deadline and
no retries. That is what keeps the upstream `tts-source-persistence` assertions true, including the
serial-generation and stop-after-first-failure ones, with no edit to that file.

`generateAudio` now goes through `api.raw` instead of the one bare `fetch` left in the client, so it
carries the CSRF header, the admin secret, and the no-store policy every other request gets.

Progressive playback's hardcoded one-chunk lookahead became a bounded ring driven by
`generationConcurrency`; at 1 it issues exactly the same requests in the same order as before. The
between-chunk loading flip now only fires while the next clip is genuinely still coming, instead of
flashing a spinner over a clip the lookahead already had.

The `#2647` orphaned-audio guards are ported from `GameNarration` into the shared engine, which
never had them: every element handed to `play()` is tracked rather than just the current ref, and a
`play()` rejection on an element that is actually running is treated as started. Both cases
otherwise leave a clip nothing can pause.

Failures now raise a localized toast, loaded lazily and only in a browser so the regression suite
never pulls in sonner. A consecutive-failure counter backs the autoplay circuit breaker; it clears
as soon as any clip actually plays.

Patches to upstream files: `packages/client/src/lib/tts-service.ts` (the engine itself, the one to
re-check after a sync) and `packages/client/src/localization/locales/en.json`. Proven by
`scripts/regressions/tts/tts-synthesis-policy.regression.ts`.

### TTS honours a configured timeout, stops on disconnect, and reaches localhost

The provider request budget was the literal `AbortSignal.timeout(60_000)` in the `/speak` handler.
It now comes from `cfg.timeoutMs` (see the entry below), clamped again on read because
`resolveAudioConfig` overlays a connection row onto the parsed blob. No `TTS_SPEAK_TIMEOUT_MS` env
var: the config field is the mechanism, and an env fallback would have been unreachable once the
schema always supplies a value.

Client disconnect now aborts the provider request. The binding is `reply.raw`, not `req.raw`:
on a plain POST the request message completes as soon as Fastify parses the body, so `req.raw`
fires `close` about a millisecond into the handler and would abort every synthesis. Verified
empirically rather than from the docs, because the two differ only under a real socket:
`app.inject` has none, so an inject-only test cannot tell them apart. The regression therefore
drives a real listener for that case.

The provider fetch passes the same budget to undici as `headersTimeout` and `bodyTimeout`. undici's
own 300 s reply cap otherwise ends any longer request as "unreachable" before `TTS_TIMEOUT_MS_MAX`.
Upstream added a parallel setting for #7711 (`requestTimeoutMs` on the TTS card, `audioTimeoutMs` on
each audio connection, 10 to 3600 s); the fork keeps `timeoutMs` and took only this transport fix.
`scripts/regressions/tts-request-timeout.regression.ts` is upstream's lane re-seeded with `timeoutMs`.

`/speak` failures carry a `code` of `timeout`, `unreachable`, or `provider_error` beside the
existing `error` string, so the client can branch without matching English prose. A disconnect
answers 499 rather than logging an error, since the listener is gone. The field is additive and the
existing client reads only `error`/`detail`/`message`.

Loopback is now allowed for every TTS source. `llmFetch` passes `allowLoopback: true` and
`allowMdns: true` unconditionally and `docs/CONFIGURATION.md` already promises that local model
servers keep working, but no TTS policy set it, so a localhost engine needed
`TTS_LOCAL_URLS_ENABLED` where an LLM server never did. The flag still gated private and LAN
addresses at that point; see "Local address controls key on who supplied the URL" below for why it
no longer does. `packages/server/src/services/tts/url-policy.ts` now issues the one policy every TTS
fetch uses; previously `/speak` used pockettts-bypass-or-flag, the PocketTTS probe hardcoded
`allowLocal: true`, and xAI voice listing hardcoded never-local while naming the flag it ignored.
That last one is a deliberate widening: xAI `/speak` was already flag-gated, so the listing was the
outlier. Game audio keeps its own hardcoded https-only ElevenLabs policy.

`/voices` and `/models` parse their query with Zod instead of an untyped cast. Synthesis gets its
own rate-limit bucket (`tts-speak`, 300/min) matched before the generic `/api/tts` rule: a message
is many chunk requests, so at a small chunk size with parallel generation the shared 90/min ran out
and began 429ing `/tts/config` reads mid-playback.

Patches to upstream files: `packages/server/src/routes/tts.routes.ts` and
`packages/server/src/middleware/rate-limit.ts`. Proven by
`scripts/regressions/tts/tts-speak-timeout-abort.regression.ts`, which boots the real app against a
stub engine.

### API-key fields tell password managers they are not logins

`packages/client/src/lib/secret-field-props.ts` holds one set of attributes, spread onto every
secret input: the TTS and connection API keys, the admin secret, the YouTube Data key, and the DeepL
key.

A bare `<input type="password">` reads to a password manager as a login field, so 1Password offers
to save an API key as a website password. The prompt fires on interaction near the field, which in
practice meant one prompt per voice-list refresh.

These are vendor hints rather than a contract (`data-1p-ignore`, `data-lpignore`, `data-form-type`),
and `autoComplete="off"` alone does not stop a save prompt. An extension is free to ignore them.

Patches to upstream files: `TTSConfigCard.tsx`, `ConnectionEditor.tsx`, `SettingsPanel.tsx`,
`AgentEditor.tsx`, `TranslationSection.tsx`. Each is a one-line spread on an existing input.

### NanoGPT is a TTS source, not a base URL

`nanogpt` joins `TTS_SOURCE_IDS`, with `NanoGptTTSProvider` reached from the registry by source as
well as by base-URL detection.

NanoGPT was reachable only by selecting some other source and pasting a `nano-gpt.com` base URL. That
works, and still does, but it exposes one backend: an ElevenLabs source shows ElevenLabs models and
ElevenLabs voices, so Kokoro and the OpenAI models could only be reached by choosing the OpenAI
source and typing a model id from memory, against a voice list that did not match it.

NanoGPT fronts several backends behind one OpenAI-shaped endpoint, and the voice vocabulary belongs
to the backend, not the account: Kokoro takes `af_bella`, the OpenAI models take `alloy`, ElevenLabs
takes a name. `services/tts/nanogpt-catalog.ts` resolves a model to its family, and `/voices` answers
from that rather than from the source, so switching model switches the voice list.

Both voice fields use `PickOrTypeVoiceControl`, a visible select beside a free-text input. The
catalog is real but not exhaustive, so the list has to be browsable while still accepting a MiniMax
or Qwen id or a cloned voice. A datalist input alone satisfies only the second half: the suggestions
appear once you type, so the refreshed catalog looks like it never arrived. That control is the
renamed `PocketTTSVoiceControl`, which already solved the same problem for a different backend; the
PocketTTS strings stay its defaults, so its behaviour there is unchanged.

`/models` fetches `GET /v1/audio-models?type=tts`, which is the only listing NanoGPT publishes. It
falls back to `NANOGPT_TTS_MODEL_IDS` when no key is saved or the call fails. The capability flag is
re-checked while parsing even though `type=tts` filters server-side, so a widened response cannot put
transcription models in a voice dropdown.

Per-model request differences already handled for the base-URL path now apply by source too:
ElevenLabs-branded models take a bracketed emotion cue, reject `speed`, and are forced to mp3
regardless of a saved WAV preference; everything else keeps speed and the saved format.

`TTS_SOURCES_WITH_MODEL_LISTING` decides both whether the card renders a model dropdown and whether
the models query fetches at all. Those two decisions lived in different files as separate source
literals, and disagreeing is silent: the dropdown renders and sits on its fallback entries forever,
looking like the account has no models.

One deduplication came with it. `ttsSourceProfilesSchema` was a hand-listed mirror of the source ids,
and a source missing from it is not a type error at the write site: Zod strips the unknown key, so
the source silently fails to persist a profile and loses its settings on every switch away and back.
It now derives from `TTS_SOURCE_IDS`, and the regression pins the behaviour rather than the shape.

Deliberately not implemented: NanoGPT's native `/api/tts`. It carries voice cloning and the
ElevenLabs stability controls, but answers 202 for the ElevenLabs models and returns a storage URL to
fetch, which is a polling loop plus a second outbound request to a provider-supplied URL. That is
remote provenance and would need the origin pinning the image path uses, so it is its own change.

Patches to upstream files: `packages/shared/src/constants/tts-sources.ts`,
`packages/shared/src/types/tts.ts`, `packages/server/src/routes/tts.routes.ts`,
`packages/server/src/services/tts/openai.provider.ts`,
`packages/server/src/services/tts/provider-registry.ts`,
`packages/client/src/components/panels/settings/TTSConfigCard.tsx`,
`packages/client/src/components/connections/ConnectionEditor.tsx`,
`packages/client/src/localization/locales/en.json`, `docs/media/tts-setup.md`. The two client
components are the collision-prone ones: both carry per-source ternary chains upstream also edits.

Proven by `scripts/regressions/tts/tts-provider-registry.regression.ts` (source dispatch, per-family
voice fallback, format and speed rules, catalog parsing) and
`scripts/regressions/tts/tts-shared-contract.regression.ts` (every source id has a profile slot).

Voices come from the listing, not from the id. `/audio-models` publishes each
model's vocabulary in `supported_parameters.voices` and answers without a key,
so that is the source of truth; `nanoGptModelFamily` no longer picks the voice
list. It still decides the per-family default voice and the mp3/no-speed rule
for ElevenLabs-branded models, which are genuinely id-derived.

The local tables are the offline fallback only, and they are approximations: the
published lists give `tts-1` nine voices against eleven here, `gpt-4o-mini-tts`
thirteen against eleven, Kokoro 33 against 30, and `Elevenlabs-Turbo` 22 against 46. Before this, a model matching no known prefix fell through to OpenAI's list
labelled "OpenAI built-in", so Gemini, Qwen, MiniMax and Inworld were all offered
voices their provider rejects. A model the listing does not describe now reports
none, which is what a hand-typed id should look like.

`/tts/voices` takes an optional `model` override because voices are per model;
the editor asks about the model on screen rather than the saved one. There is no
`/v1/voices` endpoint despite the OpenAI-shaped docs mentioning one: it 404s.

Paragraph breaks reach the chunker. `cleanTTSInputText` gained
`preserveParagraphs`, used only by `buildTTSVoiceRequests`. The chunker splits on
newlines before sentences, but the chat path cleaned the whole message first and
cleaning collapsed every run of whitespace, so nothing was left to split on and
chunking degraded to sentence packing. Cleaning still sees the whole message, so
multi-line constructs such as fenced code are removed as blocks rather than
surviving per line.

Game voice honours the configured chunk size. `GameNarration` and `GameCombatUI`
called `splitTTSChunks` with no options, so they always used the 900-character
default rather than the connection's setting, which is exactly the knob a slow
local engine needs. `resolveTTSChunkCharLimit` is exported for them.

### Local address controls key on who supplied the URL

`PROVIDER_LOCAL_URLS_ENABLED`, `TTS_LOCAL_URLS_ENABLED` and `STT_LOCAL_URLS_ENABLED` now default to
`true`, with an explicit `false` restoring deny. `IMAGE_LOCAL_URLS_ENABLED`,
`DEEPLX_LOCAL_URLS_ENABLED`, and `WEBHOOK_LOCAL_URLS_ENABLED` are unchanged. The speech-to-text
server for Calls is typed into Connections like the other two, so it follows the same rule.

Five flags with one shape were being read as one policy, but they guard two different situations.
The axis that matters is URL provenance, not subsystem. A provider or TTS base URL exists because
the operator typed it into Connections or the TTS card; that operator already reaches their own LAN
from the browser, so denying the server the same reach stops no attacker and costs an `.env` edit on
exactly the self-hosted setups the feature is for. The remaining three fetch a URL some other party
supplied, so whoever picks the address cannot also flip the flag that permits it.

DeepLX was checked rather than assumed, and it belongs with the second group. Its URL does not come
from server storage: it rides the `/api/translate` body from per-chat metadata
(`ChatArea.tsx` seeds the store from `chatMeta.translationDeeplxUrl`), and
`st-chat.importer.ts` merges an imported SillyTavern chat's `marinara_metadata` through a
**denylist** of six branch/scene keys. An imported chat therefore supplies `translationDeeplxUrl`,
`translationProvider`, and `autoTranslate` together, and `use-generate.ts` fires the fetch after each
generated message with no click. Verified by importing a crafted chat against a real DB: all three
keys survived while the control key `branchParentChatId` was stripped.

Two consequences beyond the defaults:

- The Android-only auto-enable in `isProviderLocalUrlsEnabled` is gone, since it is now the
  behaviour everywhere.
- `TTS_SOURCE_DEFINITIONS[...].localByDefault` is deleted and `ttsUrlPolicy()` takes no source.
  PocketTTS used that field to bypass the flag, which made an explicit opt-out silently partial: an
  operator who hardened the install still had one source reaching the LAN.

Patches to upstream files: `packages/server/src/config/runtime-config.ts`,
`packages/server/src/routes/tts.routes.ts`, `packages/shared/src/constants/tts-sources.ts`,
`packages/client/src/lib/tts-error-notice.ts`, `packages/client/src/localization/locales/en.json`,
`.env.example`, `docs/CONFIGURATION.md`, `docs/REMOTE_ACCESS.md`, `docs/TROUBLESHOOTING.md`,
`docs/connections/local-self-hosted.md`, `docs/media/tts-setup.md`, `docs/conversation/calls.md`.
The runtime-config and docs edits are the collision-prone ones: upstream owns the flag defaults and
the configuration table.

Merge recipe for that table: keep the fork's rows and the fork's row order. The prose under it
reads "Set the first three to `false`", which means `PROVIDER_LOCAL_URLS_ENABLED`,
`TTS_LOCAL_URLS_ENABLED` and `STT_LOCAL_URLS_ENABLED`. Upstream orders them provider, image, tts, so
taking upstream's order silently repoints that sentence at the image flag. Conflicted this way at the
2026-08-29 sync. In `.env.example`, an upstream `TTS_LOCAL_URLS_ENABLED=false` line arriving below
the fork's `=true` overrides it, since the later line wins.

`scripts/regressions/speech-to-text-server.regression.ts` (upstream's) sets the STT opt-out before
its deny assertions and checks the default is on.

Proven by `scripts/regressions/tts/tts-speak-timeout-abort.regression.ts` (LAN allowed with the flag
absent, denied with it `false`, loopback unconditional) and
`scripts/regressions/tts/tts-shared-contract.regression.ts` (source definitions carry no URL-policy
field).

### TTS source metadata and synthesis tuning have one definition

Local TTS engines were unusable. The reported symptom was "no paragraph splitting, no timeout
settings, no nothing"; splitting existed (900 chars, newline to sentence to clause to word) but
everything around it defeated it. The provider request budget was the literal
`AbortSignal.timeout(60_000)` in `tts.routes.ts` with no env var and no config field anywhere, so a
CPU engine needing longer could only be accommodated by editing source.

The list of TTS sources and their default base URL, model, and voice existed in six places: two
shared Zod enums, a shared const tuple, two tables in `tts.routes.ts`, and two more in the client,
one of which carried a comment saying it mirrored the other.
`packages/shared/src/constants/tts-sources.ts` now holds `TTS_SOURCE_IDS` and
`TTS_SOURCE_DEFINITIONS`, and every one of those sites derives from it. Per-model behaviour (ElevenLabs speed support, OpenAI speech instructions,
forced formats, auth headers) is deliberately absent from the table: it varies by model rather than
by source, so it stays in the request builders.

`ttsConfigSchema` gains `timeoutMs`, `chunkCharLimit`, `maxRetries`, and `generationConcurrency`,
all per source profile because a local CPU engine and a cloud API want opposite values. Defaults
reproduce today's behaviour exactly (60000 / 900 / 1 / 1) except `maxRetries`, which defaults to 1:
the chat path had no retries at all while the game path has shipped two attempts with backoff for
months, and one transient 502 killed an entire sequence. `progressivePlayback` now defaults to true,
which reaches only installs without a parseable saved blob, since `PUT /config` stores the fully
parsed object and a saved config therefore carries its own explicit value.

The per-source profile field list also existed three times: the Zod `pick`, `ttsSourceProfileFromConfig`,
and `TTSConfigCard`'s `defaultSourceProfile`. The latter two now derive from the schema by parsing,
so a field added to the pick cannot silently vanish from saved profiles. The card's `buildPayload`
is a fourth copy, but it is typed `TTSConfig`, so the compiler catches an omission there; its
source-switch restore path is not type-checked and is pinned by regression instead.

Patches to upstream files: `packages/shared/src/types/tts.ts`, `packages/shared/src/types/connection.ts`,
`packages/shared/src/schemas/connection.schema.ts`, `packages/shared/src/index.ts`,
`packages/server/src/routes/tts.routes.ts` (local tables deleted, six call sites repointed),
`packages/client/src/components/panels/settings/TTSConfigCard.tsx`, and
`packages/client/src/components/connections/ConnectionEditor.tsx`. All are upstream-edited;
`tts.routes.ts` and `TTSConfigCard.tsx` are the ones to re-check after a sync.

Proven by `scripts/regressions/tts/tts-shared-contract.regression.ts`. The upstream
`tts-source-persistence.regression.ts` imports moved helpers and asserts against `tts.routes.ts`
source text, and passes unedited.

### A TTS engine is a saved connection, not a settings page

Text to Speech was configured in a card that edited one settings blob, while audio _connections_
already existed and the server already preferred them. That left two editors for the same effective
settings and no way to keep more than one engine: the blob held a saved profile per source,
reachable only by switching a dropdown, so anyone running a cloud voice and a local one had to
remember which fields belonged to which.

An audio connection now owns everything about how an engine speaks, and the connection editor
configures it end to end: source tiles, model picker, a voice picker fed by that connection's own
catalog, synthesis defaults, voice casting, and a Test voice button that speaks through the
connection being edited. Several engines can be saved and switched with the category default,
exactly like model connections.

Casting moved with it. A voice ID only means something to the engine that issued it, so
per-character voices, the narrator voice, and the NPC pools belong to the connection rather than to
one global list an engine switch would invalidate.

The card keeps what is genuinely app level: the master switch, auto-play, progressive playback,
dialogue handling, the speaker extractor, and cached clips. It went from 1891 lines to 656 and now
names the connection that answers, offers a dropdown of the saved audio connections to change it,
and links straight into the one selected.

Behavior changes worth knowing:

- **The gate changed.** Speech required the card's master toggle even when a working default
  connection existed, so anyone who configured a connection and never opened the card got
  `400 TTS is not enabled`. It is now allowed when no settings were ever stored, while a stored
  toggle set to off is still honored, so an upgrade cannot re-enable speech somebody switched off.
  Unparseable stored settings count as stored, for the same reason.
- **A connection's settings win over the app-level values, field by field**, and only where it
  stores one. A knob it never set still follows the app-level setting, so an untuned connection
  behaves exactly as before.
- **Boot migration** turns every configured source profile into a named connection seeded with that
  profile's knobs. Configured means evidence somebody chose it: a key, an address that is not the
  source default, or a local engine. Only the source that was speaking becomes the default, so an
  install with speech off gains presets but no voice. Re-runs never overwrite settings edited since.
- **Cache keys carry the resolved connection** (`chat-voice-line-v3`, `game-voice-line-v3`/`v4`,
  `combat-voice-v2`). Two connections can look identically configured and still be different
  engines, so without it switching replays the previous one's audio. Existing clips retire once.
- **A game pinned to an audio connection now speaks through it.** Its sound effects and music
  already did; narration and combat lines went to the category default, so one game could score and
  speak on two engines.
- **`GET /api/tts/effective-config`** returns the merged config plus which connection answered and
  whether speech is enabled. Clients read it instead of re-deriving resolution, which is what
  `GameSurface` had been doing in TypeScript, quarantine rules included.
- **The engine is switched where speech is configured.** The card reported which connection
  answered but could not change it, so the only way to switch engines was the Connections defaults
  section, a collapsed panel two screens away that never mentions speech. Its picker writes the same
  audio category default that section writes, so there is one selection rather than two that drift,
  and it lists only audio connections through the filter the game setup wizard already uses. What is
  picked and what speaks are still separate questions: a fallback row or the legacy blob resolves
  when nothing is picked, and a line under the dropdown says so.
- **The empty audio default names what answers.** It read "No default audio connection", which
  reads as silence, when resolution actually falls through to the audio fallback row and then to the
  app-level Text to Speech settings. Both the defaults section and the card now read "Use the
  fallback, then the Text to Speech settings", word for word, because it is one flag rather than two
  controls to reconcile. The key was renamed rather than reworded, so the Korean translation of the
  old meaning falls back to English instead of confidently stating something untrue;
  `check-locales.mjs` rejects a locale key English no longer has, so `ko.json` drops the orphan.
- **Cached clips can be cleared, not only exported.** The card reported "30 clips, 26 MB" next to a
  download button with no way to delete them, so the only route was clearing site data, which takes
  everything else with it. `clearCachedTTSAudio` empties both IndexedDB stores plus the in-memory
  copy, behind a destructive confirm because anything spoken again is synthesized again. Clearing
  only the blob store would have left the metadata rows the summary counts, so the panel would have
  reported clips that no longer exist. Requests already in flight are left to finish and re-cache:
  that audio is paid for and playing.
- **Voice discovery states where the list came from, and finds cloned voices.** The
  OpenAI-compatible source is the lane every local engine arrives through, and it reads
  `GET {baseUrl}/audio/voices`, which is the path vLLM Omni documents. Two corrections.
  A listing that fails falls back to OpenAI's own six names, correct for `api.openai.com`, which
  publishes no listing, and misleading for a local engine that simply did not answer; the response
  already carried `fromProvider` and the editor ignored it, so a wrong list was indistinguishable
  from a right one. The picker now says the endpoint published nothing. Separately, vLLM Omni
  returns cloned voices in an `uploaded_voices` array and its example also mirrors those names into
  `voices`, so reading `voices` alone passes against the documented payload and loses every cloned
  voice on a build that does not mirror. Both arrays are merged, and a clone keeps the
  `speaker_description` that identifies it.
- **`/connections/:id/models` and `/:id/test` work for audio.** `PROVIDERS.audio.modelsEndpoint` is
  the empty string and the generic branch coalesces with `??` rather than `||`, so "Fetch Models"
  requested the bare base URL with an ElevenLabs header whatever the row targeted.

Patches to upstream files, all of which a merge can revert silently:

- `packages/server/src/routes/tts.routes.ts`: resolution moved to
  `services/tts/audio-config-resolution.ts` and is imported back; four call sites take the new
  return shape; `/effective-config` added; `fetchProviderModels`/`fetchProviderVoices` exported.
  `LEGACY_TTS_CONFIG_SENTINEL` is re-exported from here because it was part of this module's
  surface. The PocketTTS probe cache shape, the adjacent `clearPocketTtsApiModeCache` pair in
  `PUT /config`, and the extractor debug literal are read as source text by an upstream-owned
  regression and must stay put.
- `packages/server/src/routes/connections.routes.ts`: early `provider === "audio"` branches in
  `/:id/models` and `/:id/test`. The generic `??` line is deliberately left alone.
- `packages/server/src/db/schema/connections.ts`, `packages/shared/src/types/connection.ts`,
  `packages/shared/src/schemas/connection.schema.ts`,
  `packages/server/src/services/storage/connections.storage.ts`: the `audio_settings` column and its
  mapping. No `STORAGE_VERSION` bump: that constant has only ever moved for file-sharding changes,
  and an additive nullable column normalizes to null on rows written before it existed.
- `packages/shared/src/types/tts.ts`, `constants/tts-sources.ts`, `src/index.ts`: the effective
  config response type, `baseUrlMode`, and the new module's export.
- `packages/client/src/components/connections/ConnectionEditor.tsx`: the audio branch renders
  `components/connections/audio/*`; the generic Base URL and Model groups are gated on
  `!isAudioProvider`. **On a conflict here, keep the component call and port upstream's intent into
  the audio components.** Upstream rewrites and reformats this file often.
- `packages/client/src/components/panels/ConnectionsPanel.tsx`: one line, the audio pair's
  `primaryEmptyLabel` key. The section is otherwise untouched.
- `packages/client/src/components/panels/settings/TTSConfigCard.tsx`: gutted in place, keeping the
  file and export so `ConnectionsPanel` needs no edit. **Identity-half changes from upstream port
  into `components/connections/audio/`; playback-half changes apply here.** Its payload spreads the
  config the server last returned, so a field upstream adds round-trips untouched rather than being
  wiped by a partial save.
- `packages/client/src/lib/tts-service.ts`, `lib/tts-dialogue.ts`, `lib/tts-audio-cache.ts`,
  `lib/connection-transfer.ts`,
  `hooks/use-tts.ts`, `hooks/use-connections.ts`, `components/chat/ChatMessage.tsx`,
  `components/chat/ChatArea.tsx`, `components/game/GameNarration.tsx`,
  `components/game/GameCombatUI.tsx`, `components/game/GameSurface.tsx`,
  `components/modals/CreateConnectionModal.tsx`, `components/layout/ModalRenderer.tsx`,
  `packages/server/src/app.ts`: additive. GameSurface's `/tts/game-audio` call is pinned as source
  text by `open-issues.regression.ts`; only how `gameAudioConnectionId` is derived changed.

Proven by `scripts/regressions/tts/tts-audio-connection-resolution.regression.ts`,
`tts-audio-connection-migration.regression.ts`, and `tts-audio-connection-ux.regression.ts`.

Upstream's Character Editor Voice section (`CharacterVoicePicker.tsx`) edits the speaking cast, not
the app-level settings it was written against. A connection's `audioSettings` override those
settings, so a voice saved there would show as saved and never be spoken. `PUT
/tts/config/voice-assignment` and `/voice-mode` now write the resolved speech connection's
`audioSettings`, starting from the cast it speaks with, and fall back to the app-level settings only
when no audio connection exists. The picker reads `useEffectiveTTSConfig`, lists that connection's
voices, and previews through it. Proven by `tts/tts-voice-assignment-connection.regression.ts`;
upstream's `tts-voice-assignment-route` still covers the fallback.

Upstream's answer to the same problem (#7848, `978e5c3fc`) lets the card pick an Audio connection as
its Source and keeps voices per connection ID in the settings blob. The fork does not take it: the
card stays a playback card, and speech picks its engine through the audio connection defaults.
`connectionId` and `connectionProfiles` stay in `ttsConfigSchema` so upstream code that reads them
compiles; the fork never sets them, so every reader takes its no-connection path. Upstream's
`tts-audio-connection-source` lane is retired, and the Source test in `e2e/tts-pcm-settings.e2e.ts`
is skipped through `e2e/fork-excluded-tests.ts`. Upstream's avatar voice sync (`subscribeBlobReady`,
the autoplay `announceVoice` events) is kept around the fork's synthesis path.

Deferred: a per-chat audio override, matching the per-chat model connection. The plumbing is in
place, since `useEffectiveTTSConfig` takes an optional connection id and speak requests carry one end
to end, so it is a chat-settings block plus one schema field.

### An audio connection can send parameters its backend understands

`TTSConfig` was a fixed field list and every provider ended in a literal `JSON.stringify({...})`, so
there was no path for a key the app did not already know. The engines that most need one are the
local ones: Chatterbox reaches Marinara through the generic OpenAI-compatible lane and takes
`exaggeration`, `cfg_weight`, `temperature` and `language_id`, none of which could be sent.
ElevenLabs `voice_settings.similarity_boost` and `style` were equally unreachable, and the game-audio
generator hardcoded `prompt_influence: 0.3` and `force_instrumental: true` inside the route. LLM
connections have had the escape hatch since forever, as `customParameters`.

`audioParameters` is keyed by `AUDIO_PURPOSES`, so speech, sound effects and music carry their own.
That is what makes the game-audio constants addressable without letting a speech knob leak into a
music request. It joins `ttsConfigBaseSchema` and the `ttsSourceProfileSchema` pick, and reaches
`audioConnectionSettingsSchema` through the existing omit-identity derivation, so it is per source,
per connection, salvage-parsed, and carried by a connection export with no code in any of those four
places. **No new column and no `STORAGE_VERSION` bump**: it lives inside the existing `audio_settings`
JSON.

Behaviour worth knowing:

- **Absent means inherit, and an empty record changes nothing.** A connection nobody parameterized
  sends a byte-identical request body. `tts-audio-parameters.regression.ts` asserts that for all five
  providers, which is what lets every pre-existing body pin in `tts-provider-registry.regression.ts`
  keep standing unedited.
- **One key is protected: the content.** A parameter may add or replace anything except the text the
  caller asked to be rendered, and an attempt warns rather than being dropped in silence. The key
  differs per backend (`input`, `text`, `prompt`), so `contentKey()` is overridable; one hardcoded
  name would have guarded the wrong field on three of five backends.
- **Overriding a computed value is allowed and reported.** `music_length_ms` comes from the scene, and
  a connection that pins it wins, with a warn naming the key. Two plain objects merge instead of
  replacing, so `voice_settings.style` arrives without erasing `stability`, and that case does not
  warn.
- **The catalog is presentation only.** `constants/audio-parameters.ts` decides which knobs an editor
  offers and how they render; a key it does not know is still sent and still gets a row. Sets are
  offered, never inferred: several Chatterbox servers exist with different surfaces, and an
  OpenAI-compatible base URL says nothing about what answers it. Supporting another engine is one set
  plus its help strings.
- **`GET /api/tts/effective-request`** answers with the request a lane would send, built and not sent,
  key masked. Only possible because providers do no I/O. Redaction covers the URL and headers; the
  body is the user's own content and scrubbing it could mangle text that merely resembles the key.
- **`maxRequestsPerMinute` now applies to audio.** The value was always saved and registered in the
  throttle registry by `withDecryptedKey`, but the editor hid the field for media providers and
  nothing on the TTS path read it. Both routes reserve a slot before their deadline starts, so waiting
  never eats the synthesis budget.
- **A provider 429 is answered as 429**, with `code: "rate_limited"` and the provider's own
  `Retry-After`. Both routes previously flattened every failure to 502, so the client retried on a
  fixed 350 ms curve and the delay was discarded. The client now sleeps the reported delay, capped at
  30 s because silence is worse than a reported failure. `rate_limited` is the one 4xx
  `isRetryableTTSFailure` must not read as permanent.
- **`TTSSpeechRequest` is now `TTSProviderRequest`**, since game audio produces the same shape.

Patches to upstream files, all of which a merge can revert silently:

- `packages/server/src/services/llm/base-provider.ts`: `deepMergeRequestBody` and
  `isUnsafeRequestBodyKey` move to `lib/request-body-merge.ts` and are imported back. The file keeps
  upstream's private `isPlainRecord`, which `scripts/helper-copies.txt` lists; the extracted module
  re-exports the shared `isRecord` under that name. A prototype
  pollution guard that exists twice is one that eventually disagrees with itself. **On a conflict take
  upstream verbatim and re-express any change it makes to the merge inside the extracted module.**
- `packages/server/src/services/llm/rate-limit-aware-provider.ts`: the pacing cursor, `abortableDelay`
  and `reserveThrottleSlot`'s body move to `services/connections/outbound-request-pacer.ts`.
  **The synchronous-undefined return is load-bearing and must survive**: it is what keeps the
  decorator's inner admission slot acquisition in the same microtask, and awaiting an already-resolved
  value there would briefly open the concurrency gate. **On a conflict take upstream verbatim and
  re-express its changes inside the extracted module**, then run
  `outbound-request-pacer.regression.ts`, which pins that contract, the interval spacing, and the
  abort rollback.
- `packages/server/src/routes/tts.routes.ts`: the ElevenLabs game-audio body builder moves to
  `elevenlabs.provider.ts`, both routes reserve a pacing slot and branch on a rate limit, and
  `/effective-request` is added. The upstream source-text pins in
  `tts-source-persistence.regression.ts` sit outside all four ranges, and the `/tts/game-audio` shape
  pinned by `open-issues.regression.ts` is client-side.
- `packages/shared/src/types/tts.ts`: `audioParameters` beside the fork's existing tuning block, plus
  its 8 KB per-lane cap.
- `packages/client/src/components/connections/ConnectionEditor.tsx`: one mount for
  `components/connections/audio/AudioParameterSection.tsx`, and the Max requests per minute
  `FieldGroup` no longer hidden for audio.
- `packages/client/src/lib/tts-service.ts`, `lib/tts-synthesis-policy.ts`, `lib/tts-error-notice.ts`,
  `hooks/use-tts.ts`: the rate-limit failure kind, the delay it carries, and the preview query.

The retired per-prompt 30-second music length goes with the extraction. That branch was already
unreachable behind the route's own context requirement.

Proven by `scripts/regressions/tts/tts-audio-parameters.regression.ts`,
`outbound-request-pacer.regression.ts`, and the extended `tts-shared-contract`,
`tts-provider-registry`, `tts-synthesis-policy`, `tts-audio-purpose-routing` and
`tts-audio-connection-ux` lanes.

Deferred: a managed parameter registry in app settings, the audio twin of
`managedCustomParameters`. The catalog plus free rows covers the need today. Kokoro and AllTalk get
catalog sets once their request surfaces are verified; nothing else changes when they do.

### Speaker tags have one grammar, and it is well-formed markup

Group chat dialogue colouring asked models for `<speaker="Amy">`, which is not valid markup: an
attribute needs a name. Models emit `<speaker name="Amy">` whatever the prompt says, so the colour
lookup missed and fell through to the default, silently, because a missing speaker match is
indistinguishable from an untagged line.

The first attempt rewrote the model's output into the malformed spelling on the way in. That kept
the wrong format canonical and bought a repair step to maintain forever, so it was replaced:
`packages/shared/src/utils/speaker-tags.ts` now holds the whole grammar, readers accept both
spellings, and writers emit the well-formed one. Tolerance covers stored history, which is finite,
rather than model behaviour, which is not, and nothing rewrites a model's output.

Twelve consumers each carried their own copy of the pattern and now import it: prompt history
stripping, the individual-mode unwrap, narration NPC harvesting on both server and client, three
TTS sites, the conversation grouping check, the shared segment parser, and the chat renderer's HTML
detection plus both of its render paths. The regression forbids any other file from spelling the
tag out in code, which is the guard that would have prevented the original divergence.

Details worth keeping:

- **The malformed spelling existed for a reason.** Messages can render as real HTML, so a speaker
  tag has to be distinguishable from content markup. Matching the tag _name_ does that just as well,
  which is what freed the spelling to become well-formed.
- **Regexes come from factories, never a shared instance.** A module-level `RegExp` with `g` carries
  `lastIndex` between callers, so one consumer's partial scan moves where the next one starts.
- **The name is capture group 1 or 2, not a back-referenced quote.** Two callers run the pattern
  inside a heterogeneous `patterns` array and read `match[1]`, so a leading quote group would have
  handed them the quote character.
- **`parseSpeakerTags` locates opener and closer separately.** A single span pattern's lazy body
  rescans to end-of-string from every opener, which made 50k openers with no closer quadratic. That
  is the case `code-scanning-content-parsing.regression.ts` guards, and a span-pattern rewrite broke
  it. Searching for the closer restores the original early exit.
- **A name containing a double quote is now representable**, because `formatSpeakerTag` switches to
  single quotes and the readers accept either.
- Both prompt sites call `groupSpeakerInstruction` (`generate-route-utils.ts`, upstream #10594),
  which builds the text from `formatSpeakerTag`, so it can no longer drift from what the app parses.
  Live generation and the preview both name the available characters.
- Upstream's `splitRoleplaySpeakerParts` (`speaker-segments.ts`) compiles its pattern from
  `speakerOpenTagRegex` and `speakerCloseTagRegex`, and `createSpeakerPartSplitter`
  (`lib/markdown-code.ts`) prefilters case-insensitively, so a `<speaker name="...">` reply splits
  and colours like the bare spelling. `roleplay/grouped-speaker-segments` pins it.

Patches to upstream-edited files, all of them replacing a private copy of the grammar with the
shared one: `generate.routes.ts`, `chats.routes.ts`, `generate-route-utils.ts`, `game.routes.ts`,
`ChatMessage.tsx`, `ConversationView.tsx`, `GameSurface.tsx`, `tts-dialogue.ts`,
`speaker-segments.ts`, `markdown-code.ts`, the `group-prompts` lane's example tag, and three
assertions in `code-scanning-content-parsing.regression.ts` that
pinned the decoder's old output.

### Character cards collapse to a header

A cast of eight fills the tracker with cards you scroll past to reach the one you want. Each
character card now collapses to a one-line row carrying its avatar, emoji, name and mood, with a
collapse-all toggle in the Present Characters header.

Collapsed keys persist per chat in `trackerCollapsedCharacterKeys`, alongside the existing
`trackerFeaturedCharacterKeys`. Both now run through one `useCharacterCardKeySet` hook rather than
two copies of the same write-through-to-metadata logic; `useFeaturedCharacterCards` is a thin
wrapper over it, kept so upstream references to that name still resolve.

Featured and compact stay the only groups. Collapsing swaps what an entry renders as, never which
group it lands in, so a card holds its place in the list whether it is open or shut. Routing
collapsed entries into a third group under the open ones was tried first and was wrong: shutting one
card of eight sent it to the bottom, which is a re-sort, not a header.

In the two-column compact grid a collapsed row spans the full width and closes its line, so the
trailing ghost slot can no longer be a parity of the entry count. It is derived by walking the flow
instead.

Two details worth keeping:

- Collapse-all enumerates the live characters rather than reading the stored set, so keys left
  behind by departed characters cannot leave the button stuck reporting "all collapsed".
- Removing a character drops its collapsed key as well as its featured one. Without that, a later
  character resolving to the same key renders collapsed for no visible reason.

The row's avatar is plain `object-cover`. It first applied `getAvatarCropStyle(character.avatarCrop)`,
which crashed the panel: `avatarCrop` is typed `unknown` because it can still be raw JSON text from
storage, and `isLegacyAvatarCrop`'s `"zoom" in c` throws on a string. The cast that silenced the
compiler was the bug. `normalizeAvatarCrop` would have parsed it, but the deeper point is that no
other tracker avatar honours `avatarCrop` at all -- the panel frames with `portraitFocus` and
`portraitZoom` -- so the crop would have framed a character one way collapsed and another expanded.
The regression now forbids `getAvatarCropStyle` anywhere in the panel, and forbids casting
`avatarCrop` rather than parsing it.

Display only. Nothing in the collapsed path touches `presentCharacters`, and no server file knows
the metadata key, so a collapsed character reaches the prompt exactly as an expanded one does. The
regression pins that, because the tempting future optimisation is to stop sending them.

### Tracker line boxes scale with the tracker font scale

Font sizes in the panel come from `--tracker-fs-*`, which multiply by `--tracker-text-scale` (the
user's S/M/L/XL setting) and `--tracker-panel-font-scale`. Every `line-height` was a fixed rem and
did not. At the default size L the multiplier is 1.3, so a 0.625rem gauge label rendered at
0.8125rem inside a `leading-3` line box of 0.75rem: a line box smaller than its own font.

`FittedText` needs `overflow-hidden` for its ellipsis, so the excess was sheared rather than
overflowing. Descenders lost their tails on y, g, p and on the Polish tails in a, e. It read as
several unrelated bugs (stat gauge labels, the featured nameplate, detail fields) because it
surfaced wherever a glyph happened to have a descender.

All 38 length-valued line heights in `features/tracker-panel` are now unitless ratios, which are a
proportion of the element's own font-size and therefore track both scales with no token. That also
made 8 per-breakpoint `line-height` overrides redundant, since a ratio already follows whatever
font-size the breakpoint sets. Ratios preserve the value each site was designed at, floored at 1.25
so a descender clears the box.

Fixed heights that capped scaled text became floors in the same pass: the nameplate frame and its
name editor, the stat-name and value editors, and the quest title and objective rows.

`pnpm regression:...` lane `tracker-line-height-scale` forbids any length-valued `leading-` in the
panel and self-checks its own pattern against four legal and four illegal spellings.

The `globals.css` line-height allowlist under `[data-tracker-content-constrained="true"]` is left
alone. It keys on literal class strings that no longer appear in the panel, so it is inert here, but
it still covers shared components rendered inside the panel from elsewhere.

### Stat gauges wrap instead of scrolling off the edge

The gauge rail was a `snap-x` carousel with `scrollbar-hide`. In a fixed-width panel that meant a
fifth stat sat past the right edge with no visible affordance that anything was there.

The featured card capped its stat band at `max-h-[7.75rem]`, which moved the clipping from the right
edge to the bottom one once gauges wrapped: a second row scrolled out of sight. The cap now applies
to bar mode only, which is a scrolling list by design; gauge mode sizes to its rows.

The dashed-circle icon placeholder rendered on every gauge with no icon. It is a control, not data,
so it now appears only in edit mode, alongside the rest of them. Gauges that do carry an icon are
unchanged. The gate compares `editMode === true` rather than testing truthiness, because
`RoleplayHUDPanels` renders gauges outside the lock provider and reads `undefined` there.

Removing the icon and label's `-translate-y-1` fixed a collision the taller line boxes exposed: both
nudges were compensating for the cramped metrics, so once the stack sized correctly they pushed the
placeholder into the gauge arc.

Three or more gauges now lay out as `grid-cols-[repeat(auto-fit,minmax(4.25rem,1fr))]`, which wraps
into equal columns and needs no per-count breakpoint. Two or fewer keep the flex rail, because that
case always fits one row and carries the ornament rails and dividers. Dividers are dropped in the
wrapping mode: a divider element cannot know where a wrapped row breaks.

### One drag-resize primitive for the sidebar

`AppShell.tsx` carried two near-identical inline resize implementations (~40 lines each) for the left
sidebar and the right panel, differing only in the clamp expression.
`packages/client/src/hooks/use-panel-resize.ts` now owns it, with pointer events instead of mouse
events and `setPointerCapture`, so touch and stylus work: the old handlers listened for
`mousemove`/`mouseup`, which never fire in the Android WebView wrapper. The live width reaches React
through `onPreview`, coalesced to one update per frame.

Keyboard handling and the `role="separator"` / `aria-valuenow` markup were already correct upstream
and are preserved, with arrow directions derived from which edge the panel is anchored to.

`open-issues.regression.ts` asserted the old settings-sync projection carried `trackerPanelSizeProfile`.
That contract changed deliberately, so the assertion now pins width and density instead. That lane is
still red on the pre-existing upstream `ConnectionEditor.tsx` failure recorded in the
marinara-validation skill.

### Game-state characters are repaired at the boundary

`PresentCharacter` declares `characterId`, `name`, `emoji`, `mood`, `customFields` and `stats` as
non-nullable, but a snapshot is agent JSON: a custom tracker prompt omits whatever it never mentions,
and a character with no card of its own has no id. TypeScript then vouches for values that are not
there, so `strictNullChecks` gives no protection exactly where the data is least trustworthy. Two
crashes came from this in one session.

An audit of the stored snapshots found the live violations: 1 character of 128 with no `characterId`,
3 with no `emoji` or `mood`, and 3 with neither `stats` nor `customFields`. Every consumer of those
last five happened to be guarded; `characterId` was not.

Rather than keep guarding consumers, `packages/client/src/lib/game-state-normalize.ts` repairs the
character list inside `normalizeGameState`, the single store action all 37 writers funnel through.

Two constraints it must respect, both mutation-verified:

- **Unknown keys survive.** A custom prompt's nested output lives directly on the character and is
  read back by `readCharacterExtras`; rebuilding from known keys would delete it.
- **Untouched objects keep their identity**, so downstream memoization does not churn on every
  snapshot.

Nullable fields are deliberately left alone: their declared type already admits null, consumers
handle it, and rewriting `undefined` to `null` would risk overwriting on a write-back.

### Tracker sidebar crashed the app shell on a character with no card

`normalizeLookupCharacterIds` in the tracker sprite lookup trimmed every id it was handed. It is fed
`presentCharacters.map((c) => c.characterId)`, and `PresentCharacter.characterId` is typed string but
arrives as agent JSON -- a character with no card of its own carries none. One such character made the
sidebar throw inside a `useMemo`, which the app recovery boundary caught as
`Cannot read properties of undefined (reading 'trim')`, replacing the whole screen.

Reproduced from a real snapshot: one present character across 128 had no `characterId`, so that chat
crashed deterministically whenever its tracker was open.

The normalizer moved to `lib/sprite-expressions.ts`, which is React-free and already owns
`isSpriteLookupCharacterId`, so `scripts/regressions/roleplay/tracker-sprite-lookup.regression.ts` can pin it.
Mutation-verified. Every other `characterId` trim in the feature was already optional-chained; this
was the only hole.

Same class as the featured card's `character.name.trim()`, fixed alongside it: fields the type system
calls `string` that are really untrusted model output.

### Detached tracker panel leaves the docked panel unresponsive

`AppShell.tsx` created one `trackerPanelHost` div for the lifetime of the shell and physically moved
it into the detached window's document (`TrackerPanelDetachedWindow` appends it to `popup.document.body`).

React attaches its delegated event listeners to a portal container once, in `preparePortalMount`, and
marks the node so it never attaches again. Closing the movable window tears down that document and
drops the listeners with it. The node was then moved back into the main document, so the panel
rendered normally and CSS `:active` still fired on its buttons, but no handler ran: React had a live
tree pointed at a container nothing was listening on.

Reproduced by closing the movable window directly rather than using the Dock button. The Dock button
path happens to survive because it closes the popup from the opener, so nothing else changes.

Fix: mint a fresh host node when a detach session ends. A new container makes React unmount the old
portal and run `preparePortalMount` again on a node in the live document. Patch is
`createTrackerPanelHost()` plus one effect keyed on the detached flag, in `AppShell.tsx` -- an
upstream file this fork already patches elsewhere.

Not covered by a regression: the failure needs a real second browsing context, which the smoke suite
does not drive.

### Message action row wraps on narrow phones

`ChatMessage.tsx` renders the per-message action row (copy, edit, branch, delete, and the
conditional reasoning / stored-guidance / rewrite actions) as a bare `flex` of `shrink-0`
buttons with no wrapping. A full assistant row is 12 buttons, and the roleplay message body is
capped at `calc(100% - avatar space)`, so below roughly 375px the row overflows to the right and
the trailing buttons leave the viewport entirely. Measured at 390/375/360/344/320px: Delete is
unreachable from 360px down, and Branch from here joins it at 320px. User rows are unaffected,
being max-content sized and anchored right.

Both action rows in `ChatMessage.tsx` (the roleplay layout and the default layout) now carry
`max-w-full flex-wrap`, so the buttons wrap to a second line instead of overflowing. The
conversation surface uses `ConversationMessageActions`, an absolutely positioned pill that does
not overflow, and is unchanged.

Patches to upstream files: `packages/client/src/components/chat/ChatMessage.tsx` and
`e2e/core-flows.e2e.ts`. Covered by the mobile-only e2e spec `Message actions stay inside the
viewport on a narrow phone`, which fails without the patch with
`clipped=true offscreen=[Delete]`.

### Message controls can sit above the message

The swipe selector and the per-message action row (copy, edit, regenerate, delete, and the
conditional actions) render below the message body on every surface. On a long reply that puts
the swipe arrows a scroll away from the text they belong to.

`messageControlsAbove` in `ui.store.ts` moves both rows above the message body instead, keeping
the speaker name and timestamp on top. It defaults to off, is synced and persisted like the other
appearance settings, and is exposed as "Show message controls above messages" in Settings ->
Message Tools. All five layouts honor it: the roleplay and texting rows in `ChatMessage.tsx`, and
the bubble, line, and grouped layouts in Conversation mode.

Placement is DOM order rather than CSS `order`, so keyboard focus follows what the eye sees.
`ConversationMessage.tsx` builds one `messageControls` node carrying the swipe row and the action
row together, and hands it to the bubble and line layouts through a `controlsSlot` prop, since only
the layout knows where the name header ends. The grouped layout builds the same node and gates both
placements itself. Swipes and actions have to travel together: splitting them strands the swipe row
below the body while the actions move above it, and the trailing `[data-card-css]` wrapper in the
grouped layout counts neither, so it collapses rather than painting an empty themed box.

Patches to upstream files: `ui.store.ts`, `ChatMessage.tsx`, `ConversationMessage.tsx`,
`ConversationMessageShared.tsx`, `ConversationMessageBubble.tsx`, `ConversationMessageLine.tsx`,
`ConversationMessageGrouped.tsx`, `SettingsPanel.tsx`, and `en.json`. Covered by
`scripts/regressions/chat/message-controls-position.regression.mjs`.

### Files can be attached to a sent message

A paperclip in the message action row appends files to a user or assistant message that is already
sent: both rows in `ChatMessage.tsx`, and `ConversationMessageActions` in Conversation mode. It
follows the composer's rules (20 MB per file, the same type filter and accept list, images resized
by `prepareImageAttachment`). Those rules lived as identical copies in `ChatInput.tsx` and
`ConversationInput.tsx`; all three now import them from `lib/chat-attachment-files.ts`.
Optimistic and streaming placeholders have no server row and do not show the button.

`POST /chats/:chatId/messages/:messageId/attachments` appends to the active swipe through
`appendSwipeAttachment` and `appendMessageAttachmentForActiveSwipe`, the path illustrations use;
each append re-reads the row inside the patch queue. The route accepts only `data:` URLs.

Removal is `DELETE /chats/:chatId/messages/:messageId/attachments/:key`, where the key is the
shared `messageAttachmentKey` (FNV-1a of the attachment's type and content). In the same queue,
`removeActiveSwipeAttachment` drops the first match from the active swipe and the message mirror,
and a key with no match changes nothing. The remove buttons in `ChatMessage.tsx`,
`ConversationMessage.tsx` and Professor Mari's `mari/use-mari-message-actions.ts` all call it. Upstream PATCHed the
client's copy of the array to `/extra`, which dropped any attachment saved after the client last
read the message; Professor Mari's copy also left out every attachment without a `data:` URL.

Both routes return 409 while the chat is generating, because generation writes back the
attachment lists it read when it started (image caption caching, and
`resolveUserRegenerationPersistentAttachments` for a user-message regeneration).

Native image and PDF inputs travel only on user turns, in real generation and in the dry run.
OpenAI Chat Completions accepts only text and refusal parts on an assistant message, so an image
there would fail every later request. Assistant and narrator turns instead end with
`[Attached: a.png, doc.pdf]` from `describeAttachmentsForNonUserTurn`, naming every image and PDF
in role-neutral words since narrator turns go out as system messages. It replaces upstream's
inline `[Sent a photo: name]`, which named only the first image on assistant turns. Captions and
readable text files still reach the model as text. This also applies to assistant images saved
before the change, which compatible backends used to receive natively. Upstream's dry run had no
photo note at all.

Patches to upstream files: `chats.routes.ts`, `chats.storage.ts`, `generate.routes.ts`,
`generate/dry-run-route.ts`, `generate/generate-route-utils.ts`, `prompt-attachments.ts`,
`ChatMessage.tsx`, `ConversationMessage.tsx`, `ConversationMessageActions.tsx`,
`mari/use-mari-message-actions.ts`, `ChatInput.tsx`, `ConversationInput.tsx`, `use-chats.ts`,
`packages/shared/src/index.ts`, and `en.json` (5 keys). Covered by
`scripts/regressions/chat/message-attachments.regression.ts`, which also reads the Anthropic request
bodies from both `/generate` and `/generate/dryRun` and fails on either route when its user-turn
gate is removed. `e2e/message-attachment-remove.e2e.ts` removes a file in Conversation and
Roleplay after the server saved another one the page has not fetched.

### One button layout for every chat, and Apply to all chats

Upstream saves each chat's window and button layout in `chat.metadata.windowLayout`, so every
chat arranged by hand looks different. Settings > Appearance > "Share one layout across chats"
(`sharedChatWindowLayout` in `ui.store.ts`, off by default, synced like the other display
settings) makes every chat of a mode load and save one layout instead, kept in the app setting
`chat-window-shared-<mode>`. Each chat's own layout is left as it was and returns when the setting
is off; turning it on starts from the open chat's arrangement. Multiplayer chats keep their own.
The shared layout is read once per session (`staleTime: Infinity`), so another tab's changes show
after a reload; a refetch racing a save could otherwise restore the older layout.

A Layers button beside the star in the Chat Settings header copies the current arrangement into
every existing chat of that mode after a confirmation. `POST /chats/window-layout/apply` writes it
in one pass without touching `updatedAt`, skipping Professor Mari's chats and multiplayer chats.

Patches to upstream files: `hooks/use-chat-window-layout.ts` (the save target is a chat or a shared
mode), `ChatWindowFavoriteButton.tsx` (`ChatWindowApplyAllButton`), `ChatSettingsDrawer.tsx`,
`SettingsPanel.tsx`, `lib/settings-registry.ts`, `ui.store.ts`, `en.json` (9 keys),
`chats.routes.ts`, `app-settings.routes.ts` (the three keys and their validation), and
`packages/shared/src/utils/chat-window-defaults.ts` (`getChatWindowSharedLayoutSettingsKey`,
`isChatWindowLayoutShape` split out of `parseChatWindowDefault`). Covered by
`scripts/regressions/chat/chat-window-shared-layout.regression.ts` and
`e2e/chat-window-shared-layout.e2e.ts`; `e2e/chat-settings-window.e2e.ts` lists the new header
button in its two expected control orders.

### Sandbox instance on scrubbed data

`pnpm sandbox` runs a second copy of the app from source on a scrubbed clone of the data, for
browser-driven testing that must neither touch the real install nor show private chats.

`scripts/make-sandbox-data.mjs` (`pnpm sandbox:data --from <copy>`) builds the clone. Tables, ids,
row counts, settings and text lengths survive; words in free text become same-length pseudo-words,
names and lorebook keys map consistently, ids and slugs map by letter run, and shard files are
renamed to match their mapped keys. Secrets, encrypted values, remote URLs and embeddings are
blanked, images become same-size placeholders, and other media is left out. A word the app's own
source spells is treated as structure, so modes and model ids keep working. A bare file name maps the
way the file it names was renamed.

Scrubbed instructions would prompt in pseudo-words, so the clone gets working defaults: every
`promptTemplate` is emptied, which makes each agent run its package default
(`config.promptTemplate || getDefaultPromptForAgent(config)`), and every chat uses Marinara's
Universal Preset, which is also made the default. That preset is found by its system key, and the
server's seed restores its stock text on boot. `--defaults-only` applies the same to an existing
sandbox in place, keeping connections and settings made in it since; it takes only a marked folder
clear of the real install, with its server stopped. The run prints counts only. It samples the source's free text and every name, looks for them in the output, and exits 1
without writing the `.sandbox-data.json` marker when a rule copied source text through.

`scripts/run-sandbox.mjs` starts only a marked folder that lies clear of the real install's data
and storage folders, and exports `MARINARA_ENV_FILE`, `DATA_DIR` and `FILE_STORAGE_DIR` together.
The repo `.env` can set `FILE_STORAGE_DIR`, which `getFileStorageDir()` reads before `DATA_DIR`, so
a server started with only `PORT` and `DATA_DIR` overridden opens the real storage and the
running-copy takeover stops the live server. The launcher runs the server without a file watcher: a
watcher outlives a killed launcher and restarts its server with the environment it was born with,
and one watching a data folder outside `packages/server/data` restarts on every runtime file the
server writes there. `--stop` shuts the server down through `/api/admin/shutdown`, with the pid
from the sandbox's writer lease.

`scripts/sandbox-paths.mjs` holds the default locations (beside the checkout), the marker name and
the overlap checks both scripts use. The scrubber's `--force` deletes only a folder that carries
the marker. `scripts/regressions/tooling/sandbox-launcher.regression.mjs` pins the refusals and the
exported environment, mutation-verified against dropping the storage export.
`.claude/skills/marinara-sandbox/SKILL.md` has the procedure, and the validation skill's
boot-diagnosis recipe now sets all three variables.

Patches `package.json` (two scripts, `sandbox` and `sandbox:data`); everything else is new files.

### Validation skill

`.claude/skills/marinara-validation/SKILL.md` records how to validate a change here: which lane
covers which kind of change, how to run the Playwright smoke suite so it completes, which e2e
specs already fail on a clean tree, and the traps that produce a green result that is wrong
(piping a run to `tail` reports the pipe's exit code, `pnpm smoke:ui -- --grep` silently runs the
whole suite under pnpm 11, `packages/shared/dist` is rebuilt from clean source by a stash
round-trip, CRLF-vs-LF on scripted edits, and the `localeCompare` sort the locale guard enforces).

Fork-only: upstream has no `.claude/` skills. Nothing here changes product behavior.

### pnpm store location

`pnpm-workspace.yaml` is upstream's pnpm 12 configuration minus `storeDir: .pnpm-store`, so installs
use the shared content store at the drive root instead of one inside the checkout. Patches an
upstream file; take upstream's side of every other change to it.

### Regression lane registration

`pnpm regression:prompt` appends `scripts/regressions/prompt/author-note-presets.regression.ts` via the
runner's `--filter`. Upstream replaced the per-script `regression:*` aliases with
`scripts/run-regressions.mjs`, which discovers `scripts/regressions/**/*.regression.{ts,mjs,js}`
recursively on a 30-second-per-file budget, so plain `pnpm regression` picks the script up with no
registration at all; only the focused prompt lane needs the explicit filter.

`scripts/run-regressions.mjs` prefixes each result line with `[n/total]`, counting finished files,
since a full run is 1000+ files with no other progress indicator. Files run in upstream's worker
pool, so START and per-file output lines keep the bare `[path]` prefix. Patches an upstream file.

`pnpm check` keeps the fork's `dev-ports:check` guard ahead of upstream's `format:check`. Patches
`package.json`, which upstream edits constantly; re-check both after every sync.

### Local dev environment

`.env` is untracked, so these settings are local rather than part of fork history. Recorded here because the dev loop depends on them.

- `PORT=7870` and `VITE_PORT=7871` stay clear of other local dev servers.
- `CORS_ORIGINS` includes the Vite origin, because the dev proxy rewrites `Host` but not `Origin`, so the server's same-origin shortcut does not apply.
- Node runs under nvm-windows, which symlinks the Program Files `nodejs` directory at the
  selected version.
  Active: 24.19.0, the LTS line CI uses (`.github/workflows/*.yml` set `node-version: 24`).
  `engines` wants `>=24 <27`; the repo's `.nvmrc` says `25`, which is an EOL line nvm no longer
  lists — treat `.nvmrc` as stale, not as the target.
  A fresh `nvm install` arrives with npm but no pnpm, so `pnpm` is `command not found` until
  `corepack enable pnpm` runs once per installed Node version. pnpm then resolves through
  corepack and honors `packageManager` in the root `package.json`, so the version is the repo's
  pin rather than whatever was installed globally. Set `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` for
  non-interactive runs, or corepack's first-use prompt hangs the shell.
- `core.autocrlf=false` **and** `core.eol=lf`. Upstream added `format:check` to `pnpm check`
  (`chore/5181-prettier-check`); Prettier defaults to `endOfLine: "lf"`, so a CRLF working tree
  flags every file — 1297 of them, which reads as catastrophic and is purely line endings.
  Setting `core.autocrlf=false` alone is not enough: `core.eol` defaults to `native`, which is
  CRLF on Windows, and `.gitattributes` marks the repo `* text=auto`. Both settings are needed.
  `*.bat text eol=crlf` keeps the launchers CRLF regardless. Re-materialize an existing checkout
  with `git rm --cached -r .` then `git reset --hard` on a clean tree.
- `AUTO_OPEN_BROWSER=false` stops both the launchers and the Vite dev server from opening a tab. The Vite half only works because of the port-resolution patch above — upstream's `vite.config.ts` never reads the repo `.env`, so this setting would otherwise be ignored by `pnpm dev`.
