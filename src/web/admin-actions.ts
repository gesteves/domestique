'use server';

import { revalidatePath } from 'next/cache.js';
import { redirect } from 'next/navigation.js';
import { getConfig } from '../auth/middleware.js';
import { normalizeAthleteId } from '../auth/allowlist.js';
import { deleteAthleteData as deleteData } from '../users/offboarding.js';
import { currentViewer, webServices } from './session.js';

export interface InviteFormState {
  error: string | null;
  /** The `name` of the field to fix. */
  field?: string;
  /** After an invite: who, and where to send them. */
  invited: { athleteId: string; signInUrl: string } | null;
}

/**
 * The web services, if the current viewer is the owner. Someone signed out
 * is sent to sign in; anyone else signed in gets an error.
 */
async function requireOwner() {
  const web = webServices();
  const viewer = await currentViewer();
  if (!web || !viewer) redirect('/login');
  if (!viewer.principal.isOwner) throw new Error('Only the owner can manage invites');
  return web;
}

/** Invite an Intervals.icu athlete (owner only). */
export async function inviteAthlete(_prev: InviteFormState, form: FormData): Promise<InviteFormState> {
  const web = await requireOwner();
  const athleteId = String(form.get('athleteId') ?? '');
  const note = String(form.get('note') ?? '');
  const result = await web.directory.addInvite(athleteId, note);
  if (result === 'invalid') return { error: 'Enter an athlete ID like i12345.', field: 'athleteId', invited: null };
  if (result === 'owner') return { error: "That's your own athlete ID. You don't need an invite.", field: 'athleteId', invited: null };
  revalidatePath('/admin');
  return { error: null, invited: { athleteId: normalizeAthleteId(athleteId), signInUrl: getConfig().auth?.baseUrl ?? '' } };
}

/** Invite again an athlete whose invite was withdrawn (owner only). */
export async function reinviteAthlete(form: FormData): Promise<void> {
  const web = await requireOwner();
  await web.directory.addInvite(String(form.get('athleteId') ?? ''));
  revalidatePath('/admin');
}

/** Withdraw an invite and sign that athlete out (owner only). */
export async function withdrawInvite(form: FormData): Promise<void> {
  const web = await requireOwner();
  const athleteId = String(form.get('athleteId') ?? '');
  // Look the athlete up while they're still invited: afterwards they have no principal.
  const principal = await web.directory.principalForAthlete(athleteId);
  await web.directory.removeInvite(athleteId);
  if (principal) web.invalidate(principal.key);
  revalidatePath('/admin');
}

/**
 * Delete what Domestique keeps for an athlete whose invite was removed (owner
 * only). Their Intervals.icu data isn't touched.
 */
export async function deleteAthleteData(form: FormData): Promise<void> {
  const web = await requireOwner();
  const result = await deleteData(web, String(form.get('athleteId') ?? ''));
  if (result === 'invited') throw new Error('Remove their invite before deleting their data');
  if (result === 'owner') throw new Error("You can't delete your own data here");
  revalidatePath('/admin');
}
