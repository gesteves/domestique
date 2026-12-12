'use server';

import { revalidatePath } from 'next/cache.js';
import { redirect } from 'next/navigation.js';
import { getConfig } from '../auth/middleware.js';
import { parseTrainerRoadCalendarUrl } from '../users/settings.js';
import { MAX_ROUTINES, type RoutineTrigger } from '../users/routines.js';
import { clearRoutineRun } from '../webhooks/routine-last-run.js';
import { logWarn } from '../utils/logger.js';
import { readRoutineForm } from './routine-form.js';
import { parseActivityId, runRoutineNow, type RoutineRunNow } from './routine-run.js';
import { currentViewer, webServices } from './session.js';
import { addMissingWhoopFields } from './whoop-fields.js';

export interface SettingsFormState {
  error: string | null;
  saved: boolean;
}

const FEED_CHECK_TIMEOUT_MS = 10_000;
/** Enough of the feed to see how it starts. */
const FEED_CHECK_BYTES = 1024;

/**
 * The web services and the signed-in athlete. Someone signed out (or whose
 * invite was withdrawn) mid-visit is sent to sign in, not shown an error.
 */
async function requireViewer() {
  const web = webServices();
  const viewer = await currentViewer();
  if (!web || !viewer) redirect('/login');
  return { web, viewer };
}

/** After a change: rebuild the athlete's tools and re-render the page. */
function changed(web: NonNullable<ReturnType<typeof webServices>>, principalKey: string) {
  web.invalidate(principalKey);
  revalidatePath('/settings');
}

/** Whether a URL serves an iCalendar feed. Only its first bytes are read: a feed can be large. */
async function isCalendarFeed(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FEED_CHECK_TIMEOUT_MS) });
    if (!response.ok || !response.body) return false;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let head = '';
    while (head.length < FEED_CHECK_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      head += decoder.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});
    return head.trimStart().startsWith('BEGIN:VCALENDAR');
  } catch (error) {
    logWarn('Settings', `TrainerRoad feed check failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Save the TrainerRoad calendar feed URL, after checking it's a calendar. */
export async function saveTrainerRoadCalendar(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const url = parseTrainerRoadCalendarUrl(String(form.get('calendarUrl') ?? ''));
  if (!url) {
    return { saved: false, error: "That isn't a TrainerRoad calendar link. It starts with https://www.trainerroad.com/." };
  }
  if (!(await isCalendarFeed(url))) {
    return { saved: false, error: "TrainerRoad didn't return a calendar for that link. Copy it again from the Connections page in TrainerRoad and paste it here." };
  }
  await web.settings.setTrainerRoadCalendarUrl(viewer.userId, url);
  changed(web, viewer.principal.key);
  return { saved: true, error: null };
}

/** Remove the TrainerRoad calendar. */
export async function removeTrainerRoadCalendar(): Promise<void> {
  const { web, viewer } = await requireViewer();
  await web.settings.setTrainerRoadCalendarUrl(viewer.userId, null);
  changed(web, viewer.principal.key);
}

/** Why a trigger can't be used by this athlete on this server, or null when it can. */
async function triggerUnavailable(
  web: Awaited<ReturnType<typeof requireViewer>>['web'],
  userId: string,
  trigger: RoutineTrigger
): Promise<string | null> {
  if (trigger === 'activity_uploaded') {
    return getConfig().intervalsWebhookSecret ? null : "Tasks for uploads aren't available on this server. Pick another trigger.";
  }
  if (!web.whoopConnect) return "Whoop isn't available on this server. Pick another trigger.";
  return (await web.settings.whoopUserId(userId)) === null ? 'Connect Whoop first, then add this task.' : null;
}

/** Add a task, or (with `routineId`) change one. On an edit, a blank token keeps the saved one. */
export async function saveRoutine(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const input = readRoutineForm(form);
  if (typeof input === 'string') return { saved: false, error: input };
  const routineId = String(form.get('routineId') ?? '');
  const before = routineId ? await web.routines.get(viewer.userId, routineId) : null;
  if (routineId && !before) return { saved: false, error: 'This task was deleted. Reload the page.' };
  if (before?.tokenUnreadable && !input.token) {
    return { saved: false, error: "Domestique can't read the saved token. Paste the trigger's token again." };
  }

  // A task keeps a trigger it already has, even one that's since become unavailable.
  if (before?.trigger !== input.trigger) {
    const unavailable = await triggerUnavailable(web, viewer.userId, input.trigger);
    if (unavailable) return { saved: false, error: unavailable };
  }

  if (before) {
    await web.routines.update(viewer.userId, before.id, input);
    // A new trigger, URL or token starts with a clean slate, not an old rejection.
    if (before.trigger !== input.trigger || before.url !== input.url || (input.token && input.token !== before.token)) {
      await clearRoutineRun(before.id);
    }
  } else {
    const created = await web.routines.create(viewer.userId, input);
    if (created.status === 'limit') {
      return { saved: false, error: `You can have up to ${MAX_ROUTINES} tasks. Delete one to add another.` };
    }
    if (created.status === 'no_token') return { saved: false, error: "Add the trigger's token." };
  }
  revalidatePath('/settings');
  return { saved: true, error: null };
}

/** Pause a task (`paused=true`) or resume it (`paused=false`). */
export async function setRoutinePaused(form: FormData): Promise<void> {
  const { web, viewer } = await requireViewer();
  const routineId = String(form.get('routineId') ?? '');
  if (routineId) await web.routines.setPaused(viewer.userId, routineId, form.get('paused') === 'true');
  revalidatePath('/settings');
}

/** Delete a task. */
export async function deleteRoutine(form: FormData): Promise<void> {
  const { web, viewer } = await requireViewer();
  const routineId = String(form.get('routineId') ?? '');
  if (routineId && (await web.routines.delete(viewer.userId, routineId))) await clearRoutineRun(routineId);
  revalidatePath('/settings');
}

export interface RunRoutineFormState {
  error: string | null;
  /** Intervals.icu refused the athlete's token: offer to reconnect. */
  needsPermission: boolean;
  /** What the task started for. */
  started: { activityId: string; latest: boolean } | { date: string } | null;
}

/** Why running a task now didn't work, in words. */
function runRoutineError(result: Exclude<RoutineRunNow, { status: 'started' | 'started_day' }>, trigger: RoutineTrigger): string {
  const scored = trigger === 'whoop_recovery' ? 'recovery' : 'sleep';
  switch (result.status) {
    case 'no_activities':
      return 'No activities in the last 90 days. Enter an activity ID.';
    case 'not_found':
      return `Activity ${result.activityId} isn't one of your Intervals.icu activities. Check the ID.`;
    case 'strava':
      return `Activity ${result.activityId} was imported from Strava, so its data can't be read. Pick another activity.`;
    case 'no_access':
      return "Domestique can't read your Intervals.icu data anymore. Reconnect Intervals.icu, then try again.";
    case 'unreachable':
      return "Couldn't reach Intervals.icu. Try again.";
    case 'no_whoop':
      return 'Connect Whoop to run this task.';
    case 'not_scored':
      return `Whoop hasn't scored a ${scored} yet. Try again after it does.`;
    case 'whoop_unreachable':
      return "Couldn't reach Whoop. Try again.";
    case 'rejected':
      if (result.httpStatus === 401 || result.httpStatus === 403) return 'The task rejected its token. Paste a new token under Edit.';
      if (result.httpStatus === 404) return "The task wasn't found. Check its trigger URL under Edit.";
      return `The task refused the request (HTTP ${result.httpStatus}). Check it under Edit.`;
    case 'failed':
      return result.httpStatus ? `The task didn't start (HTTP ${result.httpStatus}). Try again.` : "The task didn't answer. Try again.";
  }
}

