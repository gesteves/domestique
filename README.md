# Domestique

A TypeScript MCP (Model Context Protocol) server that integrates with [Intervals.icu](https://intervals.icu), [Whoop](https://www.whoop.com) and [TrainerRoad](https://www.trainerroad.com) to provide unified access to fitness data across all activities and sports.

## Features

- Completed workouts from Intervals.icu with matched Whoop strain
- Recovery, HRV, sleep, and strain from Whoop
- Planned workouts from TrainerRoad and Intervals.icu
- Sync TrainerRoad running workouts to Intervals.icu (for Zwift/Garmin)
- Fitness trends (CTL/ATL/TSB) and detailed workout analysis with intervals, notes, and weather
- Heat strain and heat adaptation score from a [CORE Body Temperature](https://corebodytemp.com/) sensor
- Weather, AQI, and pollen forecasts up to 9 days out for Intervals.icu weather locations or any geocoded place
- Starts a Claude Code workout analysis routine once for each new swim, ride, or run, from Intervals.icu or Whoop webhooks
- Copies Whoop strain, sleep performance, and recovery into Intervals.icu custom fields, from Whoop webhooks
- Sign in with Intervals.icu, so a few invited athletes can connect their own accounts through OAuth

**Note:** Workouts imported from Strava can't be analyzed due to API restrictions. Sync them from Zwift, Garmin Connect, Dropbox, etc. instead.

## Available Tools

### Today's Data
- `get_todays_summary` - Full snapshot of today, grouped into overview (training phase, race, calendar annotations, workout totals), readiness (recovery, sleep, HRV, wellness), load (CTL/ATL/TSB, strain), workouts, and a compact weather forecast, noting any data that's missing and why.
- `get_todays_activities` - Today's completed and planned workouts with full per-workout detail, plus race and calendar annotations (sick/injured/holiday/notes).

### Profile & Settings
- `get_athlete_profile` - Athlete profile, unit preferences, age, location, seasons, gear, custom wellness fields, and Whoop body measurements.
- `get_sports_settings` - FTP, zones, and thresholds per sport.

### Historical/Trends
- `get_strain_history` - Whoop strain, steps, and activities over a date range.
- `get_activity_history` - Past completed workouts with matched Whoop strain and calendar annotations.
- `get_recovery_trends` - HRV, sleep, and recovery patterns over time.
- `get_wellness_trends` - Daily Intervals.icu wellness metrics, including custom fields, over a date range, with averages and spread.
- `get_activity_totals` - Aggregated totals over a date range: duration, distance, training load, zone distributions by sport, and wellness averages, optionally by week, month or year.
- `get_period_review` - Review of a week, month or year: totals, fitness change, races and phases, comparisons with the previous period and a year earlier, and (for a week) planned vs. completed workouts by day.

### Planning
- `get_upcoming_activities` - Planned workouts (TrainerRoad + Intervals.icu) and races for a future date range, plus calendar annotations, weekly targets, and the forecast for planned days.

### Workout Management
- `create_workout` - Create a structured cycling/running/swimming workout from a plain-language description.
- `update_workout` - Update a Domestique-created workout.
- `delete_workout` - Delete a Domestique-created workout.
- `sync_trainerroad_runs` - Sync running workouts from TrainerRoad to Intervals.icu, detecting changes and orphans.
- `set_workout_intervals` - Set intervals on a completed activity.
- `update_activity` - Update a completed activity's name, description, RPE, feel, carbs, flags, gear, tags, and custom fields.
- `add_activity_comment` - Add a comment to a completed activity.
- `log_activity` - Log a completed workout that wasn't recorded, such as a gym session.
- `log_wellness` - Log how you feel, sleep, nutrition, comments, custom wellness fields, or a CORE heat adaptation score for today or the past week, without overwriting device data.

### Calendar Events
- `create_calendar_event` - Add a sick, injured, holiday, note, season start, weekly target, or race entry to the Intervals.icu calendar.
- `update_calendar_event` - Update a Domestique-created calendar entry.
- `delete_calendar_event` - Delete a Domestique-created calendar entry.

### Analysis
- `get_training_load_trends` - CTL, ATL, TSB, ramp rate, ACWR, and estimated FTP by sport over time, daily or weekly, projected forward from planned workouts.
- `get_workout_details` - All details for one workout: intervals, notes, weather, zones, and matched Whoop strain, plus stats for any section of it and power vs. heart rate.
- `get_activity_streams` - Recorded second-by-second data (power, heart rate, cadence, speed, altitude, GPS, and more) for all or part of a workout.

### Performance Curves
- `get_power_curve` - Best watts at various durations with W/kg, estimated FTP, the Intervals.icu CP/W' model fit, and period or season comparison.
- `get_pace_curve` - Best running/swimming times at key distances, with the critical speed model fit.
- `get_hr_curve` - Max sustained HR at various durations.

### Weather

- `get_weather_forecast` - Forecast for a date and optional location, with AQI and pollen.

## Setup

### Prerequisites

- Node.js 22+
- Intervals.icu account with API key
- Whoop account with OAuth credentials
- TrainerRoad account with calendar feed URL

In the URLs below, `{HOST}` is the server's public hostname: your custom domain (see "Custom domain" under Deployment), or `{FLY_APP_NAME}.fly.dev`.

### Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Required variables (the server refuses to start without them):
- `MCP_AUTH_TOKEN` - Secret token for MCP authentication. You can quickly generate one with:

```bash
openssl rand -hex 32
```

- `INTERVALS_API_KEY` and `INTERVALS_ATHLETE_ID` - see "For Intervals.icu integration" below.

Optional:
- `LOG_LEVEL` - `debug`, `info` (default), `warn`, or `error`. `debug` adds verbose internals such as Whoop token rotation.
- `MCP_ALLOWED_ORIGINS` - Comma-separated hostnames allowed in the `Origin` header on `/mcp`, beyond localhost. Requests without an `Origin` (e.g. Claude and ChatGPT connectors) are always allowed; requests from any other origin get a 403.

For Intervals.icu integration (required):
- `INTERVALS_API_KEY` - Your Intervals.icu API key
- `INTERVALS_ATHLETE_ID` - Your Intervals.icu athlete ID

For Whoop integration:
- `WHOOP_CLIENT_ID`
- `WHOOP_CLIENT_SECRET`
- `REDIS_URL` - Required for token storage (e.g., `redis://localhost:6379`). Also caches classifier results and TrainerRoad training-phase markers.
- `WHOOP_REDIRECT_URI` - Optional, used by `whoop:auth`. The redirect URI is the first of:
  - `WHOOP_REDIRECT_URI`, if set
  - `{BETTER_AUTH_URL}/callback`, if `BETTER_AUTH_URL` is set
  - `https://{FLY_APP_NAME}.fly.dev/callback` on Fly.io
  - `http://localhost:3000/callback`

For TrainerRoad integration:
- `TRAINERROAD_CALENDAR_URL` - Private iCal feed URL

For signing in with Intervals.icu (optional; off until `INTERVALS_CLIENT_ID` is set — see "Sign-in and invites" below):
- `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET` - From your approved Intervals.icu OAuth app (`/settings/apps`).
- `BETTER_AUTH_SECRET` - Secret for sessions, tokens and encrypting stored Intervals.icu tokens. Generate it with `openssl rand -hex 32`.
- `BETTER_AUTH_URL` - The server's public URL, e.g. `https://{HOST}`.
- `DATABASE_PATH` - SQLite database file, e.g. `/data/domestique.db` (set in `fly.toml`).
- `INTERVALS_WEBHOOK_SECRET` - Optional. The webhook secret from the Intervals.icu app settings. Once set, an `ACTIVITY_UPLOADED` webhook starts the workout analysis instead of Whoop. Needs Redis.

For the workout analysis routine (optional; needs Redis and either the Whoop webhook or the Intervals.icu webhook below):
- `WORKOUT_ANALYSIS_ROUTINE_URL` - The fire URL of the Claude Code routine that analyzes a completed workout.
- `WORKOUT_ANALYSIS_ROUTINE_TOKEN` - The routine's bearer token.

For weather forecasts (optional):
- `GOOGLE_API_KEY` - Google Cloud API key with the Weather, Air Quality, Pollen, Elevation, Geocoding, and Time Zone APIs enabled.

For Anthropic API integration:
- `ANTHROPIC_API_KEY` - Required for `create_workout` and `update_workout` on cycling and running (server converts the plain-language `structure` field into Intervals.icu workout-doc syntax). Also enables, when set, Claude for TrainerRoad annotation categorization (Sick/Injured/Holiday/Note), triathlon race priority extraction (A/B/C from the umbrella description), and debug token counting.
- `ANTHROPIC_CLASSIFIER_MODEL` - Optional override for the model used by the annotation and race-priority classifiers. Defaults to `claude-haiku-4-5`.
- `ANTHROPIC_WORKOUT_MODEL` - Optional override for the model used by the `create_workout` / `update_workout` structure-to-syntax converter. Defaults to `claude-sonnet-4-6`.
- `ANTHROPIC_TOKEN_COUNTER_MODEL` - Optional override for the model used by dev-only debug token counting. Defaults to `claude-haiku-4-5`.

For error reporting (optional):
- `BUGSNAG_API_KEY` - Reports errors, including upstream API failures (Intervals.icu, Whoop, TrainerRoad, Google), to Bugsnag. API keys and other credentials in request URLs are redacted.

### Whoop OAuth Setup

Whoop uses OAuth 2.0 with single-use refresh tokens stored in Redis. One-time setup:

1. Create a Whoop developer app at https://developer.whoop.com to get your `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET`.
2. Ensure Redis is running and `REDIS_URL` is set in `.env`.
3. Start Docker: `docker compose up -d`
4. Run the OAuth script: `docker compose exec domestique npm run whoop:auth`
5. Open the displayed URL, authorize, and paste the resulting code back into the script.

The server refreshes tokens automatically thereafter.

### Whoop Webhook

In the same Whoop developer app, set the webhook URL to `https://{HOST}/webhooks/whoop` with model version v2. Requests are verified with `WHOOP_CLIENT_SECRET`. Events are handled for the owner and for each athlete who linked Whoop on `/settings`; events for anyone else are acknowledged and ignored.

Each event copies Whoop's numbers into that athlete's Intervals.icu custom fields:

| Field | Type | Written on |
|---|---|---|
| `WhoopStrain` | Wellness | Day strain, for the day of a workout, sleep, or recovery |
| `WhoopSleepPerformance` | Wellness | Sleep performance, for the day the sleep ended (not naps) |
| `WhoopRecovery` | Wellness | Recovery score, for the day its sleep ended |
| `WhoopWorkoutStrain` | Activity | Workout strain, on the matching Intervals.icu activity |

Create the fields you want under Settings → Custom Fields in Intervals.icu, with these exact codes; missing ones are skipped.

Until the Intervals.icu webhook is set up, a `workout.updated` event for the owner's scored swim, ride, or run from the last two days is also matched to its Intervals.icu activity, and the workout analysis routine is fired once for that activity.

### Sign-in and invites

Until `INTERVALS_CLIENT_ID` is set, Domestique runs single-user: `/mcp` takes `MCP_AUTH_TOKEN` and Intervals.icu uses `INTERVALS_API_KEY`.

With an approved Intervals.icu OAuth app:

1. Register the redirect URL `https://{HOST}/api/auth/callback/intervals` and the webhook URL `https://{HOST}/webhooks/intervals` (event types `ACTIVITY_UPLOADED` and `APP_SCOPE_CHANGED`) in the app settings.
2. Create the database volume once: `fly volumes create domestique_data --region iad --size 1`.
3. Set `INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET`, `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` as Fly secrets.
4. Sign in at `https://{HOST}` with the Intervals.icu account in `INTERVALS_ATHLETE_ID`. From then on, your tools use your OAuth token instead of the API key.
5. Optionally set `INTERVALS_WEBHOOK_SECRET` to start the workout analysis from Intervals.icu.

The owner (`INTERVALS_ATHLETE_ID`) can always sign in. Anyone else needs an invite: add their Intervals.icu athlete ID at `/admin`. Withdrawing an invite cuts off access at once.

On `/settings`, each athlete connects their own Whoop, pastes their TrainerRoad calendar feed URL, and sets their own workout analysis routine (its fire URL and token). The feed URL and routine token are stored encrypted. Anthropic and Google features run on the server's keys for everyone. Until the owner saves their own settings there, the owner keeps using `TRAINERROAD_CALENDAR_URL`, `WORKOUT_ANALYSIS_ROUTINE_*`, and the Whoop tokens from `npm run whoop:auth`.

To connect Whoop from the settings page, add `https://{HOST}/api/connect/whoop/callback` as a redirect URI in the Whoop developer app.

`MCP_AUTH_TOKEN` keeps working for the owner, so existing connectors are unaffected.

## Local Development

Recommended: `docker compose up` (hot reload, server at `http://localhost:3000`). Use `docker compose exec domestique <command>` to run commands inside the container (e.g., `npm run typecheck`, `npm run whoop:auth`).

Without Docker:

```bash
npm install
npm run dev          # Next.js dev server with hot reload
npm run build && npm start   # production build (standalone server)
```

### Testing with MCP Inspector

```bash
npx @modelcontextprotocol/inspector --server-url "http://localhost:3000/mcp?token=YOUR_SECRET_TOKEN"
```

### Debug Token Counting

In development mode, set `ANTHROPIC_API_KEY` to include a `token_count` field in `_meta` on tool responses. `_meta` is out-of-band per the MCP spec, so it isn't shown to the model.

### MCP Request Logging

Set `LOG_MCP_REQUESTS=true` to log incoming JSON-RPC requests on `/mcp`.

## Deployment to Fly.io

1. **Install Fly CLI and log in**: `curl -L https://fly.io/install.sh | sh && fly auth login`
2. **Deploy Redis** (required for Whoop tokens):
   ```bash
   cd fly-redis
   fly apps create domestique-redis
   fly volumes create redis_data --region iad --size 1
   fly deploy
   cd ..
   ```
3. **Deploy Domestique**:
   ```bash
   fly apps create domestique
   fly secrets set MCP_AUTH_TOKEN=... INTERVALS_API_KEY=... INTERVALS_ATHLETE_ID=... \
     WHOOP_CLIENT_ID=... WHOOP_CLIENT_SECRET=... REDIS_URL=redis://domestique-redis.internal:6379
   fly deploy
   ```
4. **Whoop tokens** (if using Whoop): `fly ssh console -C "npm run whoop:auth"`. Register the redirect URI it prints (see `WHOOP_REDIRECT_URI` above) in your Whoop app.

### Custom domain

1. `fly certs add {HOST}` and `fly ips list` for the app's addresses.
2. Point the domain at Fly with `A` and `AAAA` records to those addresses. On Cloudflare, make them DNS-only (grey cloud) so Fly issues the certificate and long MCP responses aren't cut off by Cloudflare's proxy timeout.
3. `fly certs check {HOST}` until the certificate is issued.
4. Set `BETTER_AUTH_URL=https://{HOST}` and move the Whoop and Intervals.icu app URLs and your connectors to the new host. `{FLY_APP_NAME}.fly.dev` keeps working.

## Connecting to Claude

Add as a connector with: `https://{HOST}/mcp?token=YOUR_SECRET_TOKEN` (substitute your `MCP_AUTH_TOKEN`).

With sign-in enabled, add `https://{HOST}/mcp` instead (no token): the connector signs in with Intervals.icu through OAuth. Invited athletes connect this way, and see the URL on their settings page.

## Example Queries

- "How did my workout go today?"
- "What's my recovery like this morning?"
- "Show me my fitness trends for the last month"
- "How has my HRV trended compared to my training load?"
- "What's my power curve for the last 90 days?"
- "Show me my running pace curve—what's my best 5km time?"
- "How has my weight changed over the last 30 days?"
- "Sync my TrainerRoad runs to Intervals.icu"
- "What's the weather like for my race in Boulder next Saturday?"

## MCP Client Compatibility Notes

Tested with Claude and ChatGPT. Notes:

- **Protocol version**: Implements the [2026-07-28 MCP spec](https://modelcontextprotocol.io/specification/2026-07-28) with the stateless Streamable HTTP transport (no sessions). Clients still on 2025-11-25 are served statelessly by the same endpoint.
- **Tool responses**: Every tool declares an `outputSchema` per the [2026-07-28 MCP spec](https://modelcontextprotocol.io/specification/2026-07-28/server/tools). The payload is returned as `structuredContent` and also serialized into `content` for older clients. Field descriptions are delivered via `tools/list`, not embedded per response.
- **`_meta` fields**: ChatGPT [provides](https://developers.openai.com/apps-sdk/reference#_meta-fields-the-client-provides) `_meta` (location, locale, etc.) on tool inputs; Claude doesn't.
