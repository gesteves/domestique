import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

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
