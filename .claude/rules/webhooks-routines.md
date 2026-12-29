---
paths:
  - "src/webhooks/**"
  - "src/users/routines.ts"
  - "src/users/routine-manager.ts"
  - "src/tools/settings.ts"
  - "src/web/routine-*.ts"
  - "src/http/whoop-connect.ts"
  - "tests/webhooks/**"
---

# Webhooks and routines

- **Whoop webhook (`POST /webhooks/whoop`)** reads the raw body (`req.arrayBuffer()`), because the HMAC covers the exact bytes; never parse it as JSON first. It maps `user_id` to a principal and acknowledges events for anyone else without doing anything. Per-event handlers (the map in `src/http/app.ts`) must only enqueue, since Whoop wants a 2xx in about a second.
- **Queues** sit on `src/webhooks/redis-retry-queue.ts` (sorted set + Lua lease, so restarts and multiple machines are safe). Queuing a member that's already pending makes it due now; queuing one mid-attempt runs it once more afterwards, since the attempt may have read the data before the change (Whoop's created-then-scored `workout.updated` pair).
- **Whoop sync** (`whoop-sync-queue.ts` → `whoop-intervals-sync.ts`) writes the custom fields defined in `whoop-fields.ts`, skipping fields the athlete hasn't created.
- **Activity locations** (`activity-location.ts`, sign-in mode only) fill the `Location` custom field once per upload, for outdoor activities and Rouvy rides with GPS. Never overwrite a location that's already there, and never geocode Zwift or other virtual worlds, whose coordinates are borrowed: another app writes Zwift's ("Chili Pepper in Watopia").
- **Routines** (`routine-queue.ts`) fire with a fixed message per trigger (`routine-messages.ts`: one sentence, then JSON). Every message's JSON carries `current_time` and `timezone` in the athlete's timezone, since a routine's own clock runs in UTC. `routine:fired:<routine id>:<activity id or date>` makes each run once-only; one routine's failure retries only that routine. Each outcome is recorded in `routine:last:<routine id>` for `/settings`. Paused routines are left out of `routinesFor`. **Run now** (`src/web/routine-run.ts`) skips the once-only marker and records nothing. A routine's **quiet hours** (`src/users/quiet-hours.ts`, in the athlete's Intervals.icu timezone) skip a run whose entry was first seen inside them, without claiming the once-only key, so the same trigger after they end (Whoop re-scoring a recovery) still starts it; they skip, never hold.
- **Routine rules** shared by `/settings` and the MCP routine tools live in `src/users/routine-manager.ts`; the server actions and `src/tools/settings.ts` only put its results in words. A draft from `create_routine` has `url` and `token` null (`needsSetup`) and is skipped by `active()` like `tokenUnreadable`; signed out, `/login?next=` brings the athlete back to its page (`safeReturnPath`). The routine and TrainerRoad tools are registered only when `ToolsConfig.settings` is set, which only sign-in mode does.
- **Intervals.icu webhook payloads** are sparsely documented; `docs/intervals-icu-webhooks.md` records what each event type was seen to carry. Add to it when you capture a new one (`LOG_INTERVALS_WEBHOOKS=true`).
- **Upload routines** in sign-in mode come from `POST /webhooks/intervals` as `icu:<principal key>:<activity id>`. The sweep drops Strava imports and activities that aren't the athlete's own, and holds routines with `wait_for_whoop` up to an hour for Whoop to score the workout (`nudgeAthlete`). Tasks match Intervals.icu activity types (`src/users/activity-types.ts`); the single-user Whoop path matches a type's family instead.
- **Single-user mode** has one env routine with no ID: Whoop's `workout.updated` enqueues the bare Whoop workout ID, and `workout_analysis:fired:<icu id>` makes it once-only. A bare ID in sign-in mode is dropped.
- The queue's Redis prefix is still `workout_analysis`, so pending entries survived the rename; don't change it.
- Activity descriptions are written by another app: don't add description writes here.
