import type { WhoopClient } from '../clients/whoop.js';
import { ApiError, ToolInputError } from '../errors/index.js';
import { DEFAULT_ROUTINE_SPORTS, MAX_ROUTINES, type RoutineTrigger } from '../users/routines.js';
import type { QuietHours } from '../users/quiet-hours.js';
import type { RoutineManager, RoutineOverview, RoutineStatus, SaveRoutineResult, TriggerProblem } from '../users/routine-manager.js';
import { parseTrainerRoadCalendarUrl } from '../users/settings.js';
import { validateRoutineFields } from '../web/routine-form.js';
import { parseActivityId, runRoutineNow, type RoutineRunNow } from '../web/routine-run.js';
import type { TokenSource } from '../web/intervals-check.js';
import { isCalendarFeed } from '../web/trainerroad-check.js';
import { routineSettingsUrl } from '../web/urls.js';

/** What the athlete-settings tools need, in sign-in mode. */
export interface SettingsToolsConfig {
  /** The athlete's routines. */
  routines: RoutineManager;
  /** The server's public URL (`BETTER_AUTH_URL`), for links to the settings pages. */
  baseUrl: string;
  /** Where Run now reads the athlete's Intervals.icu data. */
  intervals: { directory: TokenSource; athleteId: string };
  /** The athlete's TrainerRoad calendar feed. Saving or removing it rebuilds their tools. */
  trainerRoad: {
    save(url: string): Promise<void>;
    /** @returns whether there was one to remove. */
    remove(): Promise<boolean>;
  };
}

/** A routine, as the tools return it. */
export interface RoutineSummary {
  id: string;
  name: string;
  trigger: RoutineTrigger;
  sports?: string[];
  wait_for_whoop?: boolean;
  quiet_hours?: QuietHours;
  status: RoutineStatus;
  status_detail: string;
  last_run?: {
    at: string;
    outcome: 'started' | 'rejected' | 'failed' | 'skipped';
    activity_id?: string;
    date?: string;
    http_status?: number;
    retry_until?: string;
  };
  settings_url: string;
}

export interface CreateRoutineArgs {
  name: string;
  trigger: RoutineTrigger;
  sports?: string[];
  wait_for_whoop?: boolean;
  quiet_hours?: QuietHours | null;
}

export interface UpdateRoutineArgs {
  id: string;
  name?: string;
  trigger?: RoutineTrigger;
  sports?: string[];
  wait_for_whoop?: boolean;
  /** Null removes them; left out, they stay. */
  quiet_hours?: QuietHours | null;
}

/** Where each status leaves the routine, in words for the model. */
const STATUS_DETAIL: Record<RoutineStatus, string> = {
  active: 'Runs when its trigger fires.',
  paused: "Paused: nothing starts it until it's resumed.",
  needs_setup: "Not set up yet: the athlete has to add its trigger URL and token on its settings page. It won't run until they do.",
  token_unreadable: "Domestique can't read its saved token, so it won't run. The athlete has to paste the token again on its settings page.",
  whoop_not_linked: "Whoop isn't connected, so it won't run. The athlete can connect Whoop on the settings page.",
  trigger_unavailable: "Its trigger isn't available on this server anymore, so it won't run.",
};

/**
 * The athlete's Claude Code routines ("tasks" on /settings) and TrainerRoad
 * feed, for the MCP tools. Tools never take or return a routine's fire URL
 * or token: a new routine is a draft, and the athlete adds them on its page.
 */
export class SettingsTools {
  constructor(
    private readonly config: SettingsToolsConfig,
    private readonly whoop: WhoopClient | null
  ) {}

  private settingsUrl(): string {
    return `${this.config.baseUrl.replace(/\/+$/, '')}/settings`;
  }

  private routineUrl(id: string): string {
    return routineSettingsUrl(this.config.baseUrl, id);
  }

  private notFound(id: string): ToolInputError {
    return new ToolInputError(`The athlete has no routine with ID ${id}. Call list_routines for their routines and IDs.`);
  }

  private summary({ routine, status, lastRun }: RoutineOverview): RoutineSummary {
    const uploads = routine.trigger === 'activity_uploaded';
    return {
      id: routine.id,
      name: routine.name,
      trigger: routine.trigger,
      sports: uploads ? routine.sports : undefined,
      wait_for_whoop: uploads ? routine.waitForWhoop : undefined,
      quiet_hours: routine.quietHours ?? undefined,
      status,
      status_detail: STATUS_DETAIL[status],
      last_run: lastRun
        ? {
            at: lastRun.at,
            outcome: lastRun.outcome,
            activity_id: lastRun.activityId,
            date: lastRun.date,
            http_status: lastRun.status,
            retry_until: lastRun.retryUntil,
          }
        : undefined,
      settings_url: this.routineUrl(routine.id),
    };
  }

