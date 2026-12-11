/**
 * Canonical form of an Intervals.icu athlete ID: `i` followed by the number,
 * lowercase. Intervals.icu shows IDs like `i12345`, but some payloads may
 * carry the bare number, so every comparison goes through this.
 */
export function normalizeAthleteId(raw: unknown): string {
  const id = String(raw ?? '').trim().toLowerCase();
  return /^\d+$/.test(id) ? `i${id}` : id;
}
