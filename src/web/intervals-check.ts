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

const TIMEOUT_MS = 8_000;

/** Read the athlete's Intervals.icu profile with their token now, to show the access still works. */
export async function checkIntervals(directory: Pick<UserDirectory, 'intervalsAccessToken'>, athleteId: string): Promise<IntervalsCheck> {
  let accessToken: string | null;
  try {
    accessToken = await directory.intervalsAccessToken(athleteId);
  } catch (error) {
    // Better Auth throws when a token it had to refresh can't be.
    logWarn('Settings', `No usable Intervals.icu token for athlete ${athleteId}`, error);
    return 'revoked';
  }
  if (!accessToken) return 'revoked';

  const client = new IntervalsClient({ athleteId, accessToken });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.getAthleteTimezoneStrict(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
      }),
    ]);
    return 'ok';
  } catch (error) {
    if (error instanceof IntervalsApiError && (error.statusCode === 401 || error.statusCode === 403)) return 'revoked';
    logWarn('Settings', `Intervals.icu check failed: ${error instanceof Error ? error.message : String(error)}`);
    return 'unreachable';
  } finally {
    clearTimeout(timer);
  }
}
