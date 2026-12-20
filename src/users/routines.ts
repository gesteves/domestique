import { and, asc, count, eq, sql } from 'drizzle-orm';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { Database } from '../db/index.js';
import { routine } from '../db/schema.js';
import { logWarn } from '../utils/logger.js';
import { sortSports } from './activity-types.js';
import { MAX_ROUTINES, ROUTINE_TRIGGERS, type RoutineInput, type RoutineTrigger } from './routine-fields.js';
import { parseClockTime, type QuietHours } from './quiet-hours.js';

// The routine's fields live apart from the store, so the browser's task form
// can use them without bundling the database and crypto.
export { DEFAULT_ROUTINE_SPORTS, MAX_ROUTINES, ROUTINE_TRIGGERS, parseRoutineUrl } from './routine-fields.js';
export type { RoutineInput, RoutineTrigger } from './routine-fields.js';

/** A routine the athlete set up, decrypted. */
export interface SavedRoutine {
  id: string;
  name: string;
  trigger: RoutineTrigger;
  /** The Intervals.icu activity types an `activity_uploaded` routine runs for; empty for the others. */
  sports: string[];
  /**
   * Whether an `activity_uploaded` routine waits, for an athlete with Whoop,
   * until Whoop scores the workout (up to an hour); false for the others.
   */
  waitForWhoop: boolean;
  /** Whether the athlete paused it: no trigger starts it until they resume it. Run now still does. */
  paused: boolean;
  /**
   * When triggers don't start it, in the athlete's Intervals.icu timezone: a
   * run that comes up then is skipped, not held, and the same trigger after
   * they end still starts it. Null for never. Run now ignores it.
   */
  quietHours: QuietHours | null;
  /** The fire URL; null until the athlete adds it ({@link needsSetup}). */
  url: string | null;
  /** The routine's token; empty when there's none or it's {@link tokenUnreadable}. */
  token: string;
  /**
   * Claude added the routine through an MCP tool, which never sees the fire
   * URL or token, and the athlete hasn't pasted them on its page yet. No
   * trigger starts it until they do.
   */
  needsSetup: boolean;
  /**
   * The saved token couldn't be decrypted (BETTER_AUTH_SECRET changed, or the
   * row is damaged). No trigger starts the routine until the athlete pastes a
   * new token under Edit.
   */
  tokenUnreadable: boolean;
}

/** A routine that triggers can start: set up, with a token that could be read, and not paused. */
export type ActiveRoutine = SavedRoutine & { url: string };

export type CreateRoutineResult = { status: 'created'; id: string } | { status: 'limit' } | { status: 'no_token' };

/**
 * A routine's fields for a change. A blank or missing token keeps the saved
 * one, and a missing URL keeps the saved URL.
 */
export type RoutineChanges = Omit<RoutineInput, 'url'> & { url?: string };

function isTrigger(value: string): value is RoutineTrigger {
  return (ROUTINE_TRIGGERS as readonly string[]).includes(value);
}

/** Quiet hours from their columns: both times, or none. */
function parseQuietHours(start: string | null, end: string | null): QuietHours | null {
  const from = parseClockTime(start ?? '');
  const until = parseClockTime(end ?? '');
  return from && until && from !== until ? { start: from, end: until } : null;
}

function parseSports(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? sortSports(parsed.filter((v): v is string => typeof v === 'string')) : [];
  } catch {
    return [];
  }
}

/**
 * The Claude Code routines each athlete set up, in the database. Tokens are
 * encrypted at rest with the Better Auth secret. Every call is scoped to one
 * user, so nobody can read or change someone else's routine by its ID.
 */
export class RoutineStore {
  constructor(
    private readonly db: Database,
    private readonly secret: string
  ) {}

  /** The athlete's routines, oldest first. */
  async list(userId: string): Promise<SavedRoutine[]> {
    const rows = await this.db.select().from(routine).where(eq(routine.userId, userId)).orderBy(asc(routine.createdAt), sql`rowid`);
    return this.decryptAll(rows);
  }

  /**
   * The athlete's routines that triggers start: set up, not paused, and with
   * a token that could be read. The rest are skipped as if they weren't there
   * (/settings tells the athlete why).
   */
  async active(userId: string): Promise<ActiveRoutine[]> {
    return (await this.list(userId)).filter(
      (r): r is ActiveRoutine => r.url !== null && !r.needsSetup && !r.paused && !r.tokenUnreadable
    );
  }

  /** The {@link active} routines with one trigger. */
  async withTrigger(userId: string, trigger: RoutineTrigger): Promise<ActiveRoutine[]> {
    return (await this.active(userId)).filter((r) => r.trigger === trigger);
  }

  /** One of the athlete's routines, or null. */
  async get(userId: string, id: string): Promise<SavedRoutine | null> {
    const [row] = await this.db
      .select()
      .from(routine)
      .where(and(eq(routine.userId, userId), eq(routine.id, id)))
      .limit(1);
    if (!row) return null;
    const [saved] = await this.decryptAll([row]);
    return saved ?? null;
  }

