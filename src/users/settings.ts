import { eq } from 'drizzle-orm';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { Database } from '../db/index.js';
import { userSettings, whoopConnection } from '../db/schema.js';
import type { WorkoutAnalysisRoutineConfig } from '../clients/workout-analysis-routine.js';

/** An athlete's own integrations, decrypted. */
export interface UserSettings {
  trainerroadCalendarUrl: string | null;
  analysisRoutine: WorkoutAnalysisRoutineConfig | null;
}

const EMPTY: UserSettings = { trainerroadCalendarUrl: null, analysisRoutine: null };

/**
 * Per-athlete settings and Whoop links, in the database. Secrets are
 * encrypted at rest with the Better Auth secret.
 */
export class UserSettingsStore {
  constructor(
    private readonly db: Database,
    private readonly secret: string
  ) {}

  /** The athlete's settings; empty when they've saved none. */
  async get(userId: string): Promise<UserSettings> {
    const [row] = await this.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
    if (!row) return EMPTY;
    const token = await this.decrypt(row.analysisRoutineToken);
    return {
      trainerroadCalendarUrl: await this.decrypt(row.trainerroadCalendarUrl),
      analysisRoutine: row.analysisRoutineUrl && token ? { url: row.analysisRoutineUrl, token } : null,
    };
  }

  /** Save or (with null) remove the TrainerRoad calendar feed URL. */
  async setTrainerRoadCalendarUrl(userId: string, url: string | null): Promise<void> {
    await this.upsert(userId, { trainerroadCalendarUrl: await this.encrypt(url) });
  }

  /**
   * Save or (with null) remove the analysis routine. Without a token, the
   * stored one is kept, so the form never has to show it.
   * @returns false when there's no token to keep.
   */
  async setAnalysisRoutine(userId: string, routine: { url: string; token?: string } | null): Promise<boolean> {
    if (!routine) {
      await this.upsert(userId, { analysisRoutineUrl: null, analysisRoutineToken: null });
      return true;
    }
    if (!routine.token) {
      const current = await this.get(userId);
      if (!current.analysisRoutine) return false;
      await this.upsert(userId, { analysisRoutineUrl: routine.url });
      return true;
    }
    await this.upsert(userId, { analysisRoutineUrl: routine.url, analysisRoutineToken: await this.encrypt(routine.token) });
    return true;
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
    return value ? symmetricDecrypt({ key: this.secret, data: value }) : null;
  }
}

/** Hosts a TrainerRoad calendar feed may come from. */
const TRAINERROAD_HOSTS = new Set(['www.trainerroad.com', 'trainerroad.com', 'api.trainerroad.com']);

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

/**
 * Validate a Claude Code routine fire URL. Only the Anthropic API is
 * accepted, since the server POSTs the routine's token to it.
 * @returns the normalized URL, or null when it isn't one.
 */
export function parseRoutineUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.anthropic.com' || !url.pathname.endsWith('/fire')) return null;
  return url.toString();
}
