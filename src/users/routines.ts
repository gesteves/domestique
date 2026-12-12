import { and, asc, count, eq, sql } from 'drizzle-orm';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { Database } from '../db/index.js';
import { routine } from '../db/schema.js';
import { DEFAULT_TASK_SPORTS, sortSports } from './activity-types.js';

/** What starts a routine. */
export type RoutineTrigger = 'activity_uploaded' | 'whoop_recovery' | 'whoop_sleep';

export const ROUTINE_TRIGGERS: readonly RoutineTrigger[] = ['activity_uploaded', 'whoop_recovery', 'whoop_sleep'];

/**
 * What a new activity routine runs for, and what the analysis always ran
 * for: every kind of ride, run and swim (Intervals.icu activity types, from
 * users/activity-types.ts).
 */
export const DEFAULT_ROUTINE_SPORTS: readonly string[] = DEFAULT_TASK_SPORTS;

/** How many routines one athlete can have. */
export const MAX_ROUTINES = 10;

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
  /** The fire URL. */
  url: string;
  token: string;
}

/** A routine's fields, as the settings form sends them. */
export interface RoutineInput {
  name: string;
  trigger: RoutineTrigger;
  sports: string[];
  waitForWhoop: boolean;
  url: string;
  /** Required for a new routine; on an update, blank keeps the saved one. */
  token?: string;
}

export type CreateRoutineResult = { status: 'created'; id: string } | { status: 'limit' } | { status: 'no_token' };

function isTrigger(value: string): value is RoutineTrigger {
  return (ROUTINE_TRIGGERS as readonly string[]).includes(value);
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

  /** The athlete's routines that a trigger starts: those with the trigger that aren't paused. */
  async withTrigger(userId: string, trigger: RoutineTrigger): Promise<SavedRoutine[]> {
    return (await this.list(userId)).filter((r) => r.trigger === trigger && !r.paused);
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

  /** Add a routine, unless the athlete already has {@link MAX_ROUTINES}. */
  async create(userId: string, input: RoutineInput): Promise<CreateRoutineResult> {
    if (!input.token) return { status: 'no_token' };
    const [{ total }] = await this.db.select({ total: count() }).from(routine).where(eq(routine.userId, userId));
    if (total >= MAX_ROUTINES) return { status: 'limit' };
    const token = await symmetricEncrypt({ key: this.secret, data: input.token });
    const [row] = await this.db
      .insert(routine)
      .values({
        userId,
        name: input.name,
        trigger: input.trigger,
        sports: this.sportsColumn(input),
        waitForWhoop: this.waitColumn(input),
        url: input.url,
        token,
      })
      .returning({ id: routine.id });
    return { status: 'created', id: row.id };
  }

  /**
   * Change one of the athlete's routines. A blank token keeps the saved one.
   * @returns false when they have no routine with that ID.
   */
  async update(userId: string, id: string, input: RoutineInput): Promise<boolean> {
    const values: Partial<typeof routine.$inferInsert> = {
      name: input.name,
      trigger: input.trigger,
      sports: this.sportsColumn(input),
      waitForWhoop: this.waitColumn(input),
      url: input.url,
    };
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

  private sportsColumn(input: RoutineInput): string | null {
    return input.trigger === 'activity_uploaded' ? JSON.stringify(input.sports) : null;
  }

  private waitColumn(input: RoutineInput): boolean {
    return input.trigger === 'activity_uploaded' && input.waitForWhoop;
  }

  private async decryptAll(rows: (typeof routine.$inferSelect)[]): Promise<SavedRoutine[]> {
    const saved: SavedRoutine[] = [];
    for (const row of rows) {
      if (!isTrigger(row.trigger)) continue;
      saved.push({
        id: row.id,
        name: row.name,
        trigger: row.trigger,
        sports: row.trigger === 'activity_uploaded' ? parseSports(row.sports) : [],
        waitForWhoop: row.trigger === 'activity_uploaded' && row.waitForWhoop,
        paused: row.paused,
        url: row.url,
        token: await symmetricDecrypt({ key: this.secret, data: row.token }),
      });
    }
    return saved;
  }
}

/**
 * Validate a Claude Code routine fire URL. Only the Anthropic API is
 * accepted, since the server POSTs the routine's token to it.
 * @returns the normalized URL, or null when it isn't one.
 */
export function parseRoutineUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.anthropic.com' || !url.pathname.endsWith('/fire')) return null;
  return url.toString();
}
