/**
 * Workout names, as TrainerRoad's calendar and the platforms that record a
 * workout (Zwift, Rouvy, the TrainerRoad app) spell them, reduced to the name
 * of the workout itself so the same workout can be found again.
 */

/**
 * Strip the duration prefix TrainerRoad's calendar puts on a workout name
 * (e.g. "2:00 - Gibbs" → "Gibbs").
 */
export function stripDurationFromName(name: string): string {
  const match = name.match(/^(\d{1,2}):(\d{2})\s*[-–—]\s*(.+)$/);
  if (match) {
    return match[3];
  }
  return name;
}

/**
 * The name of the workout a recorded activity followed: "Zwift - TrainerRoad:
 * Yarbrough" and "Rouvy - TrainerRoad: Yarbrough" are both "Yarbrough". Zwift
 * once appended the route ("Klammspitze on Petit Boucle in France"), which is
 * dropped too. Names without a platform prefix only lose the duration prefix
 * and extra whitespace.
 */
export function workoutBaseName(name: string): string {
  let base = name.trim();
  const trainerRoad = base.match(/^(.*?)\btrainerroad\s*:\s*(.+)$/i);
  if (trainerRoad) {
    const platform = trainerRoad[1];
    base = trainerRoad[2];
    if (/^\s*zwift\b/i.test(platform)) {
      base = base.replace(/\s+on\s+.+$/i, '');
    }
  }
  return stripDurationFromName(base).replace(/\s+/g, ' ').trim();
}

/**
 * Strip a TrainerRoad difficulty variant ("Polar Bear -3" → "Polar Bear",
 * "Tallac +3" → "Tallac").
 */
export function stripWorkoutVariant(name: string): string {
  return name.replace(/\s*[+-]\s*\d+$/, '').trim();
}

/**
 * Key for deciding whether two activities followed the same workout:
 * case-insensitive, and with `includeVariants`, harder and easier variants of
 * a workout count as the same one.
 */
export function workoutMatchKey(name: string, options?: { includeVariants?: boolean }): string {
  const base = workoutBaseName(name);
  return (options?.includeVariants ? stripWorkoutVariant(base) : base).toLowerCase();
}