/**
 * Start a task now, even if it already ran for that activity or day: for
 * trying out changes. An activity task runs for the ID in the form, or the
 * latest activity when it's blank.
 */
export async function runRoutine(_prev: RunRoutineFormState, form: FormData): Promise<RunRoutineFormState> {
  const { web, viewer } = await requireViewer();
  const routine = await web.routines.get(viewer.userId, String(form.get('routineId') ?? ''));
  if (!routine) return { error: 'This task was deleted. Reload the page.', needsPermission: false, started: null };
  if (routine.tokenUnreadable) {
    return { error: "Domestique can't read this task's saved token. Paste a new token under Edit.", needsPermission: false, started: null };
  }

  const input = String(form.get('activityId') ?? '').trim();
  const activityId = input ? parseActivityId(input) : null;
  if (input && !activityId) {
    return {
      error: "That isn't an activity ID. Enter one like i12345678, or leave it blank for your latest activity.",
      needsPermission: false,
      started: null,
    };
  }

  const result = await runRoutineNow(
    {
      directory: web.directory,
      athleteId: viewer.principal.athleteId,
      whoop: async () => ((await web.settings.whoopUserId(viewer.userId)) === null ? null : web.whoopFor(viewer.principal)),
    },
    routine,
    activityId
  );
  if (result.status === 'started') {
    return { error: null, needsPermission: false, started: { activityId: result.activityId, latest: !activityId } };
  }
  if (result.status === 'started_day') return { error: null, needsPermission: false, started: { date: result.date } };
  return { error: runRoutineError(result, routine.trigger), needsPermission: result.status === 'no_access', started: null };
}

/** Revoke and forget the athlete's Whoop link. */
export async function disconnectWhoop(): Promise<void> {
  const { web, viewer } = await requireViewer();
  if (!web.whoopConnect) return;
  await web.whoopConnect.disconnect(viewer.principal);
  revalidatePath('/settings');
}

/** Disconnect an app (Claude, ChatGPT, …) the athlete connected through OAuth. */
export async function disconnectApp(form: FormData): Promise<void> {
  const { web, viewer } = await requireViewer();
  const clientId = String(form.get('clientId') ?? '');
  if (!clientId) return;
  await web.apps.disconnect(viewer.userId, clientId);
  revalidatePath('/settings');
}

export interface WhoopFieldsFormState {
  error: string | null;
  /** Intervals.icu refused for lack of permission: offer to reconnect. */
  needsPermission: boolean;
}

/** Create the Intervals.icu custom fields the Whoop sync writes and the athlete is missing. */
export async function addWhoopFields(_prev: WhoopFieldsFormState, _form: FormData): Promise<WhoopFieldsFormState> {
  const { web, viewer } = await requireViewer();
  const result = await addMissingWhoopFields(web.directory, viewer.principal.athleteId);
  // The sync reads the field list once per registry: rebuild it to see new ones.
  if (result.added.length > 0) changed(web, viewer.principal.key);
  if (result.status === 'needs_permission') {
    return {
      needsPermission: true,
      error: "Intervals.icu didn't let Domestique add fields. Reconnect Intervals.icu to allow it, then add them again.",
    };
  }
  if (result.status === 'error') return { needsPermission: false, error: "Couldn't add the fields. Try again." };
  redirect('/settings?whoop=fields_added');
}
