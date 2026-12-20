import type { StrideActivity } from '../clients/stride.js';
import { strideLocal, strideSport } from './stride-values.js';
import type { ActivityType } from '../types/index.js';

/** How far apart a Stride recording and an Intervals.icu activity may start and still be the same session. */
export const RECORDING_MATCH_MINUTES = 10;

/** The parts of a completed Intervals.icu activity the matching reads. */
export interface ActivityToMatch {
  /** Start in the athlete's home time zone, ISO 8601 with offset (or without). */
  start_time: string;
  /** Start on the clock where the activity took place, when that differs (travel). */
  local_start_time?: string;
  activity_type?: ActivityType;
  name?: string;
}

/** Minutes between two local wall-clock times (`YYYY-MM-DDTHH:MM:SS`). */
function minutesApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a.slice(0, 19)}Z`) - Date.parse(`${b.slice(0, 19)}Z`)) / 60_000;
}

function sameSport(activity: ActivityToMatch, session: StrideActivity): boolean {
  const sport = strideSport(session.type);
  return sport !== undefined && sport === activity.activity_type;
}

function namesOverlap(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.includes(y) || y.includes(x);
}

/**
 * The activity's start as Stride would show it: the wall clock where it took
 * place. `start_time` is in the athlete's home zone, so while travelling it's
 * hours off Stride's times; `local_start_time` is set then.
 */
export function strideWallClock(activity: ActivityToMatch): string {
  return (activity.local_start_time ?? activity.start_time).slice(0, 19);
}

/**
 * Stride's own recording of a completed activity: the session of the same
 * sport that started within a few minutes of it, compared on the local wall
 * clock where both took place, so travel doesn't throw it off.
 */
export function findStrideRecording(activity: ActivityToMatch, sessions: StrideActivity[]): StrideActivity | null {
  const start = strideWallClock(activity);
  let best: { session: StrideActivity; minutes: number } | null = null;
  for (const session of sessions) {
    const started = strideLocal(session.started_at);
    if (!started || !sameSport(activity, session)) continue;
    const minutes = minutesApart(started, start);
    if (minutes <= RECORDING_MATCH_MINUTES && (!best || minutes < best.minutes)) best = { session, minutes };
  }
  return best?.session ?? null;
}

/**
 * The planned Stride session a completed activity carried out, or null.
 *
 * When Stride has the recording and it's a planned session, that's the one:
 * Stride paired them itself. Otherwise (a Garmin recording Stride won't
 * share, or one it hasn't paired) it's the planned session of the same sport
 * that day that nothing else completed, preferring one whose name matches,
 * then the one planned closest to when the activity started.
 */
export function findPlannedSession(activity: ActivityToMatch, sessions: StrideActivity[]): StrideActivity | null {
  const recording = findStrideRecording(activity, sessions);
  if (recording) return recording.planned_at ? recording : null;

  const start = strideWallClock(activity);
  const date = start.slice(0, 10);
  const open = sessions.filter((session) => {
    const planned = strideLocal(session.planned_at);
    return (
      planned !== null &&
      planned.slice(0, 10) === date &&
      sameSport(activity, session) &&
      (!session.started_at || session.recording_withheld === true)
    );
  });
  open.sort((a, b) => {
    const named = Number(namesOverlap(b.name, activity.name)) - Number(namesOverlap(a.name, activity.name));
    if (named !== 0) return named;
    return minutesApart(strideLocal(a.planned_at)!, start) - minutesApart(strideLocal(b.planned_at)!, start);
  });
  return open[0] ?? null;
}
