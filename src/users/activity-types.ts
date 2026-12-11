import type { ActivityType } from '../types/index.js';

/** One Intervals.icu activity type, as athletes read it. */
export interface IntervalsSport {
  /** Intervals.icu's `type`, e.g. "VirtualRide". */
  type: string;
  /** e.g. "Virtual ride". */
  label: string;
  /** In "each ___ you upload", e.g. "virtual ride". */
  noun: string;
}

/** Intervals.icu's activity types in families, the way the task form groups them. */
export interface SportGroup {
  name: string;
  /** In "each ___ you upload", when the task picks the whole family. */
  noun: string;
  /** Domestique's broad sport for the family, to match Whoop workouts (single-user mode). */
  category: ActivityType;
  sports: IntervalsSport[];
}

const sport = (type: string, label: string, noun = label.toLowerCase()): IntervalsSport => ({ type, label, noun });

/** Every activity type Intervals.icu has, by family. */
export const SPORT_GROUPS: readonly SportGroup[] = [
  {
    name: 'Cycling',
    noun: 'ride',
    category: 'Cycling',
    sports: [
      sport('Ride', 'Ride', 'regular ride'),
      sport('VirtualRide', 'Virtual ride'),
      sport('GravelRide', 'Gravel ride'),
      sport('MountainBikeRide', 'Mountain bike ride'),
      sport('EBikeRide', 'E-bike ride'),
      sport('EMountainBikeRide', 'E-mountain bike ride'),
      sport('TrackRide', 'Track ride'),
      sport('Cyclocross', 'Cyclocross', 'cyclocross ride'),
      sport('Velomobile', 'Velomobile', 'velomobile ride'),
      sport('Handcycle', 'Handcycle', 'handcycle ride'),
    ],
  },
  {
    name: 'Running',
    noun: 'run',
    category: 'Running',
    sports: [sport('Run', 'Run', 'regular run'), sport('VirtualRun', 'Virtual run'), sport('TrailRun', 'Trail run')],
  },
  {
    name: 'Swimming',
    noun: 'swim',
    category: 'Swimming',
    sports: [sport('Swim', 'Swim', 'pool swim'), sport('OpenWaterSwim', 'Open water swim')],
  },
  {
    name: 'Walking and hiking',
    noun: 'walk or hike',
    category: 'Hiking',
    sports: [sport('Walk', 'Walk'), sport('Hike', 'Hike'), sport('Snowshoe', 'Snowshoe', 'snowshoe hike')],
  },
  {
    name: 'Winter sports',
    noun: 'winter sport session',
    category: 'Skiing',
    sports: [
      sport('AlpineSki', 'Alpine ski', 'alpine ski session'),
      sport('BackcountrySki', 'Backcountry ski', 'backcountry ski session'),
      sport('NordicSki', 'Nordic ski', 'Nordic ski session'),
      sport('RollerSki', 'Roller ski', 'roller ski session'),
      sport('VirtualSki', 'Virtual ski', 'virtual ski session'),
      sport('Snowboard', 'Snowboard', 'snowboard session'),
      sport('IceSkate', 'Ice skate', 'ice skate'),
    ],
  },
  {
    name: 'Water sports',
    noun: 'water sport session',
    category: 'Rowing',
    sports: [
      sport('Rowing', 'Row'),
      sport('VirtualRow', 'Virtual row'),
      sport('Canoeing', 'Canoe', 'canoe trip'),
      sport('Kayaking', 'Kayak', 'kayak trip'),
      sport('StandUpPaddling', 'Stand-up paddle', 'stand-up paddle session'),
      sport('Surfing', 'Surf', 'surf session'),
      sport('Kitesurf', 'Kitesurf', 'kitesurf session'),
      sport('Windsurf', 'Windsurf', 'windsurf session'),
      sport('Sail', 'Sail'),
      sport('WaterSport', 'Other water sport', 'other water sport session'),
    ],
  },
  {
    name: 'Gym and fitness',
    noun: 'gym session',
    category: 'Strength',
    sports: [
      sport('WeightTraining', 'Weight training', 'weight training session'),
      sport('Workout', 'Workout'),
      sport('Crossfit', 'CrossFit', 'CrossFit workout'),
      sport('HighIntensityIntervalTraining', 'HIIT', 'HIIT workout'),
      sport('Elliptical', 'Elliptical', 'elliptical session'),
      sport('StairStepper', 'Stair stepper', 'stair stepper session'),
      sport('Pilates', 'Pilates', 'Pilates session'),
      sport('Yoga', 'Yoga', 'yoga session'),
      sport('RockClimbing', 'Rock climbing', 'climbing session'),
    ],
  },
  {
    name: 'Racket and team sports',
    noun: 'racket or team sport session',
    category: 'Other',
    sports: [
      sport('Tennis', 'Tennis', 'tennis session'),
      sport('Padel', 'Padel', 'padel session'),
      sport('Pickleball', 'Pickleball', 'pickleball session'),
      sport('Badminton', 'Badminton', 'badminton session'),
      sport('Squash', 'Squash', 'squash session'),
      sport('Racquetball', 'Racquetball', 'racquetball session'),
      sport('TableTennis', 'Table tennis', 'table tennis session'),
      sport('Golf', 'Golf', 'golf round'),
      sport('Soccer', 'Soccer', 'soccer game'),
      sport('Hockey', 'Hockey', 'hockey game'),
      sport('Rugby', 'Rugby', 'rugby game'),
    ],
  },
  {
    name: 'Other',
    noun: 'other activity',
    category: 'Other',
    sports: [
      sport('InlineSkate', 'Inline skate', 'inline skate'),
      sport('Skateboard', 'Skateboard', 'skateboard session'),
      sport('Wheelchair', 'Wheelchair', 'wheelchair session'),
      sport('Transition', 'Transition'),
      sport('Other', 'Other', 'other activity'),
    ],
  },
];

/** Every Intervals.icu activity type, in the form's order. */
export const INTERVALS_SPORTS: readonly IntervalsSport[] = SPORT_GROUPS.flatMap((group) => group.sports);

const BY_TYPE = new Map(INTERVALS_SPORTS.map((s) => [s.type, s]));
const GROUP_OF = new Map(SPORT_GROUPS.flatMap((group) => group.sports.map((s) => [s.type, group] as const)));

/** The Intervals.icu type, if it's one. */
export function intervalsSport(type: string): IntervalsSport | undefined {
  return BY_TYPE.get(type);
}

/** The family an Intervals.icu type belongs to. */
export function sportGroupOf(type: string): SportGroup | undefined {
  return GROUP_OF.get(type);
}

/** Known Intervals.icu types only, each once, in the form's order. */
export function sortSports(types: Iterable<string>): string[] {
  const picked = new Set(types);
  return INTERVALS_SPORTS.filter((s) => picked.has(s.type)).map((s) => s.type);
}

/** What a new upload task runs for: every kind of ride, run and swim. */
export const DEFAULT_TASK_SPORTS: readonly string[] = SPORT_GROUPS.filter((g) => ['Cycling', 'Running', 'Swimming'].includes(g.name)).flatMap(
  (g) => g.sports.map((s) => s.type),
);
