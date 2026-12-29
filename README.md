# Domestique

A TypeScript MCP (Model Context Protocol) server that integrates with [Intervals.icu](https://intervals.icu), [Whoop](https://www.whoop.com), [TrainerRoad](https://www.trainerroad.com) and [Garmin Connect](https://connect.garmin.com) to provide unified access to fitness data across all activities and sports.

<img width="3840" height="1936" alt="image" src="https://github.com/user-attachments/assets/3a1123e8-b82a-4c83-9eed-fde6b6a72696" />

## Features

- Completed workouts from Intervals.icu with matched Whoop strain and Garmin Training Effect
- Recovery, HRV, sleep, and strain from Whoop
- Planned workouts from TrainerRoad and Intervals.icu
- Races and calendar notes from TrainerRoad and Intervals.icu
- Sync TrainerRoad running workouts to Intervals.icu (for Zwift/Garmin)
- Fitness trends (CTL/ATL/TSB) and detailed workout analysis with intervals, notes, and weather
- Heat strain and heat adaptation score from a [CORE Body Temperature](https://corebodytemp.com/) sensor
- Weather, AQI, and pollen forecasts up to 9 days out for Intervals.icu weather locations or any geocoded place
- Starts Claude Code tasks (routines) when you upload an activity or Whoop scores your recovery or sleep, from Intervals.icu or Whoop webhooks
- Copies Whoop strain, sleep performance, and recovery into Intervals.icu custom fields, from Whoop webhooks
- Saves where each new outdoor activity or Rouvy ride took place in an Intervals.icu custom field
- Runs for one athlete from environment variables, or lets the owner and a few invited athletes sign in with Intervals.icu
- Interactive charts in Claude and other MCP Apps hosts for completed and planned workouts, training load, best-effort curves and today's summary

**Note:** Workouts imported from Strava can't be analyzed due to API restrictions. Sync them from Zwift, Garmin Connect, Dropbox, etc. instead, or use [Strava's own MCP](https://support.strava.com/en-us/articles/15401531-how-do-i-connect-strava-to-an-ai-assistant) as an alternative.

## Available Tools

Tools appear only when what they need is connected: `get_strain_history` and `get_recovery_trends` need Whoop, `compare_trainerroad_runs` needs a TrainerRoad calendar with runs, and `get_weather_forecast` needs a Google API key.

### Today's Data
- `get_todays_summary` - Full snapshot of today, grouped into overview (training phase, race, calendar annotations, workout totals), readiness (recovery, sleep, HRV, wellness), load (CTL/ATL/TSB, strain), workouts, and a compact weather forecast, noting any data that's missing and why.
- `get_todays_activities` - Today's completed and planned workouts with full per-workout detail, plus race and calendar annotations (sick/injured/holiday/notes).

### Profile & Settings
- `get_athlete_profile` - Athlete profile, unit preferences, age, location, seasons, gear, custom wellness fields, Whoop body measurements, and Garmin's running and cycling VO2max.
- `get_sports_settings` - FTP, zones, and thresholds per sport.
- `update_sports_settings` - Change a sport's FTP, LTHR, max HR, or threshold pace.

### Historical/Trends
- `get_strain_history` - Whoop strain, steps, and activities over a date range.
- `get_activity_history` - Past completed workouts with matched Whoop strain, Garmin Training Effect, calendar annotations, and optionally the comments and full metrics of each.
- `search_activities` - Find past workouts by name, description, tag, or interval structure (e.g. 4 or more of 8–12 minutes at threshold), across your whole history.
- `get_recovery_trends` - HRV, sleep, and recovery patterns over time, by day or week.
- `get_wellness_trends` - Daily Intervals.icu wellness metrics, including custom fields, over a date range, with averages and spread.
- `get_activity_totals` - Aggregated totals over a date range: duration, distance, training load, zone distributions by sport, and wellness averages, optionally by week, month or year.
- `get_period_review` - Review of a week, month or year: totals, fitness change, races and phases, comparisons with the previous period and a year earlier, and (for a week) planned vs. completed workouts by day.

### Planning
- `get_upcoming_activities` - Planned workouts (TrainerRoad and Intervals.icu) and races for a future date range, plus calendar annotations, weekly targets, and the forecast for planned days.
- `search_zwift_routes` - Search Zwift's routes by world, distance, climbing, flatness, or segments, to find a course for a workout, with a map and elevation profile of each.

### Workout Management
- `create_workout` - Create a structured cycling/running/swimming workout from a plain-language description; swims are written as text to paste into the FORM app, and workouts without a name get one in a consistent format.
- `update_workout` - Update a planned workout on the Intervals.icu calendar.
- `delete_workout` - Delete a planned workout from the Intervals.icu calendar.
- `compare_trainerroad_runs` - Compare TrainerRoad's running workouts with their copies in Intervals.icu, to find new, changed and leftover ones.
- `set_workout_intervals` - Set intervals on a completed activity.
- `update_activity` - Update a completed activity's name, description, RPE, feel, carbs, flags, gear, tags, and custom fields.
- `add_activity_comment` - Add a comment to a completed activity.
- `post_coach_comment` - Comment on a completed activity, and rate it, from the coach's own account (needs a coach account).
- `log_activity` - Log a completed workout that wasn't recorded, such as a gym session.
- `log_wellness` - Log how you feel, sleep, nutrition, comments, custom wellness fields, or a CORE heat adaptation score for today or the past week, without overwriting device data; comments can be edited or cleared.

### Calendar Events
- `create_coach_note` - Keep the coach's season goal, week and block purposes, plan changes and reviews on the calendar, from its own account (needs a coach account).
- `get_coach_notes` - Read the coach's notes in full, by type, date or text (needs a coach account).
- `create_calendar_event` - Add a sick, injured, holiday, note, season start, weekly target, or race entry to the Intervals.icu calendar.
- `update_calendar_event` - Update a calendar entry such as a sick day, holiday or note.
- `delete_calendar_event` - Delete a calendar entry such as a sick day, holiday or note.

### Routines & Settings (sign-in mode)
- `list_routines` - Your Claude Code tasks, with their trigger, sports, status, and last run.
- `create_routine` - Add a task, then finish it by pasting its trigger URL and token on the page it links to (tools never see them).
- `update_routine` - Change a task's name, trigger, sports, quiet hours, or whether it waits for Whoop Strain.
- `pause_routine` / `resume_routine` - Stop a task from running, or let it run again.
- `delete_routine` - Delete a task (it stays in Claude Code).
- `run_routine` - Run a task now on an activity or the latest sleep, to try out changes.
- `set_trainerroad_calendar` / `remove_trainerroad_calendar` - Save or remove your TrainerRoad calendar feed.

### Analysis
- `get_training_load_trends` - CTL, ATL, TSB, ramp rate, ACWR, and estimated FTP by sport over time, daily or weekly, projected forward from planned workouts.
- `get_workout_details` - All details for one workout: intervals, notes, weather, zones, running dynamics, pedaling, core temperature, timed climbs and sprints on Zwift, matched Whoop strain, and Garmin's Training Effect, stamina and running impact, plus stats for any section of it and power vs. heart rate.
- `get_activity_streams` - Recorded second-by-second data (power, heart rate, cadence, speed, altitude, GPS, running dynamics, pedaling, core temperature, and more) for all or part of a workout.

### Performance Curves
- `get_power_curve` - Best watts at various durations with W/kg, estimated FTP, the Intervals.icu CP/W' model fit, and period or season comparison.
- `get_pace_curve` - Best running/swimming times at key distances, with the critical speed model fit.
- `get_hr_curve` - Max sustained HR at various durations.

### Weather

- `get_weather_forecast` - Forecast for a date and optional location, with AQI and pollen.

## Setup

Domestique runs in one of two modes:

- **Single-user mode** (the default): for you alone. `/mcp` takes a secret token, Intervals.icu uses your API key, and everything else comes from environment variables. No OAuth app needed: this is the quickest way to run your own fork.
- **Sign-in mode** (once `INTERVALS_CLIENT_ID` is set): the owner and invited athletes sign in with Intervals.icu, connectors authorize through OAuth, and each athlete sets up Whoop, TrainerRoad and their Claude Code tasks on `/settings`. Needs an approved Intervals.icu OAuth app.

The modes don't mix: in sign-in mode, the single-user variables are ignored.

In the URLs below, `{HOST}` is the server's public hostname: your custom domain (see "Custom domain" under Deployment), or `{FLY_APP_NAME}.fly.dev`.

### Prerequisites

- Node.js 22+
- [Web Awesome Pro](https://webawesome.com) and [Font Awesome Pro](https://fontawesome.com) licenses: the web pages are built with their Pro packages, so building Domestique (a fork too) needs their npm tokens in `WEBAWESOME_NPM_TOKEN` and `FONTAWESOME_NPM_AUTH_TOKEN` (see `.npmrc`)
- An Intervals.icu account (and, for sign-in mode, an approved OAuth app from `/settings/apps`)
- Optional: a Whoop developer app, a TrainerRoad calendar feed URL, Redis

### Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Required in both modes:
- `INTERVALS_ATHLETE_ID` - The owner's Intervals.icu athlete ID.

Required in single-user mode:
- `MCP_AUTH_TOKEN` - Secret token for `/mcp`. Generate one with `openssl rand -hex 32`.
- `INTERVALS_API_KEY` - Your Intervals.icu API key.

Required in sign-in mode (see "Sign-in mode" below):
- `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET` - From your approved Intervals.icu OAuth app. Setting `INTERVALS_CLIENT_ID` turns sign-in mode on.
- `BETTER_AUTH_SECRET` - Secret for sessions, tokens and encrypting stored tokens and settings. Generate it with `openssl rand -hex 32`.
- `BETTER_AUTH_URL` - The server's public URL, e.g. `https://{HOST}`.
- `DATABASE_PATH` - SQLite database file, e.g. `/data/domestique.db` (set in `fly.toml`).

Optional:
- `LOG_LEVEL` - `debug`, `info` (default), `warn`, or `error`. `debug` adds verbose internals such as Whoop token rotation.
- `MCP_ALLOWED_ORIGINS` - Comma-separated hostnames allowed in the `Origin` header on `/mcp`, beyond localhost. Requests without an `Origin` (e.g. Claude and ChatGPT connectors) are always allowed; requests from any other origin get a 403.

For Whoop integration:
- `WHOOP_CLIENT_ID`
- `WHOOP_CLIENT_SECRET`
- `REDIS_URL` - Required for token storage (e.g., `redis://localhost:6379`). Also caches classifier results and TrainerRoad training-phase markers.
- `WHOOP_REDIRECT_URI` - Optional, single-user mode only, used by `whoop:auth`. The redirect URI is `WHOOP_REDIRECT_URI` if set (e.g. `https://{HOST}/callback` on a custom domain), else `https://{FLY_APP_NAME}.fly.dev/callback` on Fly.io, else `http://localhost:3000/callback`.

For TrainerRoad (single-user mode; in sign-in mode, each athlete saves theirs on `/settings`):
- `TRAINERROAD_CALENDAR_URL` - Private iCal feed URL.
- `TRAINERROAD_SPORTS` - Optional. The sports you follow in TrainerRoad, comma-separated: `cycling`, `running`, `swimming`. Planned workouts in the others are left out. Defaults to all of them.

For Garmin (single-user mode; in sign-in mode, each athlete saves theirs on `/settings`):
- `GARMIN_PERSONAL_API_KEY` - A Garmin Connect [personal API key](https://connect.garmin.com/app/settings/personalApiToken). Adds Garmin's Training Effect to completed workouts (Zwift and other uploads included), stamina and running impact on Garmin recordings, and running and cycling VO2max. Keys expire after the period chosen when creating them.

For the workout analysis routine (single-user mode; needs Whoop and Redis; in sign-in mode, each athlete saves theirs on `/settings`):
- `WORKOUT_ANALYSIS_ROUTINE_URL` - The fire URL of the Claude Code routine that analyzes a completed workout. Each run starts with a message like `Intervals.icu activity i123 was uploaded.`, followed by the activity's ID, name, sport and start time as JSON.
- `WORKOUT_ANALYSIS_ROUTINE_TOKEN` - The routine's bearer token.

For the Intervals.icu webhook (sign-in mode only; needs Redis):
- `INTERVALS_WEBHOOK_SECRET` - The webhook secret from the Intervals.icu app settings. An `ACTIVITY_UPLOADED` webhook then starts each athlete's tasks for uploads (those that wait for Whoop Strain, once Whoop has scored the workout, or after an hour), and `APP_SCOPE_CHANGED` refreshes Domestique's view of their access. With `GOOGLE_API_KEY` too, it also saves the place where each new outdoor activity or Rouvy ride started in the athlete's `Location` custom field, which they can add on `/settings`.

For an AI coach with its own Intervals.icu account (optional, for the owner only):
- `INTERVALS_COACH_API_KEY` - The API key of a separate Intervals.icu account that you've accepted as your coach. Turns on the coach tools, which write from that account, and labels its notes and comments as the coach's, so they aren't mistaken for yours.

For weather forecasts (optional):
- `GOOGLE_API_KEY` - Google Cloud API key with the Weather, Air Quality, Pollen, Elevation, Geocoding, and Time Zone APIs enabled. Also names where activities took place (see the Intervals.icu webhook).

For maps of outdoor routes in the workout view (optional):
- `MAPBOX_ACCESS_TOKEN` - A public Mapbox token (`pk.…`) with the `styles:tiles` scope. Anyone who opens the view can see it, so use a separate token for Domestique. Without it, outdoor routes are drawn on a plain background; Zwift routes use Zwift's own maps and need no token.

For Anthropic API integration:
- `ANTHROPIC_API_KEY` - Required for `create_workout` and `update_workout` (server converts the plain-language `structure` field into Intervals.icu workout-doc syntax, or into FORM text for swims, and names workouts created without a `name`). Also enables, when set, Claude for TrainerRoad annotation categorization (Sick/Injured/Holiday/Note), triathlon race priority extraction (A/B/C from the umbrella description), and debug token counting.
- `ANTHROPIC_CLASSIFIER_MODEL` - Optional override for the model used by the annotation and race-priority classifiers. Defaults to `claude-haiku-5-5`.
- `ANTHROPIC_WORKOUT_MODEL` - Optional override for the model used by the `create_workout` / `update_workout` structure-to-syntax converter, and to name workouts. Defaults to `claude-sonnet-5-6`.
- `ANTHROPIC_TOKEN_COUNTER_MODEL` - Optional override for the model used by dev-only debug token counting. Defaults to `claude-haiku-5-5`.

For error reporting (optional):
- `BUGSNAG_API_KEY` - Reports errors, including upstream API failures (Intervals.icu, Whoop, TrainerRoad, Garmin, Google), to Bugsnag. API keys and other credentials in request URLs are redacted.

### Sign-in mode

Everyone signs in with Intervals.icu, the owner included, and MCP connectors authorize through OAuth.

1. In the Intervals.icu app settings, register the redirect URL `https://{HOST}/api/auth/callback/intervals` and, for tasks that run on uploads, the webhook URL `https://{HOST}/webhooks/intervals` (event types `ACTIVITY_UPLOADED` and `APP_SCOPE_CHANGED`).
2. Set the sign-in variables above, and create the database volume on Fly once: `fly volumes create domestique_data --region iad --size 1`.
3. Sign in at `https://{HOST}` with the Intervals.icu account in `INTERVALS_ATHLETE_ID`.

The owner can always sign in. Anyone else needs an invite: add their Intervals.icu athlete ID at `/admin`. Withdrawing an invite cuts off access at once.

On `/settings`, each athlete copies the connector URL, sees and disconnects the apps they've connected, connects their own Whoop, pastes their TrainerRoad calendar feed URL and Garmin personal API key, chooses which sports they follow in TrainerRoad, and sets up their Claude Code tasks. Each task is a routine (its name, fire URL and token) with a trigger:

| Trigger | Runs |
|---|---|
| An activity uploaded to Intervals.icu | Once per activity, for the sports the task picks, within two days of the activity: as soon as it's uploaded, or, with **Wait for Whoop Strain** (for athletes with Whoop), once Whoop has scored the workout, or after an hour |
| Whoop scores a recovery | Once a day |
| Whoop scores a main sleep | Once a day (naps don't count) |

Claude can manage tasks too, through the routine tools above. A task Claude adds has no trigger URL or token, since tools never see them: Claude gives you a link to the task's page (`/settings/tasks/<id>`), and the task doesn't run until you paste them there.

Each run starts with one sentence saying what happened (e.g. `Intervals.icu activity i123 was uploaded.` or `Whoop scored your recovery for 2026-12-11.`), then its details as JSON; the routine reads the rest through Domestique. Each task can have quiet hours, in the athlete's Intervals.icu time zone: a trigger then doesn't start it, though the same trigger after they end still does (Whoop scoring the recovery again, say). Each task can be paused, so nothing starts it until it's resumed, and run now, on any activity or the latest sleep, to try out changes (paused or not). Each service and task shows whether it's working: whether Domestique can still read their Intervals.icu data, the next TrainerRoad workout, the latest Garmin activity, and when each task last ran or why it didn't. The feed URL, Garmin key and task tokens are stored encrypted. Anthropic and Google features run on the server's keys for everyone.

### Whoop

Create a Whoop developer app at https://developer.whoop.com for `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET`. Tokens are stored in Redis and refreshed automatically.

- **Single-user mode:** add `https://{HOST}/callback` as a redirect URI and run `npm run whoop:auth` once (`docker compose exec domestique npm run whoop:auth` locally, `fly ssh console -C "npm run whoop:auth"` on Fly). Open the URL it prints, authorize, and paste the code back into the script.
- **Sign-in mode:** add `https://{HOST}/api/connect/whoop/callback` as a redirect URI. Each athlete connects Whoop on `/settings`.

### Whoop Webhook

In the same Whoop developer app, set the webhook URL to `https://{HOST}/webhooks/whoop` with model version v2. Requests are verified with `WHOOP_CLIENT_SECRET`. Events are handled for the owner's Whoop (single-user mode) or each athlete who connected Whoop on `/settings` (sign-in mode); events for anyone else are acknowledged and ignored.

Each event copies Whoop's numbers into that athlete's Intervals.icu custom fields:

| Field | Type | Written on |
|---|---|---|
| `WhoopStrain` | Wellness | Day strain, for the day of a workout, sleep, or recovery |
| `WhoopSleepPerformance` | Wellness | Sleep performance, for the day the sleep ended (not naps) |
| `WhoopRecovery` | Wellness | Recovery score, for the day its sleep ended |
| `WhoopWorkoutStrain` | Activity | Workout strain, on the matching Intervals.icu activity |

Create the fields you want under Settings → Custom Fields in Intervals.icu, with these exact codes; missing ones are skipped. In sign-in mode, `/settings` lists the missing ones and can create them for you.

In single-user mode, a `workout.updated` event for a scored swim, ride, or run from the last two days is also matched to its Intervals.icu activity, and the workout analysis routine is fired once for that activity. (In sign-in mode, the Intervals.icu webhook starts tasks for uploads instead, and recovery and sleep events start tasks for those.)

## Local Development

Export `WEBAWESOME_NPM_TOKEN` and `FONTAWESOME_NPM_AUTH_TOKEN` first: `npm install` and the Docker build read them (the image gets them as build secrets).

Recommended: `docker compose up` (hot reload, server at `http://localhost:3000`). Use `docker compose exec domestique <command>` to run commands inside the container (e.g., `npm run typecheck`, `npm run whoop:auth`).

To sign in locally (sign-in mode), register `http://localhost:3000/api/auth/callback/intervals` as a redirect URL in the Intervals.icu app settings and set `BETTER_AUTH_URL=http://localhost:3000`.

Without Docker:

```bash
npm install
npm run dev          # Next.js dev server with hot reload
npm run build && npm start   # production build (standalone server)
```

### Testing with MCP Inspector

```bash
# Single-user mode
npx @modelcontextprotocol/inspector --server-url "http://localhost:3000/mcp?token=YOUR_SECRET_TOKEN"
# Sign-in mode: the Inspector discovers the OAuth server and signs in with Intervals.icu
npx @modelcontextprotocol/inspector --server-url "http://localhost:3000/mcp"
```

### Debug Token Counting

In development mode, set `ANTHROPIC_API_KEY` to include a `token_count` field in `_meta` on tool responses. `_meta` is out-of-band per the MCP spec, so it isn't shown to the model.

### MCP Request Logging

Set `LOG_MCP_REQUESTS=true` to log incoming JSON-RPC requests on `/mcp`.

In sign-in mode, set `LOG_INTERVALS_WEBHOOKS=true` to log the full JSON of each Intervals.icu webhook event. Without it, each event is still logged with its type and a summary of its fields. What each event type carries is recorded in [docs/intervals-icu-webhooks.md](docs/intervals-icu-webhooks.md).

## Deployment to Fly.io

1. **Install Fly CLI and log in**: `curl -L https://fly.io/install.sh | sh && fly auth login`
2. **Deploy Redis** (required for Whoop tokens and the webhook queues):
   ```bash
   cd fly-redis
   fly apps create domestique-redis
   fly volumes create redis_data --region iad --size 1
   fly deploy
   cd ..
   ```
3. **Deploy Domestique** in single-user mode:
   ```bash
   fly apps create domestique
   fly volumes create domestique_data --region iad --size 1
   fly secrets set MCP_AUTH_TOKEN=... INTERVALS_API_KEY=... INTERVALS_ATHLETE_ID=... \
     WHOOP_CLIENT_ID=... WHOOP_CLIENT_SECRET=... REDIS_URL=redis://domestique-redis.internal:6379
   fly deploy --build-secret "WEBAWESOME_NPM_TOKEN=$WEBAWESOME_NPM_TOKEN" \
     --build-secret "FONTAWESOME_NPM_AUTH_TOKEN=$FONTAWESOME_NPM_AUTH_TOKEN"
   ```
   The build secrets let the image build install the Web Awesome and Font Awesome Pro packages; they aren't kept in the image. The CI workflow deploys the same way, with both tokens as repository secrets (and as Dependabot secrets, for its updates). To see source files and lines in Bugsnag's stack traces, also add `BUGSNAG_API_KEY` as a repository secret: each deploy then uploads its source maps.
   `fly.toml` mounts the `domestique_data` volume, which sign-in mode uses for its database; create it either way.
4. **Whoop tokens** (if using Whoop): `fly ssh console -C "npm run whoop:auth"`.

For sign-in mode, set `INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET`, `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` instead of `MCP_AUTH_TOKEN` and `INTERVALS_API_KEY`, then sign in at `https://{HOST}` and connect Whoop and the rest on `/settings`.

### Custom domain

1. `fly certs add {HOST}` and `fly ips list` for the app's addresses.
2. Point the domain at Fly with `A` and `AAAA` records to those addresses. On Cloudflare, make them DNS-only (grey cloud) so Fly issues the certificate and long MCP responses aren't cut off by Cloudflare's proxy timeout.
3. `fly certs check {HOST}` until the certificate is issued.
4. Add the new host's redirect URLs to the Whoop and Intervals.icu apps, then in sign-in mode set `BETTER_AUTH_URL=https://{HOST}`. Move the webhook URLs, and reconnect your connectors at the new host.

The server's other hosts (a previous domain, `{FLY_APP_NAME}.fly.dev`) keep receiving webhooks. In sign-in mode their web pages redirect to `BETTER_AUTH_URL`, and connectors have to use that host.

## Connecting to Claude

- **Single-user mode:** add `https://{HOST}/mcp?token=YOUR_SECRET_TOKEN` as a custom connector (substitute your `MCP_AUTH_TOKEN`).
- **Sign-in mode:** add `https://{HOST}/mcp`, with no token. The connector signs in with Intervals.icu through OAuth. Each athlete sees this URL on their settings page.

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
- **Interactive views**: Seven tools name an [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) view, which hosts that support MCP Apps render inline. Other clients ignore it and get the same JSON.
- **`_meta` fields**: ChatGPT [provides](https://developers.openai.com/apps-sdk/reference#_meta-fields-the-client-provides) `_meta` (location, locale, etc.) on tool inputs; Claude doesn't.
