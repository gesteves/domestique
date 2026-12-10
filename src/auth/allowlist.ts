import { eq } from 'drizzle-orm';
import type { Database } from '../db/index.js';
import { invite } from '../db/schema.js';

/**
 * Canonical form of an Intervals.icu athlete ID: `i` followed by the number,
 * lowercase. Intervals.icu shows IDs like `i12345`, but some payloads may
 * carry the bare number, so every comparison goes through this.
 */
export function normalizeAthleteId(raw: unknown): string {
  const id = String(raw ?? '').trim().toLowerCase();
  return /^\d+$/.test(id) ? `i${id}` : id;
}

/**
 * Whether an Intervals.icu athlete may sign in: the owner always, anyone else
 * only while invited. Checked at every sign-in and on every MCP request, so
 * removing an invite cuts off access at once.
 */
export async function isAthleteAllowed(db: Database, athleteId: string, ownerAthleteId: string): Promise<boolean> {
  const id = normalizeAthleteId(athleteId);
  if (!id) return false;
  if (id === normalizeAthleteId(ownerAthleteId)) return true;
  const rows = await db.select({ id: invite.intervalsAthleteId }).from(invite).where(eq(invite.intervalsAthleteId, id)).limit(1);
  return rows.length > 0;
}
