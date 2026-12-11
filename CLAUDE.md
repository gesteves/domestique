# Agent Instructions

Domestique is a TypeScript MCP server integrating Intervals.icu, Whoop, and TrainerRoad, served by a Next.js (App Router) app. See @README.md for the project overview, feature list, and full environment variable reference.

## Development

Run commands inside the dev container:

```bash
docker compose up                                       # start dev (port 3000, hot reload of src/)
docker compose exec domestique npm run typecheck
docker compose logs domestique -f
```

For commands on the host, run `nvm use` first (version in @.nvmrc).

**On Claude Code Web**, Docker isn't available — run `npm install`, `npm test`, `npm run typecheck`, `npm run build` directly.

## Testing

```bash
nvm use && npm test
```

Tests run on the host (or the test Docker target), **not** in the dev container — the dev container only mounts `src/` and `tsconfig.json`, not `tests/`. Always add tests for new functionality.

## Common Tasks

### Adding a tool

1. Implement in `src/tools/{current,historical,planning}.ts`
2. Define the response shape as a Zod schema in `src/schemas/index.ts` and pass it as `outputSchema` when registering
3. Register in `src/tools/index.ts` (`registerTools`)
4. Add any new API methods to the relevant `src/clients/*.ts`
5. Cover the tool, new client methods, and any new clients with tests
6. Update tool descriptions, field descriptions, and add a one-sentence entry to @README.md (no implementation details, no exhaustive field lists)

### Adding an API client

1. Create the client in `src/clients/`
2. Wire up config in `src/auth/middleware.ts` `getConfig()`
3. Add to `ToolRegistry` constructor in `src/tools/index.ts`

## Code Style

- TypeScript strict mode, async/await, named exports only (no default exports)
- JSDoc on public APIs

### Logging

- Never call `console.*` directly in `src/` (except inside `src/utils/logger.ts` and operator scripts in `src/scripts/`). Use the helpers from `src/utils/logger.ts`: `logInfo` / `logWarn` / `logError` / `logDebug`, plus `logApiCall(source, path, method?)` for outbound API calls and `logToolCall(name)` for MCP tool entry.
- Every line is `[scope] message`; pass the service/module as the scope (e.g. `Whoop`, `Intervals`, `TrainerRoad`, `CurrentTools`). Don't put the scope in the message — the helper adds the bracket.
- `logError` always emits and reports to Bugsnag (synthesizes an Error if none is passed). Use it only for genuine failures. For best-effort degradations whose underlying API error was already reported at the client layer (`logApiError`), use `logWarn` to avoid double-reporting. `logDebug` is suppressed unless `LOG_LEVEL=debug` — use it for high-volume internal churn (token refresh, lock dance).

### Unit conventions

Tool responses use **unit-in-value** strings.

- Emit `weight: "75.9 kg"`, `max_hr: "165 bpm"`, `recovery_score: "82%"` — **not** `weight_kg: 75.9` or `max_hr: 165`. Field names describe the metric, not the unit.
- Use the helpers in `src/utils/format-units.ts`: `formatPower`, `formatHR`, `formatWeight`, `formatHeight`, `formatStride`, `formatPercent`, `formatTemperature`, `formatLength`, `formatEnergy`, `formatEnergyKJ`, `formatCadence`, `formatMass`, `formatHRV`, `formatVO2max`, `formatBP`, plus `withUnit` for one-offs. `formatStride` for stride length, `formatHeight` only for athlete stature, `formatLength` for elevation/altitude.
- Field descriptions in `.describe()` must **not** name units. Describe the metric (`'Average heart rate'`), not the unit. Formatters consult athlete prefs via `runWithUnitPreferences` in `src/utils/unit-context.ts`, so values change per user — unit-named descriptions go stale.
- Bare numerics only for unitless scores (TSS, CTL/ATL/TSB, IF, RPE, 1–4 wellness scales) and counts (`activities`, `lengths`, `steps`).
- **Exception: streams.** Per-sample arrays (`get_activity_streams`) can't be unit-in-value strings. Each channel is `{ name, unit, values: number[] }`, with values converted to the athlete's units and the unit stated once in `unit`. Gaps are `null` and keep their position: `removeNullFields` leaves nulls inside numeric arrays. Helpers live in `src/utils/streams.ts`.

