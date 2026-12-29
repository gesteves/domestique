'use server';

import { revalidatePath } from 'next/cache.js';
import { redirect } from 'next/navigation.js';
import { getConfig } from '../auth/middleware.js';
import { parseTrainerRoadCalendarUrl } from '../users/settings.js';
import type { RoutineTrigger } from '../users/routines.js';
import { RoutineManager, type TriggerProblem } from '../users/routine-manager.js';
import { readRoutineForm } from './routine-form.js';
import { isCalendarFeed } from './trainerroad-check.js';
import { checkGarmin, forgetGarminToken } from './garmin-check.js';
import { redisScope } from '../users/directory.js';
import { parseActivityId, runRoutineNow, type RoutineRunNow } from './routine-run.js';
import { currentViewer, webServices } from './session.js';
import { normalizeTrainerRoadSports } from '../utils/trainerroad-sports.js';
import { addMissingFields } from './custom-fields.js';
import { LOCATION_FIELDS } from '../webhooks/location-field.js';
import { WHOOP_FIELDS, type CustomField } from '../webhooks/whoop-fields.js';

export interface SettingsFormState {
  error: string | null;
  /** The `name` of the field to fix, when the error is about one. */
  field?: string;
  saved: boolean;
}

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

/** Reads a pasted TrainerRoad calendar link and checks that it serves a calendar. */
async function checkCalendarLink(raw: string): Promise<{ url: string } | { error: string }> {
  const url = parseTrainerRoadCalendarUrl(raw);
  if (!url) return { error: "That isn't a TrainerRoad calendar link. It starts with https://www.trainerroad.com/." };
  if (!(await isCalendarFeed(url))) {
    return { error: "TrainerRoad didn't return a calendar for that link. Copy it again from the Connections page in TrainerRoad and paste it here." };
  }
  return { url };
}

/** Connect TrainerRoad: save its calendar feed URL, after checking it's a calendar. */
export async function saveTrainerRoadCalendar(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const link = await checkCalendarLink(String(form.get('calendarUrl') ?? ''));
  if ('error' in link) return { saved: false, error: link.error, field: 'calendarUrl' };
  await web.settings.setTrainerRoadCalendarUrl(viewer.userId, link.url);
  changed(web, viewer.principal.key);
  return { saved: true, error: null };
}

/** Save which sports TrainerRoad plans and, unless it's blank, a new calendar link. Nothing is saved if either is wrong. */
export async function saveTrainerRoadSettings(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const sports = normalizeTrainerRoadSports(form.getAll('sports').map(String));
  // The form disables Save then, so this only catches a request made another way.
  if (sports?.length === 0) return { saved: false, error: 'Pick at least one kind of workout.' };
  const raw = String(form.get('calendarUrl') ?? '').trim();
  if (raw) {
    const link = await checkCalendarLink(raw);
    if ('error' in link) return { saved: false, error: link.error, field: 'calendarUrl' };
    await web.settings.setTrainerRoadCalendarUrl(viewer.userId, link.url);
  }
  await web.settings.setTrainerRoadSports(viewer.userId, sports);
  changed(web, viewer.principal.key);
  return { saved: true, error: null };
}

/** Remove the TrainerRoad calendar. */
export async function removeTrainerRoadCalendar(): Promise<void> {
  const { web, viewer } = await requireViewer();
  await web.settings.setTrainerRoadCalendarUrl(viewer.userId, null);
  changed(web, viewer.principal.key);
}

/**
 * Save the Garmin Connect personal API key, unless Garmin refuses it. When
 * Garmin can't be reached, it's saved anyway: the settings page says it
 * couldn't be checked.
 */
export async function saveGarminApiKey(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const key = String(form.get('apiKey') ?? '').trim();
  if (!key) {
    return { saved: false, error: 'Paste your Garmin API key.', field: 'apiKey' };
  }
  const check = await checkGarmin(key, redisScope(viewer.principal));
  if (!check.ok && check.problem === 'rejected') {
    return { saved: false, error: "Garmin didn't accept this key. Copy the whole key, or create a new one.", field: 'apiKey' };
  }
  await web.settings.setGarminApiKey(viewer.userId, key);
  await forgetGarminToken(redisScope(viewer.principal));
  changed(web, viewer.principal.key);
  return { saved: true, error: null };
}

/** Remove the Garmin API key. */
export async function removeGarminApiKey(): Promise<void> {
  const { web, viewer } = await requireViewer();
  await web.settings.setGarminApiKey(viewer.userId, null);
  await forgetGarminToken(redisScope(viewer.principal));
  changed(web, viewer.principal.key);
}

/** The athlete's routines, with the server's triggers. */
function routineManager(web: Awaited<ReturnType<typeof requireViewer>>['web'], userId: string): RoutineManager {
  return new RoutineManager({
    routines: web.routines,
    settings: web.settings,
    userId,
    uploadsAvailable: Boolean(getConfig().intervalsWebhookSecret),
    whoopAvailable: web.whoopConnect !== null,
  });
}

