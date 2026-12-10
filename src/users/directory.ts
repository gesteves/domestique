import { and, asc, eq } from 'drizzle-orm';
import type { Auth } from '../auth/better-auth.js';
import { INTERVALS_PROVIDER_ID } from '../auth/better-auth.js';
import { isAthleteAllowed, normalizeAthleteId } from '../auth/allowlist.js';
import type { Database } from '../db/index.js';
import { account, invite, session, user } from '../db/schema.js';
import { OWNER_PRINCIPAL_KEY } from '../webhooks/workout-analysis-queue.js';

/** Who a request or webhook acts for. */
export interface Principal {
  /**
   * Key for per-athlete state (tool registries, queue entries): `owner` for
   * the owner, however they authenticated, else the Better Auth user ID.
   */
  key: string;
  /** Better Auth user ID; null for the owner before they've signed in. */
  userId: string | null;
  /** Intervals.icu athlete ID, normalized. */
  athleteId: string;
  isOwner: boolean;
}

/**
 * The namespace for an athlete's Whoop tokens and TrainerRoad cache in
 * Redis: none for the owner, whose keys predate multiple athletes.
 */
export function redisScope(principal: Pick<Principal, 'key'>): string | undefined {
  return principal.key === OWNER_PRINCIPAL_KEY ? undefined : principal.key;
}

/** A signed-in athlete, for the admin page. */
export interface Member {
  userId: string;
  name: string;
  athleteId: string;
  isOwner: boolean;
  joinedAt: Date;
}

/** An invited athlete, for the admin page. */
export interface Invite {
  athleteId: string;
  note: string | null;
  createdAt: Date;
  /** Whether they've signed in yet. */
  joined: boolean;
}

/**
 * Users, their linked Intervals.icu accounts, and invites, from the database.
 * The athlete ID always comes from the Intervals.icu account Better Auth
 * linked at sign-in, never from anything a user can edit.
 */
export class UserDirectory {
  private readonly ownerAthleteId: string;

  constructor(
    private readonly db: Database,
    private readonly auth: Auth,
    ownerAthleteId: string
  ) {
    this.ownerAthleteId = normalizeAthleteId(ownerAthleteId);
  }

  /** The principal key for an athlete with a Better Auth user. */
  principalKey(athleteId: string, userId: string): string {
    return normalizeAthleteId(athleteId) === this.ownerAthleteId ? OWNER_PRINCIPAL_KEY : userId;
  }

  /**
   * The principal for a signed-in user (from a session or an MCP access
   * token), or null when they have no Intervals.icu account or are no longer
   * invited.
   */
  async principalForUser(userId: string): Promise<Principal | null> {
    const [row] = await this.db
      .select({ athleteId: account.accountId })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, INTERVALS_PROVIDER_ID)))
      .limit(1);
    if (!row) return null;
    return this.toPrincipal(row.athleteId, userId);
  }

  /**
   * The principal for an Intervals.icu athlete (from a webhook), or null when
   * they haven't signed in or are no longer invited. The owner always has
   * one, signed in or not.
   */
  async principalForAthlete(athleteId: string): Promise<Principal | null> {
    const id = normalizeAthleteId(athleteId);
    const row = await this.findIntervalsAccount(id);
    if (row) return this.toPrincipal(id, row.userId);
    if (id === this.ownerAthleteId) return this.ownerOnly();
    return null;
  }

  /**
   * The principal for a principal key (`owner` or a user ID), or null when
   * that athlete is gone or no longer invited.
   */
  async principalForKey(key: string): Promise<Principal | null> {
    return key === OWNER_PRINCIPAL_KEY ? this.ownerPrincipal() : this.principalForUser(key);
  }

  /** The owner, with their user ID once they've signed in. */
  async ownerPrincipal(): Promise<Principal> {
    return (await this.principalForAthlete(this.ownerAthleteId)) ?? this.ownerOnly();
  }

  /**
   * The athlete's Intervals.icu OAuth access token (decrypted), or null when
   * they haven't signed in.
   */
  async intervalsAccessToken(athleteId: string): Promise<string | null> {
    const row = await this.findIntervalsAccount(normalizeAthleteId(athleteId));
    if (!row) return null;
    const tokens = await this.auth.api.getAccessToken({ body: { accountId: row.id, userId: row.userId } });
    return tokens.accessToken ?? null;
  }

  /** Everyone who has signed in, oldest first. */
  async listMembers(): Promise<Member[]> {
    const rows = await this.db
      .select({ userId: user.id, name: user.name, athleteId: account.accountId, joinedAt: user.createdAt })
      .from(user)
      .innerJoin(account, and(eq(account.userId, user.id), eq(account.providerId, INTERVALS_PROVIDER_ID)))
      .orderBy(asc(user.createdAt));
    return rows.map((r) => ({ ...r, isOwner: r.athleteId === this.ownerAthleteId }));
  }

  /** Invited athletes, oldest first. */
  async listInvites(): Promise<Invite[]> {
    const rows = await this.db
      .select({ athleteId: invite.intervalsAthleteId, note: invite.note, createdAt: invite.createdAt, accountId: account.accountId })
      .from(invite)
      .leftJoin(account, and(eq(account.accountId, invite.intervalsAthleteId), eq(account.providerId, INTERVALS_PROVIDER_ID)))
      .orderBy(asc(invite.createdAt));
    return rows.map(({ accountId, ...r }) => ({ ...r, joined: accountId !== null }));
  }

  /**
   * Invite an athlete. Returns false for an invalid ID or the owner, who
   * needs no invite.
   */
  async addInvite(athleteId: string, note?: string): Promise<boolean> {
    const id = normalizeAthleteId(athleteId);
    if (!/^i\d+$/.test(id) || id === this.ownerAthleteId) return false;
    await this.db
      .insert(invite)
      .values({ intervalsAthleteId: id, note: note?.trim() || null })
      .onConflictDoUpdate({ target: invite.intervalsAthleteId, set: { note: note?.trim() || null } });
    return true;
  }

  /**
   * Withdraw an invite and sign the athlete out everywhere. Their MCP access
   * tokens stop working at once too, because `/mcp` checks the allowlist on
   * every request.
   */
  async removeInvite(athleteId: string): Promise<void> {
    const id = normalizeAthleteId(athleteId);
    await this.db.delete(invite).where(eq(invite.intervalsAthleteId, id));
    const row = await this.findIntervalsAccount(id);
    if (row) await this.db.delete(session).where(eq(session.userId, row.userId));
  }

  private async findIntervalsAccount(athleteId: string) {
    const [row] = await this.db
      .select({ id: account.id, userId: account.userId })
      .from(account)
      .where(and(eq(account.accountId, athleteId), eq(account.providerId, INTERVALS_PROVIDER_ID)))
      .limit(1);
    return row ?? null;
  }

  private async toPrincipal(athleteId: string, userId: string): Promise<Principal | null> {
    const id = normalizeAthleteId(athleteId);
    if (!(await isAthleteAllowed(this.db, id, this.ownerAthleteId))) return null;
    const isOwner = id === this.ownerAthleteId;
    return { key: isOwner ? OWNER_PRINCIPAL_KEY : userId, userId, athleteId: id, isOwner };
  }

  private ownerOnly(): Principal {
    return { key: OWNER_PRINCIPAL_KEY, userId: null, athleteId: this.ownerAthleteId, isOwner: true };
  }
}
