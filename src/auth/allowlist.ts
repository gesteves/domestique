import { eq } from 'drizzle-orm';
import type { Database } from '../db/index.js';
import { invite } from '../db/schema.js';
import { normalizeAthleteId } from '../utils/athlete-id.js';

export { normalizeAthleteId } from '../utils/athlete-id.js';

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