  private async overview(id: string): Promise<RoutineSummary> {
    const overview = await this.config.routines.overview(id);
    if (!overview) throw this.notFound(id);
    return this.summary(overview);
  }

  private triggerProblemText(problem: TriggerProblem): string {
    switch (problem) {
      case 'uploads_off':
        return "Routines for uploaded activities aren't available on this Domestique server. Use a Whoop trigger instead.";
      case 'whoop_off':
        return "Whoop isn't available on this Domestique server, so Whoop triggers can't be used. Use activity_uploaded instead.";
      case 'whoop_not_linked':
        return `The athlete hasn't connected Whoop, so Whoop triggers can't be used yet. They can connect it on ${this.settingsUrl()}, then try again.`;
    }
  }

  /** The saved routine, or the error that says what to change. */
  private saved(result: SaveRoutineResult, id: string | null): RoutineOverview['routine'] {
    switch (result.status) {
      case 'saved':
        return result.routine;
      case 'not_found':
        throw this.notFound(id ?? '');
      case 'limit':
        throw new ToolInputError(`The athlete already has ${MAX_ROUTINES} routines, the most they can have. Delete one first.`);
      case 'unavailable':
        throw new ToolInputError(this.triggerProblemText(result.problem));
      case 'no_token':
      case 'token_needed':
        // Tools never send a URL, so a token is never asked for.
        throw new ToolInputError(`Add the routine's trigger URL and token on ${id ? this.routineUrl(id) : this.settingsUrl()}.`);
    }
  }

  /** The athlete's routines, oldest first. */
  async listRoutines(): Promise<{ routines: RoutineSummary[]; max_routines: number; settings_url: string }> {
    const routines = await this.config.routines.list();
    return { routines: routines.map((r) => this.summary(r)), max_routines: MAX_ROUTINES, settings_url: this.settingsUrl() };
  }

  /** Add a routine with no URL or token yet; the athlete finishes it on its page. */
  async createRoutine(args: CreateRoutineArgs): Promise<{ routine: RoutineSummary; setup_url: string; next_step: string }> {
    const fields = validateRoutineFields({
      name: args.name,
      trigger: args.trigger,
      sports: args.sports ?? DEFAULT_ROUTINE_SPORTS,
      waitForWhoop: args.wait_for_whoop ?? true,
      quietHours: args.quiet_hours ?? null,
    });
    if (typeof fields === 'string') throw new ToolInputError(fields);
    const routine = this.saved(await this.config.routines.save(null, fields), null);
    const setupUrl = this.routineUrl(routine.id);
    return {
      routine: await this.overview(routine.id),
      setup_url: setupUrl,
      next_step: `Give the athlete this link: ${setupUrl}. There they paste the trigger URL and token from the routine's API trigger in Claude Code. The routine won't run until they do.`,
    };
  }

  /** Change a routine's name, trigger, sports, waiting for Whoop or quiet hours; the rest stays. */
  async updateRoutine(args: UpdateRoutineArgs): Promise<{ routine: RoutineSummary }> {
    const before = await this.config.routines.get(args.id);
    if (!before) throw this.notFound(args.id);
    const fields = validateRoutineFields({
      name: args.name ?? before.name,
      trigger: args.trigger ?? before.trigger,
      // A routine that's becoming an upload routine starts from the usual sports.
      sports: args.sports ?? (before.trigger === 'activity_uploaded' ? before.sports : DEFAULT_ROUTINE_SPORTS),
      waitForWhoop: args.wait_for_whoop ?? (before.trigger === 'activity_uploaded' ? before.waitForWhoop : true),
      quietHours: args.quiet_hours === undefined ? before.quietHours : args.quiet_hours,
    });
    if (typeof fields === 'string') throw new ToolInputError(fields);
    this.saved(await this.config.routines.save(args.id, fields), args.id);
    return { routine: await this.overview(args.id) };
  }

  /** Pause or resume a routine. */
  async setRoutinePaused(id: string, paused: boolean): Promise<{ routine: RoutineSummary }> {
    if (!(await this.config.routines.setPaused(id, paused))) throw this.notFound(id);
    return { routine: await this.overview(id) };
  }

  /** Delete a routine. The routine itself stays in Claude Code. */
  async deleteRoutine(id: string): Promise<{ deleted: true; id: string }> {
    if (!(await this.config.routines.delete(id))) throw this.notFound(id);
    return { deleted: true, id };
  }

