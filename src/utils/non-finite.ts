/** What Intervals.icu's JSON has for a number that isn't finite: JSON can't hold one, so it sends text. */
const NON_FINITE = new Set<unknown>(['NaN', 'Infinity', '-Infinity']);

/** Fields people write, where the same text is what they typed (a workout can be named "Infinity"). */
const TEXT_FIELDS = new Set(['name', 'description', 'content', 'label', 'comments', 'tags']);

/**
 * Replace the text Intervals.icu sends for non-finite numbers with null, at any
 * depth, so it reads as a missing value. For example, an interval with heart
 * rate but no power has a `decoupling` of "NaN". Changes `value` in place.
 */
export function nullNonFinite<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const container = value as Record<string, unknown>;
  for (const key of Object.keys(container)) {
    if (TEXT_FIELDS.has(key)) continue;
    const item = container[key];
    if (NON_FINITE.has(item)) container[key] = null;
    else nullNonFinite(item);
  }
  return value;
}
