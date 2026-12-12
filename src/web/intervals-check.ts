import { IntervalsClient } from '../clients/intervals.js';
import { IntervalsApiError } from '../errors/index.js';
import type { UserDirectory } from '../users/directory.js';
import { logWarn } from '../utils/logger.js';

/**
 * What the settings page shows about the athlete's Intervals.icu access:
 * `ok`, `revoked` (the token no longer works, e.g. they removed Domestique's
 * access in Intervals.icu) or `unreachable` (Intervals.icu didn't answer).
 */
export type IntervalsCheck = 'ok' | 'revoked' | 'unreachable';

/** How long the settings page waits on Intervals.icu. */
export const INTERVALS_TIMEOUT_MS = 8_000;

export type TokenSource = Pick<UserDirectory, 'intervalsAccessToken'>;

/**
 * An Intervals.icu client with the athlete's own token, fresh (nothing
 * memoized), or null when they have no usable token.
 */
export async function intervalsClientFor(directory: TokenSource, athleteId: string): Promise<IntervalsClient | null> {
  let accessToken: string | null;
  try {
    accessToken = await directory.intervalsAccessToken(athleteId);
  } catch (error) {
    // Better Auth throws when a token it had to refresh can't be.
    logWarn('Settings', `No usable Intervals.icu token for athlete ${athleteId}`, error);
    return null;
  }
  return accessToken ? new IntervalsClient({ athleteId, accessToken }) : null;
}

/** Reject when `promise` takes longer than {@link INTERVALS_TIMEOUT_MS}. */
export async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), INTERVALS_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether an error is Intervals.icu refusing the token (or its scope). */
export function isAccessDenied(error: unknown): boolean {
  return error instanceof IntervalsApiError && (error.statusCode === 401 || error.statusCode === 403);
}

/** The access check, and the athlete's timezone when it could be read. */
export interface IntervalsProfile {
  check: IntervalsCheck;
  /** The athlete's IANA timezone in Intervals.icu, which tasks' quiet hours use. */
  timezone: string | null;
}

/**
 * Read the athlete's Intervals.icu profile with their token now: it shows the
 * access still works, and gives their timezone.
 */
export async function readIntervalsProfile(directory: TokenSource, athleteId: string): Promise<IntervalsProfile> {
  const client = await intervalsClientFor(directory, athleteId);
  if (!client) return { check: 'revoked', timezone: null };
  try {
    return { check: 'ok', timezone: await withTimeout(client.getAthleteTimezoneStrict()) };
  } catch (error) {
    if (isAccessDenied(error)) return { check: 'revoked', timezone: null };
    logWarn('Settings', `Intervals.icu check failed: ${error instanceof Error ? error.message : String(error)}`);
    return { check: 'unreachable', timezone: null };
  }
}

/** Read the athlete's Intervals.icu profile with their token now, to show the access still works. */
export async function checkIntervals(directory: TokenSource, athleteId: string): Promise<IntervalsCheck> {
  return (await readIntervalsProfile(directory, athleteId)).check;
}
