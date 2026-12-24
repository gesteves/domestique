/**
 * Work that must finish before the process exits, such as a refresh that has
 * used up a single-use token and not saved the next one. On `globalThis`,
 * because Next.js bundles this module more than once.
 */
const KEY = Symbol.for('domestique.pending-work');
const holder = globalThis as unknown as Record<symbol, Set<Promise<unknown>> | undefined>;
const pending = () => (holder[KEY] ??= new Set());

/** Have a shutdown wait for a promise. Returns the same promise. */
export function trackWork<T>(work: Promise<T>): Promise<T> {
  pending().add(work);
  const forget = () => void pending().delete(work);
  work.then(forget, forget);
  return work;
}

/** Resolves once everything tracked so far has settled. */
export async function pendingWork(): Promise<void> {
  await Promise.allSettled([...pending()]);
}