  /**
   * Start a routine now, even if it already ran for that activity or day:
   * for an activity (or the latest one) or the latest scored sleep.
   */
  async runRoutine(args: { id: string; activity_id?: string }): Promise<{ started: true; activity_id?: string; date?: string; message: string }> {
    const routine = await this.config.routines.get(args.id);
    if (!routine) throw this.notFound(args.id);
    if (routine.needsSetup || routine.url === null) {
      throw new ToolInputError(`This routine isn't set up yet. The athlete has to add its trigger URL and token on ${this.routineUrl(routine.id)} first.`);
    }
    if (routine.tokenUnreadable) {
      throw new ToolInputError(`Domestique can't read this routine's saved token. The athlete has to paste it again on ${this.routineUrl(routine.id)}.`);
    }
    const raw = args.activity_id?.trim();
    const activityId = raw ? parseActivityId(raw) : null;
    if (raw && !activityId) {
      throw new ToolInputError('activity_id must be an Intervals.icu activity ID like i12345678, or its intervals.icu link. Omit it for the latest activity.');
    }
    if (activityId && routine.trigger !== 'activity_uploaded') {
      throw new ToolInputError('Only routines for uploaded activities take activity_id. Omit it: this routine runs for the latest scored sleep.');
    }

    const result = await runRoutineNow(
      { ...this.config.intervals, whoop: async () => this.whoop },
      { ...routine, url: routine.url },
      activityId
    );
    if (result.status === 'started') {
      return { started: true, activity_id: result.activityId, message: `${routine.name} started for activity ${result.activityId}.` };
    }
    if (result.status === 'started_day') {
      return { started: true, date: result.date, message: `${routine.name} started for ${result.date}.` };
    }
    throw this.runError(result, routine.trigger, routine.id);
  }

  private runError(result: Exclude<RoutineRunNow, { status: 'started' | 'started_day' }>, trigger: RoutineTrigger, id: string): ApiError {
    const scored = trigger === 'whoop_recovery' ? 'recovery' : 'sleep';
    const operation = { operation: 'run routine', resource: `routine ${id}` };
    switch (result.status) {
      case 'no_activities':
        return new ToolInputError('The athlete has no activities in the last 90 days. Pass activity_id.');
      case 'not_found':
        return new ToolInputError(`Activity ${result.activityId} isn't one of the athlete's Intervals.icu activities. Check the ID.`);
      case 'strava':
        return new ToolInputError(`Activity ${result.activityId} was imported from Strava, so its data can't be read. Pick another activity.`);
      case 'no_access':
        return new ApiError(
          `Domestique can't read the athlete's Intervals.icu data anymore. They can reconnect Intervals.icu on ${this.settingsUrl()}.`,
          'authorization', false, operation, 'intervals'
        );
      case 'unreachable':
        return new ApiError("Couldn't reach Intervals.icu.", 'service_unavailable', true, operation, 'intervals');
      case 'no_whoop':
        return new ToolInputError(`The athlete hasn't connected Whoop. They can connect it on ${this.settingsUrl()}.`);
      case 'not_scored':
        return new ToolInputError(`Whoop hasn't scored a ${scored} yet. Try again after it does.`);
      case 'whoop_unreachable':
        return new ApiError("Couldn't reach Whoop.", 'service_unavailable', true, operation, 'whoop');
      case 'rejected': {
        const fix =
          result.httpStatus === 401 || result.httpStatus === 403
            ? 'rejected its token. The athlete has to paste a new token'
            : result.httpStatus === 404
              ? "wasn't found. The athlete has to check its trigger URL"
              : `refused the request (HTTP ${result.httpStatus}). The athlete has to check its trigger URL and token`;
        return new ApiError(`The routine ${fix} on ${this.routineUrl(id)}.`, 'authorization', false, operation, 'routine', result.httpStatus);
      }
      case 'failed':
        return new ApiError(
          `The routine didn't start${result.httpStatus ? ` (HTTP ${result.httpStatus})` : ': it didn\'t answer'}.`,
          'service_unavailable', true, operation, 'routine', result.httpStatus
        );
    }
  }

  /** Save the athlete's TrainerRoad calendar feed, after checking it's a calendar. */
  async setTrainerRoadCalendar(url: string): Promise<{ saved: true; message: string }> {
    const parsed = parseTrainerRoadCalendarUrl(url);
    if (!parsed) throw new ToolInputError("That isn't a TrainerRoad calendar link. It starts with https://www.trainerroad.com/.");
    if (!(await isCalendarFeed(parsed))) {
      throw new ToolInputError(
        "TrainerRoad didn't return a calendar for that link. The athlete can copy it again from the Connections page in TrainerRoad."
      );
    }
    await this.config.trainerRoad.save(parsed);
    return {
      saved: true,
      message: 'TrainerRoad calendar saved. Its workouts show up from the next tool call; TrainerRoad-only tools like sync_trainerroad_runs appear once the app reloads its tools.',
    };
  }

  /** Remove the athlete's TrainerRoad calendar feed. */
  async removeTrainerRoadCalendar(): Promise<{ removed: boolean; message: string }> {
    const removed = await this.config.trainerRoad.remove();
    return {
      removed,
      message: removed ? 'TrainerRoad calendar removed.' : "The athlete didn't have a TrainerRoad calendar saved.",
    };
  }
}
