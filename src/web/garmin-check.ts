import { GarminClient } from '../clients/garmin.js';
import { GarminApiError } from '../errors/index.js';
import type { GarminTrainingEffect } from '../types/index.js';
import { addDaysToYMD } from '../utils/tz.js';
import { logWarn } from '../utils/logger.js';

/** How far back to look for the latest activity. */
export const GARMIN_LOOKBACK_DAYS = 14;
const TIMEOUT_MS = 8_000;

/** Why a Garmin key couldn't be used: Garmin refused it, or Garmin couldn't be reached. */
export type GarminKeyProblem = 'rejected' | 'unreachable';

/** What the settings page shows about a saved Garmin key. */
export type GarminCheck =
  | {
      ok: true;
      latest: { name: string; startTime: string; trainingEffect?: GarminTrainingEffect } | null;
    }
  | { ok: false; problem: GarminKeyProblem };

function problemOf(error: unknown): GarminKeyProblem {
  return error instanceof GarminApiError && error.category === 'authentication' ? 'rejected' : 'unreachable';
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Read the athlete's Garmin activities now, to show the key works: the latest
 * one in the past two weeks, with its Training Effect, or that there's none.
 */
export async function checkGarmin(apiKey: string, tokenScope: string | undefined): Promise<GarminCheck> {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const activities = await withTimeout(
      new GarminClient({ apiKey, tokenScope }).getActivities(addDaysToYMD(today, -GARMIN_LOOKBACK_DAYS), today)
    );
    const latest = activities.reduce<(typeof activities)[number] | null>(
      (best, a) => (!best || a.start_time > best.start_time ? a : best),
      null
    );
    return {
      ok: true,
      latest: latest
        ? {
            name: latest.name ?? 'Untitled activity',
            startTime: latest.start_time,
            ...(latest.training_effect ? { trainingEffect: latest.training_effect } : {}),
          }
        : null,
    };
  } catch (error) {
    logWarn('Settings', `Garmin check failed: ${error instanceof Error ? error.message : String(error)}`);
    return { ok: false, problem: problemOf(error) };
  }
}

/**
 * Whether Garmin accepts a key the athlete just pasted, by exchanging it for
 * a token. Returns null when it does.
 */
export async function verifyGarminKey(apiKey: string): Promise<GarminKeyProblem | null> {
  try {
    await withTimeout(new GarminClient({ apiKey }).verifyKey());
    return null;
  } catch (error) {
    const problem = problemOf(error);
    if (problem === 'unreachable') {
      logWarn('Settings', `Garmin key check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return problem;
  }
}

/** Drop the athlete's cached Garmin token after their key is replaced or removed. */
export async function forgetGarminToken(tokenScope: string | undefined): Promise<void> {
  await new GarminClient({ apiKey: '', tokenScope }).clearCachedToken();
}
