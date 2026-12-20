import type { StrideConnect } from '../http/stride-connect.js';
import type { WhoopConnect } from '../http/whoop-connect.js';
import { clearRoutineRun } from '../webhooks/routine-last-run.js';
import { thresholdsKey } from '../webhooks/threshold-sync.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { markersKey } from '../utils/training-phase-cache.js';
import { garminTokenKey, redisDel, strideTokenKeys, whoopTokenKeys } from '../utils/redis.js';
import type { Principal, UserDirectory } from './directory.js';
import type { RoutineStore } from './routines.js';

const SCOPE = 'Offboarding';

/** What {@link deleteAthleteData} needs. */
export interface OffboardingDeps {
  directory: UserDirectory;
  routines: RoutineStore;
  whoopConnect: WhoopConnect | null;
  strideConnect: StrideConnect | null;
  /** Drop the athlete's cached tool registry. */
  invalidate(principalKey: string): void;
}

/**
 * Why nothing was deleted: the owner can't be, an invited athlete must have
 * their invite removed first, and one who never signed in has nothing kept.
 */
export type DeleteAthleteDataResult = 'deleted' | 'owner' | 'invited' | 'not_found';

/**
 * Delete everything Domestique keeps for an athlete whose invite was removed:
 * Whoop's access is revoked and Stride's link forgotten, their Redis keys are
 * cleared, and deleting their user takes the rest with it (see
 * `UserDirectory.deleteUser`). Their Intervals.icu data isn't touched. A
 * step that can't reach Whoop or Redis is logged and skipped, so the
 * database row, which holds their tokens, always goes.
 */
export async function deleteAthleteData(deps: OffboardingDeps, athleteId: string): Promise<DeleteAthleteDataResult> {
  const { directory } = deps;
  if (directory.isOwnerAthlete(athleteId)) return 'owner';
  if (await directory.isInvited(athleteId)) return 'invited';
  const userId = await directory.userIdForAthlete(athleteId);
  if (!userId) return 'not_found';

  // Not invited, so never the owner: the principal key is the user ID, and
  // so is the scope of their Redis keys.
  const principal: Principal = { key: userId, userId, athleteId, isOwner: false };
  const scope = userId;

  await best('revoke Whoop', () => deps.whoopConnect?.disconnect(principal));
  await best('forget Stride', () => deps.strideConnect?.disconnect(principal));
  const routines = await deps.routines.list(userId);
  await Promise.all(routines.map((routine) => clearRoutineRun(routine.id)));
  const keys = [
    ...Object.values(whoopTokenKeys(scope)),
    ...Object.values(strideTokenKeys(scope)),
    garminTokenKey(scope),
    markersKey(scope),
    thresholdsKey(scope),
  ];
  await best('clear Redis keys', () => Promise.all(keys.map((key) => redisDel(key))));

  await directory.deleteUser(userId);
  deps.invalidate(principal.key);
  logInfo(SCOPE, `Deleted the data of athlete ${athleteId}`);
  return 'deleted';
}

/** Run a step that mustn't stop the deletion. */
async function best(step: string, run: () => Promise<unknown> | undefined): Promise<void> {
  try {
    await run();
  } catch (error) {
    logWarn(SCOPE, `Couldn't ${step} while deleting an athlete's data`, error);
  }
}
