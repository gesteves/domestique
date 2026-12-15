import { index, sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

import { user } from './auth-schema.js';

export * from './auth-schema.js';

/**
 * Intervals.icu athletes invited to sign in. The owner
 * (`INTERVALS_ATHLETE_ID`) is always allowed and needs no row.
 */
export const invite = sqliteTable('invite', {
  intervalsAthleteId: text('intervals_athlete_id').primaryKey(),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * An athlete's own integrations, beyond Intervals.icu. The TrainerRoad feed
 * URL embeds a private token and the Garmin personal API key is a credential,
 * so both are encrypted with `BETTER_AUTH_SECRET`.
 */
export const userSettings = sqliteTable('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  trainerroadCalendarUrl: text('trainerroad_calendar_url'),
  garminApiKey: text('garmin_api_key'),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
});

/**
 * A Whoop account linked from the settings page. The tokens themselves live
 * in Redis (see `whoopTokenKeys`), where the refresh lock and rotation logic
 * already is; this row records the link and which Whoop user it is.
 */
export const whoopConnection = sqliteTable('whoop_connection', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  whoopUserId: integer('whoop_user_id').notNull().unique(),
  connectedAt: integer('connected_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * A Stride account linked from the settings page. As with Whoop, the tokens
 * live in Redis (see `strideTokenKeys`); this row records the link and which
 * Stride athlete it is, which is how a Stride webhook finds its athlete.
 */
export const strideConnection = sqliteTable('stride_connection', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  strideAthleteId: text('stride_athlete_id').notNull().unique(),
  connectedAt: integer('connected_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date()),
  /** Give Stride's planned sessions clearer names. */
  renameSessions: integer('rename_sessions', { mode: 'boolean' }).notNull().default(false),
});

/**
 * A Claude Code routine an athlete set up on the settings page (a "task" on
 * the page), and what starts it. The token is encrypted with
 * `BETTER_AUTH_SECRET`.
 */
export const routine = sqliteTable('routine', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** `activity_uploaded`, `whoop_recovery` or `whoop_sleep`. */
  trigger: text('trigger').notNull(),
  /** For `activity_uploaded`: a JSON array of the Intervals.icu activity types it runs for. */
  sports: text('sports'),
  /**
   * For `activity_uploaded`: whether it waits, for athletes with Whoop, until
   * Whoop scores the workout (up to an hour), so it sees the Whoop Strain.
   */
  waitForWhoop: integer('wait_for_whoop', { mode: 'boolean' }).notNull().default(true),
  /** Whether the athlete paused it: Domestique doesn't start it until they resume it. */
  paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
  /**
   * Quiet hours, as 24-hour `HH:mm` times in the athlete's Intervals.icu
   * timezone: a run that comes up between them waits until they end. Both
   * null when the task has none.
   */
  quietHoursStart: text('quiet_hours_start'),
  quietHoursEnd: text('quiet_hours_end'),
  /**
   * The fire URL and the encrypted token. Both are null on a task Claude added
   * through an MCP tool: tools never see them, so the athlete pastes them on
   * the task's page, and no trigger starts it until they do.
   */
  url: text('url'),
  token: text('token'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
}, (table) => [index('routine_user_id_idx').on(table.userId)]);
