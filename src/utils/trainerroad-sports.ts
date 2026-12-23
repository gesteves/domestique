import type { ActivityType } from '../types/index.js';

/** The sports a TrainerRoad plan can have, in the order the pages list them. */
export const TRAINERROAD_SPORTS = ['cycling', 'running', 'swimming'] as const;

export type TrainerRoadSport = (typeof TRAINERROAD_SPORTS)[number];

const BY_ACTIVITY_TYPE: Partial<Record<ActivityType, TrainerRoadSport>> = {
  Cycling: 'cycling',
  Running: 'running',
  Swimming: 'swimming',
};

function isTrainerRoadSport(value: string): value is TrainerRoadSport {
  return (TRAINERROAD_SPORTS as readonly string[]).includes(value);
}

/**
 * The sports in a list that TrainerRoad can plan, in order and without
 * repeats. Null when that's all of them, which is also the default: nothing
 * is left out.
 */
export function normalizeTrainerRoadSports(values: readonly string[]): TrainerRoadSport[] | null {
  const picked = TRAINERROAD_SPORTS.filter((sport) => values.includes(sport));
  return picked.length === TRAINERROAD_SPORTS.length ? null : picked;
}

/**
 * Reads a comma-separated list of sports ("cycling, running").
 * @returns the sports, null for all of them (or when nothing is set), or
 * `'invalid'` when an entry isn't one of {@link TRAINERROAD_SPORTS}.
 */
export function parseTrainerRoadSports(raw: string | null | undefined): TrainerRoadSport[] | null | 'invalid' {
  const values = (raw ?? '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
  if (values.length === 0) return null;
  return values.every(isTrainerRoadSport) ? normalizeTrainerRoadSports(values) : 'invalid';
}

/**
 * Whether TrainerRoad plans a sport for this athlete. Sports they can't
 * choose about (a hike, say) always count.
 */
export function trainerRoadPlans(sports: readonly TrainerRoadSport[] | null | undefined, sport: ActivityType | undefined): boolean {
  const choice = sport && BY_ACTIVITY_TYPE[sport];
  return !sports || !choice || sports.includes(choice);
}
