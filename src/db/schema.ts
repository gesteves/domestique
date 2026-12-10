import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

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
 * An athlete's own integrations, beyond Intervals.icu. Secret values (the
 * TrainerRoad feed URL, which embeds a private token, and the routine's
 * bearer token) are encrypted with `BETTER_AUTH_SECRET`.
 */
export const userSettings = sqliteTable('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  trainerroadCalendarUrl: text('trainerroad_calendar_url'),
  analysisRoutineUrl: text('analysis_routine_url'),
  analysisRoutineToken: text('analysis_routine_token'),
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
