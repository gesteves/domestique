import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../db/index.js';
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } from '../db/schema.js';

/** An MCP client (Claude, ChatGPT, …) an athlete allowed to use Domestique. */
export interface ConnectedApp {
  clientId: string;
  /** The client's name, else its website's or client ID's host, else its client ID. */
  name: string;
  /** When the athlete last allowed it. */
  connectedAt: Date;
}

/** The host of a URL, or null when it isn't one. */
function hostOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).host || null;
  } catch {
    return null;
  }
}

/**
 * The apps each athlete has connected through OAuth, from Better Auth's
 * consent records, and disconnecting them.
 */
export class ConnectedApps {
  constructor(private readonly db: Database) {}

  /** The athlete's connected apps, most recently connected first, one per client. */
  async list(userId: string): Promise<ConnectedApp[]> {
    const rows = await this.db
      .select({
        clientId: oauthConsent.clientId,
        connectedAt: oauthConsent.updatedAt,
        name: oauthClient.name,
        uri: oauthClient.uri,
      })
      .from(oauthConsent)
      .leftJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
      .where(eq(oauthConsent.userId, userId))
      .orderBy(desc(oauthConsent.updatedAt));

    const apps = new Map<string, ConnectedApp>();
    for (const row of rows) {
      if (apps.has(row.clientId)) continue;
      // A client ID metadata document's client ID is its URL, so its host names it.
      const name = row.name?.trim() || hostOf(row.uri) || hostOf(row.clientId) || row.clientId;
      apps.set(row.clientId, { clientId: row.clientId, name, connectedAt: row.connectedAt });
    }
    return [...apps.values()];
  }

  /** Whether the athlete currently allows an app to use Domestique. */
  async isConnected(userId: string, clientId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: oauthConsent.id })
      .from(oauthConsent)
      .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
      .limit(1);
    return row !== undefined;
  }

  /**
   * Disconnect an app: forget the athlete's consent and delete its refresh
   * and stored access tokens, so it can't get new access without asking
   * again. An access token it already holds is a signed JWT that stays valid
   * until it expires, so `/mcp` also checks {@link isConnected}.
   */
  async disconnect(userId: string, clientId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.delete(oauthAccessToken).where(and(eq(oauthAccessToken.userId, userId), eq(oauthAccessToken.clientId, clientId)));
      await tx.delete(oauthRefreshToken).where(and(eq(oauthRefreshToken.userId, userId), eq(oauthRefreshToken.clientId, clientId)));
      await tx.delete(oauthConsent).where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)));
    });
  }
}
