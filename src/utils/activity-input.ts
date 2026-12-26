import { ToolInputError } from '../errors/index.js';

/** Sports accepted by log_activity, mapped to Intervals.icu activity types. */
export const LOG_ACTIVITY_SPORT_TYPES = {
  cycling: 'Ride',
  running: 'Run',
  swimming: 'Swim',
  walking: 'Walk',
  hiking: 'Hike',
  rowing: 'Rowing',
  strength: 'WeightTraining',
  yoga: 'Yoga',
  other: 'Workout',
} as const;

export type LogActivitySport = keyof typeof LOG_ACTIVITY_SPORT_TYPES;

const METERS_PER_UNIT: Record<string, number> = {
  m: 1,
  meter: 1,
  meters: 1,
  metre: 1,
  metres: 1,
  km: 1000,
  kilometer: 1000,
  kilometers: 1000,
  kilometre: 1000,
  kilometres: 1000,
  mi: 1609.344,
  mile: 1609.344,
  miles: 1609.344,
  yd: 0.9144,
  yard: 0.9144,
  yards: 0.9144,
  ft: 0.3048,
  foot: 0.3048,
  feet: 0.3048,
};

/**
 * Parse a distance with its unit ("10 km", "6.2 mi", "1500 m", "1650 yd")
 * into meters. Throws when the unit is missing or unknown, rather than
 * guessing one.
 */
export function parseDistanceToMeters(input: string): number {
  const match = input.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/);
  const factor = match ? METERS_PER_UNIT[match[2]] : undefined;
  if (!match || factor === undefined) {
    throw new ToolInputError(`Couldn't read the distance "${input}". Give a number and a unit, e.g. "10 km", "6.2 mi", "1500 m" or "1650 yd".`);
  }
  return Math.round(Number(match[1]) * factor * 10) / 10;
}

/** Parse "HH:MM" (24-hour) into a validated "HH:MM:00" string. */
export function parseTimeOfDay(input: string): string {
  const match = input.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new ToolInputError(`Couldn't read the time "${input}". Use 24-hour HH:MM, e.g. "06:30" or "17:45".`);
  }
  return `${match[1].padStart(2, '0')}:${match[2]}:00`;
}

/**
 * Parse a body weight with its unit ("75.5 kg", "166 lb") into kilograms.
 * Throws when the unit is missing or unknown.
 */
export function parseWeightToKg(input: string): number {
  const match = input.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|lb|lbs|pounds?)$/);
  if (!match) {
    throw new ToolInputError(`Couldn't read the weight "${input}". Give a number and a unit, e.g. "75.5 kg" or "166 lb".`);
  }
  const value = Number(match[1]);
  return match[2].startsWith('k') ? value : Math.round(value * 0.45359237 * 100) / 100;
}

/** Parse a blood pressure reading ("120/80") into systolic and diastolic. */
export function parseBloodPressure(input: string): { systolic: number; diastolic: number } {
  const match = input.trim().match(/^(\d{2,3})\s*\/\s*(\d{2,3})$/);
  if (!match) {
    throw new ToolInputError(`Couldn't read the blood pressure "${input}". Use systolic/diastolic, e.g. "120/80".`);
  }
  return { systolic: Number(match[1]), diastolic: Number(match[2]) };
}
