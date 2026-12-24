<!-- Last audited: 2026-12-12 -->
# Agent Instructions

Domestique is a TypeScript MCP server integrating Intervals.icu, Whoop, TrainerRoad, and Garmin Connect, served by a Next.js (App Router) app. README.md holds the environment variable reference and the public tool list.

## Development

Run commands inside the dev container:

```bash
docker compose up                                       # start dev (port 3000, hot reload of src/)
docker compose exec domestique npm run typecheck
docker compose logs domestique -f
```

For commands on the host, run `nvm use` first (version in `.nvmrc`).

**On Claude Code Web**, Docker isn't available — run `npm install`, `npm test`, `npm run typecheck`, `npm run build` directly.

## Testing

```bash
nvm use && npm test                                     # all tests
nvm use && npx vitest run tests/path/to/file.test.ts    # one file
```

Tests run on the host (or the test Docker target), not in the dev container: it mounts only `src/`, `tsconfig.json` and `next.config.ts`, not `tests/`.

Test files share worker processes (`vmForks`). Change env vars with `vi.stubEnv`, or undo them with `restoreEnv` (`tests/helpers/env.ts`); never assign to `process.env` itself.

## Common Tasks

### Adding a tool

1. Implement in `src/tools/{current,historical,planning,settings,coach}.ts` (`settings.ts` holds the sign-in-only routine and TrainerRoad tools; `coach.ts` the ones that write as the coach)
2. Define the response shape as a Zod schema in `src/schemas/index.ts` and pass it as `outputSchema` when registering
3. Register in `src/tools/index.ts` (`registerTools`)
4. Add any new API methods to the relevant `src/clients/*.ts`
5. Cover the tool, new client methods, and any new clients with tests
6. Update tool descriptions, field descriptions, and add a one-sentence entry to README.md (no implementation details, no exhaustive field lists)

### Adding an API client

1. Create the client in `src/clients/`
2. Wire up config in `src/auth/middleware.ts` `getConfig()`
3. Add to `ToolRegistry` constructor in `src/tools/index.ts`

## Code Style

- Named exports only, except Next.js `page.tsx`/`layout.tsx`, which must default-export.
- Never call `console.*` in `src/` (except `src/utils/logger.ts` and operator scripts in `src/scripts/`). Use `logInfo` / `logWarn` / `logError` / `logDebug` from `src/utils/logger.ts`, plus `logApiCall(source, path, method?)` for outbound API calls and `logToolCall(name)` for MCP tool entry.
- Every log line is `[scope] message`; pass the service/module as the scope (e.g. `Whoop`, `Intervals`, `CurrentTools`), not in the message — the helper adds the bracket.
- `logError` always reports to Bugsnag, so use it only for genuine failures. For best-effort degradations whose API error was already reported at the client layer (`logApiError`), use `logWarn` to avoid double-reporting. `logDebug` only emits with `LOG_LEVEL=debug`: use it for high-volume churn (token refresh, lock dance).

## MCP Compatibility

- **No MCP resources or elicitations, except MCP Apps views.** ChatGPT doesn't support general resources; neither client supports elicitations. Don't suggest either. The one exception is the `ui://` view resources in `src/tools/views.ts`, which hosts read to render MCP Apps (see `.claude/rules/views.md`). Before adding any other non-tool MCP feature, check https://modelcontextprotocol.io/clients.md.
- **The MCP endpoint is stateless** (2026-07-28 spec: no sessions, no `initialize` handshake). `createMcpHandler` in `src/http/app.ts` builds a fresh `McpServer` per request; each athlete's `ToolRegistry` is cached across requests (`src/users/registry-cache.ts`). 2025-11-25 clients are served by the same handler via the SDK's stateless legacy fallback.

## Project-specific gotchas

- **Two modes, never mixed.** `INTERVALS_CLIENT_ID` switches the server from **single-user mode** (the owner alone: `MCP_AUTH_TOKEN` on `/mcp`, `INTERVALS_API_KEY`, `TRAINERROAD_CALENDAR_URL`, `WORKOUT_ANALYSIS_ROUTINE_*`, Whoop via `npm run whoop:auth`, no database or web pages) to **sign-in mode** (every athlete signs in with Intervals.icu OAuth through Better Auth, which is also the MCP OAuth server; settings live in SQLite). `getConfig()` returns exactly one of `auth` and `single`, and `createApp` builds one `Mode` (`signInMode` / `singleUserMode` in `src/http/app.ts`); the rest of the app is shared. Sign-in mode must never read the single-user variables, and single-user mode has no fallbacks to sign-in pieces; `whoop:auth` refuses to run in sign-in mode. Keep both covered: `tests/http/single-user.test.ts` and the sign-in suites.
- **HTTP layout.** Route files in `src/app/**/route.ts` are one-line delegates to the handlers in `src/http/app.ts` (`createApp`/`getApp`), which hold all the behavior and are what the tests exercise (`tests/helpers/app-fetch.ts`). Keep logic out of `src/app/`. `getApp()` is a `globalThis` singleton, so every route bundle shares one registry and queue. Startup runs from `src/instrumentation.ts` → `src/http/startup.ts`. Don't put files in `src/pages/`: Next.js treats that folder as Pages Router routes.
- **Database.** After changing `src/db/schema.ts` or Better Auth plugins, run `npm run db:generate` and commit the generated `src/db/auth-schema.ts` and migration. Migrations run at startup.
- **Redis keys are per athlete.** Per-athlete keys (e.g. `whoopTokenKeys`, `markersKey`) take a scope from `redisScope(principal)`, which is undefined for the owner so their original un-namespaced keys keep working; never add a per-athlete Redis key without a scope. Routine keys (`routine:last:<id>`, `routine:fired:<id>:…`) are the exception: the UUID belongs to one athlete already.
- **The coach writes from its own account.** `CoachTools` (`src/tools/coach.ts`) holds a second `IntervalsClient` with `INTERVALS_COACH_API_KEY`, for the owner only. Use it only for what the coach itself writes, read with the athlete's client, and never fall back to the athlete's credentials when it's refused: the text would pass as their words. Authorship comes from `created_by_id`, not the `domestique` tag, which is only there for people. API behavior: `docs/intervals-icu-coach-account.md`.
- **Next imports under NodeNext.** Import Next subpaths with `.js` (`next/navigation.js`, `next/headers.js`), except `next/font/google`, which Next only transforms by that exact specifier (types in `src/types/next-font.d.ts`).
- **Routine tools never take or return a trigger URL or token** (Claude can't see them, and they'd pass through the chat). `create_routine` saves a draft and links to `/settings/tasks/<id>`, where the athlete pastes them.
- **Private npm tokens.** `WEBAWESOME_NPM_TOKEN` and `FONTAWESOME_NPM_AUTH_TOKEN` come from the environment (`.npmrc`); never write a token into a file.
- **Workout prompts are read at runtime.** `src/utils/workout-generator.ts` loads the prompts in `src/prompts/`, so `next.config.ts` traces that folder (`outputFileTracingIncludes`); a new prompt file elsewhere won't ship in the standalone build.
- Web UI, webhook/routine, and tool-output rules live in `.claude/rules/` and load when you touch those files.