## MCP Compatibility

- **`outputSchema` required for every tool.** Define the shape in `src/schemas/index.ts`. Handlers return a JSON object — wrap arrays at the registration site, e.g. `{ strain: await this.currentTools.getStrainHistory(args) }`. The return becomes `structuredContent`; it's also serialized into `content` for older clients. Field descriptions live in `.describe()` and ship via `tools/list`, not in every response.
- **Nulls are stripped before output validation.** `buildToolResponse` removes every `null`, so an output field that can be null must be `.nullable().optional()` (or just `.optional()`), never `.nullable()` alone — otherwise the SDK rejects the response. `tests/tools/output-schema-conformance.test.ts` enforces this.
- **No underscore-prefixed property names in `outputSchema`.** MCP Inspector treats `_*` as protocol-private and strips them, then flags the value as an unexpected additional property. Use plain names. `_meta` is reserved for genuine out-of-band metadata.
- **No MCP resources or elicitations.** ChatGPT doesn't support resources; neither client supports elicitations. Don't suggest either. Before adding any non-tool MCP feature, check https://modelcontextprotocol.io/clients.md.

## Project-specific gotchas

- **Two modes, never mixed.** `INTERVALS_CLIENT_ID` switches the server from **single-user mode** (the owner alone: `MCP_AUTH_TOKEN` on `/mcp`, `INTERVALS_API_KEY`, `TRAINERROAD_CALENDAR_URL`, `WORKOUT_ANALYSIS_ROUTINE_*`, Whoop via `npm run whoop:auth`, no database or web pages) to **sign-in mode** (below). `getConfig()` returns exactly one of `auth` and `single`, and `createApp` builds one `Mode` (`signInMode` / `singleUserMode` in `src/http/app.ts`) that authenticates `/mcp` and configures each athlete's tools; the rest of the app is shared. Sign-in mode must never read the single-user variables, and single-user mode has no fallbacks to sign-in pieces. Keep both covered: `tests/http/single-user.test.ts` and the sign-in suites.
- **Whoop OAuth.** Single-user mode: `docker compose exec domestique npm run whoop:auth` (redirect `/callback`, served only in that mode). Sign-in mode: each athlete links Whoop on `/settings` (`src/http/whoop-connect.ts`, `/api/connect/whoop/*`), and `whoop:auth` refuses to run. Tokens are stored in Redis and refreshed automatically.
- **HTTP layout.** Route files in `src/app/**/route.ts` are one-line delegates to the web-standard handlers in `src/http/app.ts` (`createApp`/`getApp`), which hold all the behavior and are what the tests exercise (`tests/helpers/app-fetch.ts` routes like Next.js). Keep logic out of `src/app/`. `getApp()` is a `globalThis` singleton, so every route bundle shares one registry and queue. Startup (env validation, Bugsnag, the queue sweeps) runs from `src/instrumentation.ts` → `src/http/startup.ts`. Don't put files in `src/pages/`: Next.js treats that folder as Pages Router routes.
- **Builds.** `next build` produces `.next/standalone` (run as `node server.js` in the image); `tsconfig.scripts.json` compiles only the operator scripts in `src/scripts/` to `dist/`. `npm run typecheck` uses `tsconfig.json` (no emit).
- **The MCP endpoint is stateless** (2026-07-28 spec: no sessions, no `initialize` handshake). `createMcpHandler` in `src/http/app.ts` builds a fresh `McpServer` per request; each athlete's `ToolRegistry` (and its clients and caches) is built on first use and cached across requests (`src/users/registry-cache.ts`). 2025-11-25 clients are served by the same handler via the SDK's stateless legacy fallback.
- **TrainerRoad annotation categorization.** With `ANTHROPIC_API_KEY` set, `src/utils/annotation-categorizer.ts` classifies TR annotations into Sick/Injured/Holiday/Note via Claude Haiku 4.5 (override with `ANTHROPIC_CLASSIFIER_MODEL`), cached in Redis by content hash. `mergeAnnotations` (`src/utils/annotation-utils.ts`) dedupes TR vs. Intervals.icu.
- **Race sources are split by sport.** Single-discipline races come from Intervals.icu (`IntervalsClient.getRaces`, `category=RACE_A,RACE_B,RACE_C` — priority is native). Triathlons come from TrainerRoad; `src/utils/race-priority-classifier.ts` extracts A/B/C from the umbrella description via Haiku and returns `null` rather than guessing. `mergeRaces` (`src/utils/race-utils.ts`) merges by `name + sport + date`; ICU wins non-tri collisions, TR wins for `sport: 'Triathlon'`.
- **Sign-in mode (`INTERVALS_CLIENT_ID` set).** Every athlete, the owner included, signs in with Intervals.icu; there's no other way in. Better Auth (`src/auth/better-auth.ts`) signs athletes in with Intervals.icu OAuth (`genericOAuth`, callback `/api/auth/callback/intervals`) and is the MCP OAuth authorization server (`oauthProvider` with DCR + `cimd`, issuer `/api/auth`, audience `${BETTER_AUTH_URL}/mcp`). Data lives in SQLite via Drizzle + `@libsql/client` (`src/db/`); migrations run at startup from `app.ready()`. After changing `src/db/schema.ts` or Better Auth plugins, run `npm run db:generate` and commit the generated `auth-schema.ts` and migration. `src/users/directory.ts` maps users/athletes to a `Principal` (key `owner` for the owner, else the user ID) and enforces the invite allowlist on every `/mcp` request; `ToolRegistry`s are cached per principal (`src/users/registry-cache.ts`). The owner (`INTERVALS_ATHLETE_ID`) has no principal until they sign in; `/mcp` takes only access tokens Domestique issued, and no setting falls back to the environment. Per-athlete settings (`src/users/settings.ts`: the TrainerRoad feed, encrypted with `BETTER_AUTH_SECRET`), Claude Code routines (`src/users/routines.ts`, the `routine` table, tokens encrypted the same way; "tasks" in the UI, up to 10 each) and Whoop links (`src/http/whoop-connect.ts`, `/api/connect/whoop/*`) live in the database. **Redis keys are per athlete:** Whoop tokens (`whoopTokenKeys`), and TrainerRoad phase markers (`markersKey`) take a scope from `redisScope(principal)`, which is undefined for the owner so their original un-namespaced keys keep working; never add a per-athlete Redis key without a scope. The exception is keys of a routine (`routine:last:<id>`, `routine:fired:<id>:…`): its UUID belongs to one athlete already. Pages are server components in `src/app/` with client pieces in `src/components/` (shared building blocks and theme classes in `components/ui.tsx`; colors and the Archivo font are `@theme` tokens in `globals.css`) and server-side helpers/actions in `src/web/` (Tailwind v4). `/settings` also lists the athlete's connected MCP apps (`src/users/connected-apps.ts`, from Better Auth's consent records). Under NodeNext, import Next subpaths with `.js` (`next/navigation.js`, `next/headers.js`); the exception is `next/font/google`, which Next only transforms by that exact specifier (types in `src/types/next-font.d.ts`). Copy on the pages is plain and short: sentence case, verbs on buttons, the same verb for the same action everywhere (Connect / Disconnect for services, Add / Edit / Delete for tasks), and errors that say what to do next.
- **Whoop webhook (`POST /webhooks/whoop`).** The handler reads the raw body itself (`req.arrayBuffer()`), because the HMAC covers the exact bytes; never parse it as JSON first. It maps the payload's `user_id` to a principal (sign-in mode: through the athletes' Whoop links, the owner's too; single-user mode: the owner, if it's the Whoop account `whoop:auth` linked) and acknowledges events for anyone else without doing anything. Handlers per event type live in the map built in `src/http/app.ts`; they get the principal key and must only enqueue, since Whoop wants a 2xx in about a second. Both queues sit on `src/webhooks/redis-retry-queue.ts` (sorted set + Lua lease, so restarts and multiple machines are safe). Queuing a member that's already pending makes it due now; queuing one mid-attempt runs it once more afterwards, since the attempt may have read the data before the change (Whoop's created-then-scored `workout.updated` pair). **Whoop sync:** every event goes to `src/webhooks/whoop-sync-queue.ts`, which writes the custom fields `WhoopStrain`, `WhoopSleepPerformance`, `WhoopRecovery` (wellness) and `WhoopWorkoutStrain` (activity) to that athlete's Intervals.icu (`whoop-intervals-sync.ts`), skipping fields the athlete hasn't created. Their definitions live in `src/webhooks/whoop-fields.ts`; `/settings` shows which are missing and creates them (`src/web/whoop-fields.ts`), which needs the `SETTINGS:WRITE` scope (`INTERVALS_SCOPES`): athletes who signed in before it was added get a 403 and are offered Reconnect. **Routines** (`src/webhooks/routine-queue.ts`): each routine has a trigger (`activity_uploaded`, `whoop_recovery`, `whoop_sleep`) and fires with a fixed message per trigger (`routine-messages.ts`: one sentence, then JSON). In sign-in mode, with `INTERVALS_WEBHOOK_SECRET` set, `POST /webhooks/intervals` (verified by the `secret` in the body) enqueues `ACTIVITY_UPLOADED` for athletes with an upload routine as `icu:<principal key>:<activity id>`. The sweep drops Strava imports (their data isn't in the API) and activities that aren't that athlete's own (`getOwnActivitySummary`), and for an athlete with Whoop waits up to an hour for Whoop to score the workout, so the routines see its strain; Whoop's `workout.updated` nudges that athlete's waiting activities (`nudgeAthlete`). Then it fires each upload routine whose sports include the activity's. Whoop's `recovery.updated` and `sleep.updated` enqueue `whoop:<principal key>:<recovery|sleep>:<sleep id>` for athletes with such a routine, fired once the sleep (and recovery) is scored, for the local date the sleep ended; naps are dropped. `routine:fired:<routine id>:<activity id or date>` makes each run once-only; one routine's failure retries only that routine, and a refusal doesn't stop the others. Each outcome is recorded for `/settings` (`routine-last-run.ts`, `routine:last:<routine id>`). **Run now** on `/settings` (`src/web/routine-run.ts`) fires a routine for an activity ID, the latest activity, or the latest scored sleep, skipping the once-only marker and recording nothing, so athletes can try out changes. The queue's Redis prefix is still `workout_analysis`, so entries pending across the rename survive. `APP_SCOPE_CHANGED` drops the athlete's cached tools; `/settings` checks their Intervals.icu access live and offers Reconnect (signing in again renews the token). In single-user mode (no OAuth app, so no Intervals.icu webhooks), Whoop's `workout.updated` enqueues the owner's bare Whoop workout ID, matched to an Intervals.icu activity once scored; a bare ID left in sign-in mode is dropped. That env routine is the one routine with no ID: `workout_analysis:fired:<icu id>` makes it once-only, since Whoop sends `workout.updated` several times per workout and any webhook can arrive more than once, and its runs aren't recorded (there's no page). Activity descriptions are written by another app, not Domestique: don't add description writes here.
- **`create_workout` / `update_workout` convert structure server-side.** Tools take a plain-language `structure` field; `src/utils/workout-generator.ts` calls Claude (Sonnet by default, override with `ANTHROPIC_WORKOUT_MODEL`) using the sport-specific system prompts in `src/prompts/` to emit Intervals.icu workout-doc syntax. Swimming bypasses the LLM and stores `structure` verbatim because Intervals.icu has no structured swim syntax. `ANTHROPIC_API_KEY` is therefore required for these tools on cycling and running. The prompts are read from disk at runtime, so `next.config.ts` adds `src/prompts/` to the standalone trace (`outputFileTracingIncludes`).
