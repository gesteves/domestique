import { IntervalsApiError } from '../errors/index.js';
import { isPermanentFireError, RoutineApiError, RoutineClient, type RoutineConfig } from '../clients/routine.js';
import type { WhoopClient } from '../clients/whoop.js';
import type { RoutineTrigger } from '../users/routines.js';
import { activityUploadedMessage, whoopRecoveryMessage, whoopSleepMessage } from '../webhooks/routine-messages.js';
import { formatYMDFromOffset } from '../utils/tz.js';
import { logWarn } from '../utils/logger.js';
import { intervalsClientFor, isAccessDenied, withTimeout, type TokenSource } from './intervals-check.js';

/** What happened when the athlete ran one of their routines from /settings. */
export type RoutineRunNow =
  | { status: 'started'; activityId: string }
  /** A daily routine started for the day of the latest scored sleep. */
  | { status: 'started_day'; date: string }
  /** No activity ID given, and none in the last 90 days. */
  | { status: 'no_activities' }
  /** The activity doesn't exist or isn't the athlete's own. */
  | { status: 'not_found'; activityId: string }
  /** A Strava import: its data isn't in the API, so the routine couldn't read it. */
  | { status: 'strava'; activityId: string }
  /** Domestique can't read the athlete's Intervals.icu data anymore. */
  | { status: 'no_access' }
  | { status: 'unreachable' }
  /** A Whoop routine, but the athlete hasn't linked Whoop. */
  | { status: 'no_whoop' }
  /** Whoop has no scored main sleep (or its recovery) yet. */
  | { status: 'not_scored' }
  | { status: 'whoop_unreachable' }
  /** The routine refused the request (bad token or URL). */
  | { status: 'rejected'; httpStatus: number }
  /** The routine didn't answer, or failed in a way worth trying again. */
  | { status: 'failed'; httpStatus?: number };

/** Where a run gets the athlete's data. */
export interface RoutineRunSources {
  directory: TokenSource;
  athleteId: string;
  /** The athlete's Whoop client, or null when they haven't linked Whoop. */
  whoop: () => Promise<Pick<WhoopClient, 'getLatestMainSleep' | 'getRecoveryForCycle'> | null>;
}

const ACTIVITY_URL = /^https?:\/\/(?:www\.)?intervals\.icu\/activities\/([^/?#]+)/i;

/**
 * An activity ID from what the athlete typed: the ID itself (`i12345678`)
 * or the activity's Intervals.icu URL.
 * @returns null when it's neither.
 */
export function parseActivityId(input: string): string | null {
  const trimmed = input.trim();
  const id = ACTIVITY_URL.exec(trimmed)?.[1] ?? trimmed;
  return /^i?\d+$/i.test(id) ? id.toLowerCase() : null;
}

/**
 * Start one of the athlete's routines now. An activity routine runs for
 * `activityId`, or their latest activity when it's null; a Whoop routine
 * runs for their latest scored sleep (or its recovery). Unlike a webhook,
 * this runs even when the routine already ran for it, and records nothing:
 * it's for trying out changes to the routine.
 */
export async function runRoutineNow(
  sources: RoutineRunSources,
  routine: RoutineConfig & { trigger: RoutineTrigger },
  activityId: string | null
): Promise<RoutineRunNow> {
  const prepared = routine.trigger === 'activity_uploaded' ? await prepareActivity(sources, activityId) : await prepareDay(sources, routine.trigger);
  if ('status' in prepared) return prepared;

  try {
    await new RoutineClient(routine).fire(prepared.text, prepared.resource);
    return prepared.started;
  } catch (error) {
    if (isPermanentFireError(error)) return { status: 'rejected', httpStatus: error.statusCode };
    logWarn('Settings', `Routine didn't start for ${prepared.resource}: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 'failed', httpStatus: error instanceof RoutineApiError ? error.statusCode : undefined };
  }
}

/** A message ready to fire, or why there's none. */
type Prepared =
  | { text: string; resource: string; started: Extract<RoutineRunNow, { status: 'started' | 'started_day' }> }
  | Exclude<RoutineRunNow, { status: 'started' | 'started_day' }>;

/** Whether the athlete's token can still read their own activities. */
async function canListActivities(intervals: NonNullable<Awaited<ReturnType<typeof intervalsClientFor>>>): Promise<boolean> {
  try {
    await withTimeout(intervals.getLatestActivityId());
    return true;
  } catch {
    return false;
  }
}

async function prepareActivity(sources: RoutineRunSources, activityId: string | null): Promise<Prepared> {
  const intervals = await intervalsClientFor(sources.directory, sources.athleteId);
  if (!intervals) return { status: 'no_access' };
  try {
    const id = activityId ?? (await withTimeout(intervals.getLatestActivityId()));
    if (!id) return { status: 'no_activities' };
    const activity = await withTimeout(intervals.getOwnActivitySummary(id));
    if (!activity) return { status: 'not_found', activityId: id };
    if (activity.unavailable) return { status: 'strava', activityId: id };
    const clock = { now: Date.now(), timezone: await intervals.getAthleteTimezone() };
    return { text: activityUploadedMessage(activity, clock), resource: `activity ${id}`, started: { status: 'started', activityId: id } };
  } catch (error) {
    if (activityId && error instanceof IntervalsApiError && error.statusCode === 404) {
      return { status: 'not_found', activityId };
    }
    // Someone else's private activity answers 403 too: if the athlete can
    // still list their own, it's the ID, not their access.
    if (activityId && error instanceof IntervalsApiError && error.statusCode === 403 && (await canListActivities(intervals))) {
      return { status: 'not_found', activityId };
    }
    if (isAccessDenied(error)) return { status: 'no_access' };
    logWarn('Settings', `Couldn't look up the activity to run the routine for: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 'unreachable' };
  }
}

async function prepareDay(sources: RoutineRunSources, trigger: Exclude<RoutineTrigger, 'activity_uploaded'>): Promise<Prepared> {
  const whoop = await sources.whoop();
  if (!whoop) return { status: 'no_whoop' };
  try {
    const sleep = await withTimeout(whoop.getLatestMainSleep());
    if (!sleep) return { status: 'not_scored' };
    if (trigger === 'whoop_recovery' && !(await withTimeout(whoop.getRecoveryForCycle(sleep.cycle_id)))) {
      return { status: 'not_scored' };
    }
    const date = formatYMDFromOffset(sleep.end, sleep.timezone_offset);
    const scored = { date, sleepId: String(sleep.id), cycleId: String(sleep.cycle_id) };
    const clock = { now: Date.now(), timezone: await athleteTimezone(sources) };
    return {
      text: trigger === 'whoop_recovery' ? whoopRecoveryMessage(scored, clock) : whoopSleepMessage(scored, clock),
      resource: date,
      started: { status: 'started_day', date },
    };
  } catch (error) {
    logWarn('Settings', `Couldn't read Whoop to run the routine: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 'whoop_unreachable' };
  }
}

/**
 * The athlete's Intervals.icu timezone, for a Whoop routine's message. Falls
 * back to UTC, as the tools do, so an Intervals.icu problem doesn't stop a
 * Whoop routine.
 */
async function athleteTimezone(sources: RoutineRunSources): Promise<string> {
  try {
    const intervals = await intervalsClientFor(sources.directory, sources.athleteId);
    return intervals ? await withTimeout(intervals.getAthleteTimezone()) : 'UTC';
  } catch {
    return 'UTC';
  }
}
