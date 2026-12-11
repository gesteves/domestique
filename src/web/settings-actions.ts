'use server';

import { revalidatePath } from 'next/cache.js';
import { redirect } from 'next/navigation.js';
import { redisScope } from '../users/directory.js';
import { parseRoutineUrl, parseTrainerRoadCalendarUrl } from '../users/settings.js';
import { clearAnalysisRun } from '../webhooks/analysis-last-run.js';
import { logWarn } from '../utils/logger.js';
import { currentViewer, webServices } from './session.js';
import { addMissingWhoopFields } from './whoop-fields.js';

export interface SettingsFormState {
  error: string | null;
  saved: boolean;
}

const FEED_CHECK_TIMEOUT_MS = 10_000;

/** The web services and the signed-in athlete; throws when signed out. */
async function requireViewer() {
  const web = webServices();
  const viewer = await currentViewer();
  if (!web || !viewer) throw new Error('Not signed in');
  return { web, viewer };
}

/** After a change: rebuild the athlete's tools and re-render the page. */
function changed(web: NonNullable<ReturnType<typeof webServices>>, principalKey: string) {
  web.invalidate(principalKey);
  revalidatePath('/settings');
}

/** Whether a URL serves an iCalendar feed. */
async function isCalendarFeed(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FEED_CHECK_TIMEOUT_MS) });
    if (!response.ok) return false;
    return (await response.text()).trimStart().startsWith('BEGIN:VCALENDAR');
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

/** Save the workout analysis routine. A blank token keeps the saved one. */
export async function saveAnalysisRoutine(_prev: SettingsFormState, form: FormData): Promise<SettingsFormState> {
  const { web, viewer } = await requireViewer();
  const url = parseRoutineUrl(String(form.get('routineUrl') ?? ''));
  if (!url) {
    return { saved: false, error: "That isn't a routine URL. Copy it from the routine's API trigger; it ends in /fire." };
  }
  const token = String(form.get('routineToken') ?? '').trim();
  const before = (await web.settings.get(viewer.userId)).analysisRoutine;
  const saved = await web.settings.setAnalysisRoutine(viewer.userId, { url, token: token || undefined });
  if (!saved) return { saved: false, error: "Add the routine's token." };
  // A new routine or token starts with a clean slate, not an old rejection;
  // saving without a change keeps the last run.
  if (before?.url !== url || (token && token !== before.token)) {
    await clearAnalysisRun(redisScope(viewer.principal));
  }
  changed(web, viewer.principal.key);
  return { saved: true, error: null };
}

/** Remove the workout analysis routine. */
export async function removeAnalysisRoutine(): Promise<void> {
  const { web, viewer } = await requireViewer();
  await web.settings.setAnalysisRoutine(viewer.userId, null);
  await clearAnalysisRun(redisScope(viewer.principal));
  changed(web, viewer.principal.key);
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
