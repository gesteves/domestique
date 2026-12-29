/**
 * The Intervals.icu custom fields the Whoop sync writes
 * (`whoop-intervals-sync.ts`), and their definitions, so `/settings` can
 * create the ones an athlete is missing. The sync skips a field the athlete
 * hasn't created, so the codes must match exactly.
 */

/** Where a field lives in Intervals.icu: a wellness record or an activity. */
export type CustomFieldKind = 'wellness' | 'activity';

/** A custom field to create: its kind and code, and how Intervals.icu shows it. */
export interface CustomField {
  kind: CustomFieldKind;
  code: string;
  /** What it holds, for the settings page. */
  holds: string;
  /** The field's name in Intervals.icu. */
  name: string;
  description: string;
  /** Intervals.icu's custom item `content`: display and validation settings. */
  content: Record<string, unknown>;
}

/** Shared display settings: a number shown as a gauge, centered. */
function numeric(options: { code: string; name: string; max: number; suffix?: string; decimals: number; link: string }) {
  return {
    code: options.code,
    name: options.name,
    type: 'numeric',
    min: 0,
    max: options.max,
    gauge: true,
    units: options.suffix ?? '',
    prefix: '',
    suffix: options.suffix ?? '',
    number_format: `.${options.decimals}f`,
    text_align: 'center',
    text_wrap: 'no',
    link: options.link,
  };
}

const WHOOP_101 = 'https://developer.whoop.com/docs/whoop-101';

/** Every field the Whoop sync writes. */
export const WHOOP_FIELDS: readonly CustomField[] = [
  {
    kind: 'wellness',
    code: 'WhoopStrain',
    holds: 'Day strain',
    name: 'Whoop Strain',
    description: "Whoop's day strain: the load on your cardiovascular system over the day, from 0 to 21. Copied by Domestique.",
    content: { ...numeric({ code: 'WhoopStrain', name: 'Whoop Strain', max: 21, decimals: 1, link: WHOOP_101 }), icon: 'mdi-weight-lifter', color: '#0093e7' },
  },
  {
    kind: 'wellness',
    code: 'WhoopSleepPerformance',
    holds: 'Sleep performance',
    name: 'Whoop Sleep Performance',
    description: 'How much of the sleep you needed you got, as Whoop scores it. Copied by Domestique.',
    content: {
      ...numeric({ code: 'WhoopSleepPerformance', name: 'Whoop Sleep Performance', max: 100, suffix: '%', decimals: 0, link: WHOOP_101 }),
      icon: 'mdi-power-sleep',
      color: '#7ba1bb',
    },
  },
  {
    kind: 'wellness',
    code: 'WhoopRecovery',
    holds: 'Recovery',
    name: 'Whoop Recovery',
    description: "Whoop's recovery score: how ready your body is to take on strain that day. Copied by Domestique.",
    content: {
      ...numeric({ code: 'WhoopRecovery', name: 'Whoop Recovery', max: 100, suffix: '%', decimals: 0, link: WHOOP_101 }),
      icon: 'mdi-meditation',
      color: '#67aee6',
    },
  },
  {
    kind: 'activity',
    code: 'WhoopWorkoutStrain',
    holds: 'Workout strain',
    name: 'Whoop Strain',
    description: "Whoop's strain for this workout, from 0 to 21. Copied by Domestique.",
    content: {
      ...numeric({
        code: 'WhoopWorkoutStrain',
        name: 'Whoop Strain',
        max: 21,
        decimals: 1,
        link: 'https://developer.whoop.com/docs/developing/user-data/workout',
      }),
      inline: true,
      aggregate: 'SUM',
      color: '#333333',
    },
  },
];

/**
 * Codes of the fields the Whoop sync writes, for the athlete to see in
 * Intervals.icu. Domestique's tools read Whoop live, so they neither show
 * nor write these copies: a copy can be stale (Whoop rescored a workout
 * after the sync gave up) and would show the same metric twice.
 */
export const WHOOP_FIELD_CODES: ReadonlySet<string> = new Set(WHOOP_FIELDS.map((f) => f.code));