/** Why a trigger can't be picked, in words. */
function triggerProblemText(problem: TriggerProblem): string {
  switch (problem) {
    case 'uploads_off':
      return "Tasks for uploads aren't available on this server. Pick another trigger.";
    case 'whoop_off':
      return "Whoop isn't available on this server. Pick another trigger.";
    case 'whoop_not_linked':
      return 'Connect Whoop first, then add this task.';
  }
}

/**
 * Add a task, or (with `routineId`) change one. On an edit, a blank token
 * keeps the saved one; a task Claude added has none, so it needs one.
 */
export async function saveRoutine(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const input = readRoutineForm(form);
  if ('error' in input) return { saved: false, ...input };
  const routineId = String(form.get('routineId') ?? '');
  const manager = routineManager(web, viewer.userId);
  const result = await manager.save(routineId || null, input);
  switch (result.status) {
    case 'saved':
      revalidatePath('/settings');
      return { saved: true, error: null };
    case 'not_found':
      return { saved: false, error: 'This task was deleted. Reload the page.' };
    case 'no_token':
      return { saved: false, error: 'Paste the token.', field: 'token' };
    case 'token_needed': {
      const before = await manager.get(routineId);
      return {
        saved: false,
        error: before?.tokenUnreadable ? "Domestique can't read the saved token. Paste it again." : 'Paste the token.',
        field: 'token',
      };
    }
    case 'unavailable':
      return { saved: false, error: triggerProblemText(result.problem), field: 'trigger' };
  }
}

/** Pause a task (`paused=true`) or resume it (`paused=false`). */
export async function setRoutinePaused(form: FormData): Promise<void> {
  const { web, viewer } = await requireViewer();
  const routineId = String(form.get('routineId') ?? '');
  if (routineId) await routineManager(web, viewer.userId).setPaused(routineId, form.get('paused') === 'true');
  revalidatePath('/settings');
}

/** Delete a task. */
export async function deleteRoutine(form: FormData): Promise<void> {
  const { web, viewer } = await requireViewer();
  const routineId = String(form.get('routineId') ?? '');
  if (routineId) await routineManager(web, viewer.userId).delete(routineId);
  revalidatePath('/settings');
}

export interface RunRoutineFormState {
  error: string | null;
  /** `activityId`, when the error is about the ID. */
  field?: string;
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
  if (routine.needsSetup || routine.url === null) {
    return { error: "This task doesn't have its trigger URL and token yet. Add them under Edit.", needsPermission: false, started: null };
  }
  if (routine.tokenUnreadable) {
    return { error: "Domestique can't read this task's saved token. Paste a new token under Edit.", needsPermission: false, started: null };
  }

  const input = String(form.get('activityId') ?? '').trim();
  const activityId = input ? parseActivityId(input) : null;
  if (input && !activityId) {
    return {
      error: "That isn't an activity ID. Enter one like i12345678, or leave it blank for your latest activity.",
      field: 'activityId',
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
    { ...routine, url: routine.url },
    activityId
  );
  if (result.status === 'started') {
    return { error: null, needsPermission: false, started: { activityId: result.activityId, latest: !activityId } };
  }
  if (result.status === 'started_day') return { error: null, needsPermission: false, started: { date: result.date } };
  return {
    error: runRoutineError(result, routine.trigger),
    field: ['no_activities', 'not_found', 'strava'].includes(result.status) ? 'activityId' : undefined,
    needsPermission: result.status === 'no_access',
    started: null,
  };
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

export interface AddFieldsFormState {
  error: string | null;
  /** Intervals.icu refused for lack of permission: offer to reconnect. */
  needsPermission: boolean;
}

/** Create the Intervals.icu custom fields the athlete is missing; null when that worked. */
async function addFields(fields: readonly CustomField[]): Promise<AddFieldsFormState | null> {
  const { web, viewer } = await requireViewer();
  const result = await addMissingFields(web.directory, viewer.principal.athleteId, fields);
  // The field list is read once per registry: rebuild it to see new ones.
  if (result.added.length > 0) changed(web, viewer.principal.key);
  if (result.status === 'needs_permission') {
    return {
      needsPermission: true,
      error: "Intervals.icu didn't let Domestique add fields. Reconnect Intervals.icu to allow it, then add them again.",
    };
  }
  if (result.status === 'error') return { needsPermission: false, error: "Couldn't add the fields. Try again." };
  return null;
}

/** Create the custom fields the Whoop sync writes and the athlete is missing. */
export async function addWhoopFields(_prev: AddFieldsFormState, _form: FormData): Promise<AddFieldsFormState> {
  return (await addFields(WHOOP_FIELDS)) ?? redirect('/settings?whoop=fields_added');
}

/** Create the custom field that names where activities took place. */
export async function addLocationField(_prev: AddFieldsFormState, _form: FormData): Promise<AddFieldsFormState> {
  return (await addFields(LOCATION_FIELDS)) ?? redirect('/settings?intervals=field_added');
}
