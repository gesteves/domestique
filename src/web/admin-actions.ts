'use server';

import { revalidatePath } from 'next/cache.js';
import { currentViewer, webServices } from './session.js';

export interface InviteFormState {
  error: string | null;
}

/** The web services, if the current viewer is the owner; throws otherwise. */
async function requireOwner() {
  const web = webServices();
  const viewer = await currentViewer();
  if (!web || !viewer?.principal.isOwner) throw new Error('Only the owner can manage invites');
  return web;
}

/** Invite an Intervals.icu athlete (owner only). */
export async function inviteAthlete(_prev: InviteFormState, form: FormData): Promise<InviteFormState> {
  const web = await requireOwner();
  const athleteId = String(form.get('athleteId') ?? '');
  const note = String(form.get('note') ?? '');
  const added = await web.directory.addInvite(athleteId, note);
  if (!added) {
    return { error: 'Enter an Intervals.icu athlete ID like i12345 (not your own).' };
  }
  revalidatePath('/admin');
  return { error: null };
}

/** Withdraw an invite and sign that athlete out (owner only). */
export async function withdrawInvite(form: FormData): Promise<void> {
  const web = await requireOwner();
  const athleteId = String(form.get('athleteId') ?? '');
  await web.directory.removeInvite(athleteId);
  const principal = await web.directory.principalForAthlete(athleteId);
  if (principal) web.invalidate(principal.key);
  revalidatePath('/admin');
}