  /**
   * Add a routine, unless the athlete already has {@link MAX_ROUTINES}. Two
   * adds at once can both pass the first count, so the new row is checked
   * again once it's in: it stays only if it's among the athlete's first
   * {@link MAX_ROUTINES} by rowid, which settles a race the same way for both.
   *
   * With no URL, it's a draft ({@link SavedRoutine.needsSetup}): the athlete
   * adds the URL and token on its page. A URL needs its token.
   */
  async create(userId: string, input: RoutineChanges): Promise<CreateRoutineResult> {
    if (input.url && !input.token) return { status: 'no_token' };
    const [{ total }] = await this.db.select({ total: count() }).from(routine).where(eq(routine.userId, userId));
    if (total >= MAX_ROUTINES) return { status: 'limit' };
    const token = input.url && input.token ? await symmetricEncrypt({ key: this.secret, data: input.token }) : null;
    const [row] = await this.db
      .insert(routine)
      .values({
        userId,
        name: input.name,
        trigger: input.trigger,
        sports: this.sportsColumn(input),
        waitForWhoop: this.waitColumn(input),
        quietHoursStart: input.quietHours?.start ?? null,
        quietHoursEnd: input.quietHours?.end ?? null,
        url: token ? input.url : null,
        token,
      })
      .returning({ id: routine.id, rowid: sql<number>`rowid` });
    const [{ upTo }] = await this.db
      .select({ upTo: count() })
      .from(routine)
      .where(and(eq(routine.userId, userId), sql`rowid <= ${row.rowid}`));
    if (upTo > MAX_ROUTINES) {
      await this.db.delete(routine).where(eq(routine.id, row.id));
      return { status: 'limit' };
    }
    return { status: 'created', id: row.id };
  }

  /**
   * Change one of the athlete's routines. A blank token keeps the saved one,
   * and a missing URL the saved URL.
   * @returns false when they have no routine with that ID.
   */
  async update(userId: string, id: string, input: RoutineChanges): Promise<boolean> {
    const values: Partial<typeof routine.$inferInsert> = {
      name: input.name,
      trigger: input.trigger,
      sports: this.sportsColumn(input),
      waitForWhoop: this.waitColumn(input),
      quietHoursStart: input.quietHours?.start ?? null,
      quietHoursEnd: input.quietHours?.end ?? null,
    };
    if (input.url) values.url = input.url;
    if (input.token) values.token = await symmetricEncrypt({ key: this.secret, data: input.token });
    const updated = await this.db
      .update(routine)
      .set(values)
      .where(and(eq(routine.userId, userId), eq(routine.id, id)))
      .returning({ id: routine.id });
    return updated.length > 0;
  }

  /**
   * Pause or resume one of the athlete's routines. A paused routine keeps
   * everything else; triggers skip it until it's resumed.
   * @returns false when they have no routine with that ID.
   */
  async setPaused(userId: string, id: string, paused: boolean): Promise<boolean> {
    const updated = await this.db
      .update(routine)
      .set({ paused })
      .where(and(eq(routine.userId, userId), eq(routine.id, id)))
      .returning({ id: routine.id });
    return updated.length > 0;
  }

  /**
   * Delete one of the athlete's routines.
   * @returns false when they have no routine with that ID.
   */
  async delete(userId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(routine)
      .where(and(eq(routine.userId, userId), eq(routine.id, id)))
      .returning({ id: routine.id });
    return deleted.length > 0;
  }

  private sportsColumn(input: RoutineChanges): string | null {
    return input.trigger === 'activity_uploaded' ? JSON.stringify(input.sports) : null;
  }

  private waitColumn(input: RoutineChanges): boolean {
    return input.trigger === 'activity_uploaded' && input.waitForWhoop;
  }

  private async decryptAll(rows: (typeof routine.$inferSelect)[]): Promise<SavedRoutine[]> {
    const saved: SavedRoutine[] = [];
    for (const row of rows) {
      if (!isTrigger(row.trigger)) continue;
      const token = row.token === null ? '' : await this.decryptToken(row.id, row.token);
      saved.push({
        id: row.id,
        name: row.name,
        trigger: row.trigger,
        sports: row.trigger === 'activity_uploaded' ? parseSports(row.sports) : [],
        waitForWhoop: row.trigger === 'activity_uploaded' && row.waitForWhoop,
        paused: row.paused,
        quietHours: parseQuietHours(row.quietHoursStart, row.quietHoursEnd),
        url: row.url,
        token: token ?? '',
        needsSetup: row.url === null || row.token === null,
        tokenUnreadable: token === null,
      });
    }
    return saved;
  }

  /** A routine's token, or null when it can't be decrypted: one bad row mustn't break the rest. */
  private async decryptToken(id: string, data: string): Promise<string | null> {
    try {
      return await symmetricDecrypt({ key: this.secret, data });
    } catch (error) {
      logWarn('Routines', `Couldn't decrypt the token of routine ${id}; it needs a new one`, error);
      return null;
    }
  }
}
