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

/** Parse a speed ("34 km/h", "21 mph") or a running pace ("5:45/km", "9:15/mi") into kilometers per hour. */
export function parseSpeedToKph(input: string): number {
  const text = input.trim().toLowerCase();
  const speed = text.match(/^(\d+(?:\.\d+)?)\s*(km\/h|kph|mph)$/);
  const pace = text.match(/^(\d{1,2}):([0-5]\d)\s*(?:min)?\s*\/\s*(km|mi)$/);
  const kph = speed
    ? Number(speed[1]) * (speed[2] === 'mph' ? 1.609344 : 1)
    : pace
      ? (3600 / (Number(pace[1]) * 60 + Number(pace[2]))) * (pace[3] === 'mi' ? 1.609344 : 1)
      : NaN;
  if (!Number.isFinite(kph) || kph <= 0) {
    throw new ToolInputError(`Couldn't read the speed "${input}". Give a speed or a pace with its unit, e.g. "34 km/h", "21 mph" or "5:45/km".`);
  }
  return kph;
}

const PACE_METERS: Record<string, number> = { km: 1000, mi: 1609.344, '100m': 100, '100yd': 91.44 };

/** Slowest and fastest threshold speeds taken as real, in m/s: 15:00 to 2:20 per km, and 5:00 to 0:45 per 100 m. */
const THRESHOLD_SPEED_RANGE = {
  running: { min: 1000 / 900, max: 1000 / 140 },
  swimming: { min: 100 / 300, max: 100 / 45 },
};

/**
 * Parse a threshold pace ("4:15/km", "6:50/mi", "1:35/100m", "95s/100yd")
 * into a speed in m/s, as Intervals.icu stores it. Throws when the unit is
 * missing, or the pace isn't a plausible one for the sport (such as a pace
 * per km for a swim).
 */
export function parseThresholdPace(input: string, sport: 'running' | 'swimming'): number {
  const match = input.trim().toLowerCase().match(/^(?:(\d{1,2}):([0-5]\d)|(\d{1,3})\s*s)\s*\/\s*(km|mi|100\s?m|100\s?yd)$/);
  const example = sport === 'running' ? '"4:15/km" or "6:50/mi"' : '"1:35/100m" or "1:27/100yd"';
  if (!match) {
    throw new ToolInputError(`Couldn't read the threshold pace "${input}". Give minutes and seconds with a unit, e.g. ${example}.`);
  }
  const seconds = match[3] ? Number(match[3]) : Number(match[1]) * 60 + Number(match[2]);
  const speed = PACE_METERS[match[4].replace(/\s/, '')] / seconds;
  const { min, max } = THRESHOLD_SPEED_RANGE[sport];
  if (!(speed >= min && speed <= max)) {
    throw new ToolInputError(`"${input}" isn't a plausible ${sport} threshold pace. Check the value and its unit, e.g. ${example}.`);
  }
  return speed;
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
