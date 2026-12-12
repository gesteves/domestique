import { clearRoutineRun, lastRoutineRuns, type RoutineRun } from '../webhooks/routine-last-run.js';
import type { RoutineChanges, RoutineStore, RoutineTrigger, SavedRoutine } from './routines.js';
import type { UserSettingsStore } from './settings.js';

/**
 * Why a trigger can't be picked: uploads need the Intervals.icu webhook on
 * this server; Whoop's triggers need Whoop on this server and linked.
 */
export type TriggerProblem = 'uploads_off' | 'whoop_off' | 'whoop_not_linked';

/**
 * Where a routine stands, the way /settings shows it: the first thing that
 * keeps it from running, or `active`.
 */
export type RoutineStatus = 'active' | 'paused' | 'needs_setup' | 'token_unreadable' | 'whoop_not_linked' | 'trigger_unavailable';

/** A routine with its status and latest run. */
export interface RoutineOverview {
  routine: SavedRoutine;
  status: RoutineStatus;
  lastRun: RoutineRun | null;
}

export type SaveRoutineResult =
  | { status: 'saved'; routine: SavedRoutine }
  /** No routine of this athlete's has that ID. */
  | { status: 'not_found' }
  /** The athlete already has as many routines as they can. */
  | { status: 'limit' }
  /** A new routine with a URL but no token. */
  | { status: 'no_token' }
  /**
   * A new URL for a routine whose saved token can't be used (unreadable, or
   * none yet): it needs a token too.
   */
  | { status: 'token_needed' }
  | { status: 'unavailable'; problem: TriggerProblem };

export interface RoutineManagerOptions {
  routines: Pick<RoutineStore, 'list' | 'get' | 'create' | 'update' | 'setPaused' | 'delete'>;
  settings: Pick<UserSettingsStore, 'whoopUserId'>;
  userId: string;
  /** Whether this server takes the Intervals.icu webhook (`INTERVALS_WEBHOOK_SECRET`). */
  uploadsAvailable: boolean;
  /** Whether this server has a Whoop app. */
  whoopAvailable: boolean;
}

/**
 * One athlete's routines, with the rules /settings and the MCP tools share:
 * which triggers they can pick, the limit, and when a change starts over
 * with no record of the last run. It returns what happened; the callers
 * put it in words.
 */
export class RoutineManager {
  constructor(private readonly options: RoutineManagerOptions) {}

  private get userId(): string {
    return this.options.userId;
  }

  private async whoopLinked(): Promise<boolean> {
    return (await this.options.settings.whoopUserId(this.userId)) !== null;
  }

  /** Why the athlete can't pick a trigger, or null when they can. */
  async triggerProblem(trigger: RoutineTrigger, whoopLinked?: boolean): Promise<TriggerProblem | null> {
    if (trigger === 'activity_uploaded') return this.options.uploadsAvailable ? null : 'uploads_off';
    if (!this.options.whoopAvailable) return 'whoop_off';
    return (whoopLinked ?? (await this.whoopLinked())) ? null : 'whoop_not_linked';
  }

  /** The athlete's routines, oldest first, each with its status and latest run. */
  async list(): Promise<RoutineOverview[]> {
    const [routines, whoopLinked] = await Promise.all([this.options.routines.list(this.userId), this.whoopLinked()]);
    const runs = await lastRoutineRuns(routines.map((r) => r.id));
    return Promise.all(
      routines.map(async (routine) => ({
        routine,
        status: await this.status(routine, whoopLinked),
        lastRun: runs.get(routine.id) ?? null,
      }))
    );
  }

  /** One routine with its status and latest run, or null when the athlete has none with that ID. */
  async overview(id: string): Promise<RoutineOverview | null> {
    const routine = await this.options.routines.get(this.userId, id);
    if (!routine) return null;
    const runs = await lastRoutineRuns([routine.id]);
    return { routine, status: await this.status(routine, await this.whoopLinked()), lastRun: runs.get(routine.id) ?? null };
  }

  /** One of the athlete's routines, or null. */
  get(id: string): Promise<SavedRoutine | null> {
    return this.options.routines.get(this.userId, id);
  }

  private async status(routine: SavedRoutine, whoopLinked: boolean): Promise<RoutineStatus> {
    if (routine.paused) return 'paused';
    if (routine.needsSetup) return 'needs_setup';
    if (routine.tokenUnreadable) return 'token_unreadable';
    const problem = await this.triggerProblem(routine.trigger, whoopLinked);
    if (problem === 'whoop_not_linked') return 'whoop_not_linked';
    return problem ? 'trigger_unavailable' : 'active';
  }

  /**
   * Add a routine (`id` null) or change one. With no URL, a new routine is a
   * draft the athlete finishes on its page, and a change keeps the saved URL
   * and token. A routine keeps a trigger it already has, even one that's
   * since become unavailable. A new trigger, URL or token clears the record
   * of the last run, so an old rejection doesn't linger.
   */
  async save(id: string | null, changes: RoutineChanges): Promise<SaveRoutineResult> {
    const before = id ? await this.get(id) : null;
    if (id && !before) return { status: 'not_found' };
    if (before && changes.url && !changes.token && (before.tokenUnreadable || before.needsSetup)) {
      return { status: 'token_needed' };
    }
    if (before?.trigger !== changes.trigger) {
      const problem = await this.triggerProblem(changes.trigger);
      if (problem) return { status: 'unavailable', problem };
    }

    let savedId: string;
    if (before) {
      if (!(await this.options.routines.update(this.userId, before.id, changes))) return { status: 'not_found' };
      const newUrl = Boolean(changes.url) && changes.url !== before.url;
      const newToken = Boolean(changes.token) && changes.token !== before.token;
      if (before.trigger !== changes.trigger || newUrl || newToken) await clearRoutineRun(before.id);
      savedId = before.id;
    } else {
      const created = await this.options.routines.create(this.userId, changes);
      if (created.status !== 'created') return created;
      savedId = created.id;
    }
    const routine = await this.get(savedId);
    return routine ? { status: 'saved', routine } : { status: 'not_found' };
  }

  /**
   * Pause or resume a routine.
   * @returns the routine, or null when the athlete has none with that ID.
   */
  async setPaused(id: string, paused: boolean): Promise<SavedRoutine | null> {
    if (!(await this.options.routines.setPaused(this.userId, id, paused))) return null;
    return this.get(id);
  }

  /**
   * Delete a routine and the record of its last run.
   * @returns false when the athlete has no routine with that ID.
   */
  async delete(id: string): Promise<boolean> {
    if (!(await this.options.routines.delete(this.userId, id))) return false;
    await clearRoutineRun(id);
    return true;
  }
}
