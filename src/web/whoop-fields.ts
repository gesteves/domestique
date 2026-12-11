import type { UserDirectory } from '../users/directory.js';
import { WHOOP_FIELDS, type WhoopField } from '../webhooks/whoop-fields.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { intervalsClientFor, isAccessDenied, withTimeout } from './intervals-check.js';

type TokenSource = Pick<UserDirectory, 'intervalsAccessToken'>;

/** The Whoop fields the athlete hasn't created in Intervals.icu, or null when they can't be read now. */
export async function missingWhoopFields(directory: TokenSource, athleteId: string): Promise<WhoopField[] | null> {
  const client = await intervalsClientFor(directory, athleteId);
  if (!client) return null;
  try {
    const present = await withTimeout(Promise.all(WHOOP_FIELDS.map((f) => client.hasCustomField(f.kind, f.code))));
    return WHOOP_FIELDS.filter((_, i) => !present[i]);
  } catch (error) {
    logWarn('Settings', `Couldn't read the Intervals.icu custom fields of athlete ${athleteId}`, error);
    return null;
  }
}

/**
 * What adding the missing fields did. `needs_permission`: Intervals.icu
 * refused, most likely because the athlete signed in before Domestique asked
 * for `SETTINGS:WRITE`; signing in again grants it.
 */
export type AddWhoopFieldsResult =
  | { status: 'added'; added: string[] }
  | { status: 'needs_permission' | 'error'; added: string[] };

/**
 * Create the Whoop fields the athlete is missing, one by one. Fields they
 * already have, under the same codes, are left alone.
 */
export async function addMissingWhoopFields(directory: TokenSource, athleteId: string): Promise<AddWhoopFieldsResult> {
  const missing = await missingWhoopFields(directory, athleteId);
  const client = await intervalsClientFor(directory, athleteId);
  if (!missing || !client) return { status: 'error', added: [] };

  const added: string[] = [];
  for (const field of missing) {
    try {
      await withTimeout(client.createCustomField(field.kind, field));
      added.push(field.code);
    } catch (error) {
      if (isAccessDenied(error)) return { status: 'needs_permission', added };
      logWarn('Settings', `Couldn't create ${field.code} for athlete ${athleteId}`, error);
      return { status: 'error', added };
    }
  }
  if (added.length > 0) logInfo('Settings', `Created ${added.join(', ')} for athlete ${athleteId}`);
  return { status: 'added', added };
}
