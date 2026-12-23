import { eq } from 'drizzle-orm';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { Database } from '../db/index.js';
import { userSettings, whoopConnection } from '../db/schema.js';
import { logWarn } from '../utils/logger.js';
import { TRAINERROAD_HOSTS } from '../clients/trainerroad.js';
import { parseTrainerRoadSports, type TrainerRoadSport } from '../utils/trainerroad-sports.js';

/** An athlete's own integrations, decrypted. */
export interface UserSettings {
  trainerroadCalendarUrl: string | null;
  /** The sports TrainerRoad plans; null for all of them */
  trainerroadSports: TrainerRoadSport[] | null;
  /** Garmin Connect personal API key */
  garminApiKey: string | null;
}

const EMPTY: UserSettings = { trainerroadCalendarUrl: null, trainerroadSports: null, garminApiKey: null };

/**
 * Per-athlete settings and Whoop links, in the database. Secrets are
 * encrypted at rest with the Better Auth secret.
 */
export class UserSettingsStore {
  constructor(
    private readonly db: Database,
    private readonly secret: string
  ) {}

  /**
   * The athlete's settings; empty when they've saved none. A value that
   * can't be decrypted (BETTER_AUTH_SECRET changed) reads as unset, so the
   * athlete's tools keep working and /settings offers to add it again.
   */
  async get(userId: string): Promise<UserSettings> {
    const [row] = await this.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
    if (!row) return EMPTY;
    const sports = parseTrainerRoadSports(row.trainerroadSports);
    return {
      trainerroadCalendarUrl: await this.decrypt(row.trainerroadCalendarUrl),
      trainerroadSports: sports === 'invalid' ? null : sports,
      garminApiKey: await this.decrypt(row.garminApiKey),
    };
  }

  /** Save or (with null) remove the TrainerRoad calendar feed URL. */
  async setTrainerRoadCalendarUrl(userId: string, url: string | null): Promise<void> {
    await this.upsert(userId, { trainerroadCalendarUrl: await this.encrypt(url) });
  }

  /** Save the sports TrainerRoad plans; null for all of them. Kept when the calendar link changes. */
  async setTrainerRoadSports(userId: string, sports: TrainerRoadSport[] | null): Promise<void> {
    await this.upsert(userId, { trainerroadSports: sports?.join(',') ?? null });
  }

  /** Save or (with null) remove the Garmin Connect personal API key. */
  async setGarminApiKey(userId: string, key: string | null): Promise<void> {
    await this.upsert(userId, { garminApiKey: await this.encrypt(key) });
  }

  /** The Whoop user ID the athlete linked, or null. */
  async whoopUserId(userId: string): Promise<number | null> {
    const [row] = await this.db
      .select({ whoopUserId: whoopConnection.whoopUserId })
      .from(whoopConnection)
      .where(eq(whoopConnection.userId, userId))
      .limit(1);
    return row?.whoopUserId ?? null;
  }

  /** When the athlete linked Whoop, or null if they haven't. */
  async whoopConnectedAt(userId: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ connectedAt: whoopConnection.connectedAt })
      .from(whoopConnection)
      .where(eq(whoopConnection.userId, userId))
      .limit(1);
    return row?.connectedAt ?? null;
  }

  /** Who linked a Whoop user, or null. */
  async userForWhoopUser(whoopUserId: number): Promise<string | null> {
    const [row] = await this.db
      .select({ userId: whoopConnection.userId })
      .from(whoopConnection)
      .where(eq(whoopConnection.whoopUserId, whoopUserId))
      .limit(1);
    return row?.userId ?? null;
  }

  /** Record (or replace) the athlete's Whoop link. */
  async saveWhoopConnection(userId: string, whoopUserId: number): Promise<void> {
    await this.db
      .insert(whoopConnection)
      .values({ userId, whoopUserId })
      .onConflictDoUpdate({ target: whoopConnection.userId, set: { whoopUserId, connectedAt: new Date() } });
  }

  /** Forget the athlete's Whoop link. */
  async removeWhoopConnection(userId: string): Promise<void> {
    await this.db.delete(whoopConnection).where(eq(whoopConnection.userId, userId));
  }

  private async upsert(userId: string, values: Partial<typeof userSettings.$inferInsert>): Promise<void> {
    await this.db
      .insert(userSettings)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: userSettings.userId, set: values });
  }

  private async encrypt(value: string | null): Promise<string | null> {
    return value ? symmetricEncrypt({ key: this.secret, data: value }) : null;
  }

  private async decrypt(value: string | null): Promise<string | null> {
    if (!value) return null;
    try {
      return await symmetricDecrypt({ key: this.secret, data: value });
    } catch (error) {
      logWarn('Settings', "Couldn't decrypt a saved setting; treating it as unset", error);
      return null;
    }
  }
}

/** Hosts a TrainerRoad calendar feed may come from. */

/**
 * Validate a TrainerRoad private calendar feed URL. Only TrainerRoad's own
 * HTTPS hosts are accepted, since the server fetches it.
 * @returns the normalized URL, or null when it isn't one.
 */
export function parseTrainerRoadCalendarUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim().replace(/^webcal:/i, 'https:'));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !TRAINERROAD_HOSTS.has(url.hostname) || url.username || url.password) return null;
  return url.toString();
}
