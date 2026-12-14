import type { IntervalsClient, SportProfileThresholds } from '../clients/intervals.js';
import type { StrideClient } from '../clients/stride.js';
import { getRedisClient } from '../utils/redis.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { getTodayInTimezone } from '../utils/tz.js';
import { DOMESTIQUE_TAG } from '../utils/workout-utils.js';
import type { RetryOutcome } from './redis-retry-queue.js';

const SCOPE = 'ThresholdSync';

type Sport = 'Ride' | 'Run' | 'Swim';
type ProfileKey = 'ftp' | 'threshold_pace' | 'lthr' | 'max_hr';

/**
 * One threshold both apps hold. Values are compared in Stride's units
 * (watts, seconds per km, bpm), rounded to whole numbers, which is how
 * Stride stores them; comparing rounded values is also what stops a
 * converted pace from bouncing between the apps.
 */
interface ThresholdSpec {
  field: string;
  /** The Intervals.icu sport profile, found by the activity type it covers. */
  sport: Sport;
  profileKey: ProfileKey;
  /** Stride metrics to read, most specific first: the first one set is the value. */
  strideRead: string[];
  /** The Stride metric a change from Intervals.icu is written to. */
  strideWrite: string;
  label: string;
  format: (value: number) => string;
}

const bpm = (value: number) => `${value} bpm`;
const pace = (secondsPerKm: number) =>
  `${Math.floor(secondsPerKm / 60)}:${String(secondsPerKm % 60).padStart(2, '0')}/km`;

const heartRate = (sport: Sport, prefix: string, kind: 'THRESHOLD' | 'MAX', label: string): ThresholdSpec => ({
  field: `${sport.toLowerCase()}_${kind === 'THRESHOLD' ? 'lthr' : 'max_hr'}`,
  sport,
  profileKey: kind === 'THRESHOLD' ? 'lthr' : 'max_hr',
  strideRead: [`${prefix}_${kind}_HEART_RATE`, `${kind}_HEART_RATE`],
  strideWrite: `${prefix}_${kind}_HEART_RATE`,
  label,
  format: bpm,
});

/**
 * What the sync keeps in step. Stride's swim threshold pace is left out:
 * its unit isn't what Stride documents (seconds per km), so it can't be
 * converted safely.
 */
export const THRESHOLDS: readonly ThresholdSpec[] = [
  { field: 'ftp', sport: 'Ride', profileKey: 'ftp', strideRead: ['FTP'], strideWrite: 'FTP', label: 'FTP', format: (w) => `${w} W` },
  {
    field: 'run_pace',
    sport: 'Run',
    profileKey: 'threshold_pace',
    strideRead: ['RUNNING_THRESHOLD_PACE'],
    strideWrite: 'RUNNING_THRESHOLD_PACE',
    label: 'run threshold pace',
    format: pace,
  },
  heartRate('Ride', 'CYCLING', 'THRESHOLD', 'cycling threshold HR'),
  heartRate('Run', 'RUNNING', 'THRESHOLD', 'running threshold HR'),
  heartRate('Swim', 'SWIMMING', 'THRESHOLD', 'swimming threshold HR'),
  heartRate('Ride', 'CYCLING', 'MAX', 'cycling max HR'),
  heartRate('Run', 'RUNNING', 'MAX', 'running max HR'),
  heartRate('Swim', 'SWIMMING', 'MAX', 'swimming max HR'),
];

/** Field → value, in Stride's units, rounded. */
export type ThresholdValues = Partial<Record<string, number>>;

export interface ThresholdChange {
  field: string;
  from: number | null;
  to: number;
}

export interface ThresholdPlan {
  /** Changes Stride made, for Intervals.icu. */
  toIntervals: ThresholdChange[];
  /** Changes made in Intervals.icu, for Stride. */
  toStride: ThresholdChange[];
  /** The values both apps hold once the changes are written. */
  snapshot: ThresholdValues;
}

/**
 * Decide which way each threshold goes. The snapshot holds the values last
 * seen equal in both apps, so a value that differs from it changed in that
 * app since; it goes to the other app. When both changed, Stride wins.
 * A field never synced before is seeded from Stride, or from Intervals.icu
 * when Stride doesn't have it. A value that matches the snapshot is left
 * alone, which is also how each app's echo of the other's write ends.
 */
export function planThresholdSync(stride: ThresholdValues, intervals: ThresholdValues, snapshot: ThresholdValues): ThresholdPlan {
  const plan: ThresholdPlan = { toIntervals: [], toStride: [], snapshot: { ...snapshot } };
  for (const { field } of THRESHOLDS) {
    const s = stride[field];
    const i = intervals[field];
    const last = snapshot[field];
    if (s === undefined && i === undefined) continue;
    if (s !== undefined && s === i) {
      plan.snapshot[field] = s;
      continue;
    }
    const strideChanged = s !== undefined && s !== last;
    const intervalsChanged = i !== undefined && i !== last;
    if (s !== undefined && (strideChanged || last === undefined)) {
      plan.toIntervals.push({ field, from: i ?? null, to: s });
      plan.snapshot[field] = s;
    } else if (i !== undefined && intervalsChanged) {
      plan.toStride.push({ field, from: s ?? null, to: i });
      plan.snapshot[field] = i;
    }
  }
  return plan;
}

/** The clients the sync reads and writes. */
export interface ThresholdSyncTarget {
  intervals: Pick<
    IntervalsClient,
    'getSportProfileThresholds' | 'updateSportProfileThresholds' | 'createEvent' | 'getAthleteTimezone'
  >;
  stride: Pick<StrideClient, 'getCurrentMetric' | 'createMetric'>;
}

/** Redis key of the last values seen equal in both apps; per athlete. */
export const thresholdsKey = (scope?: string) => (scope ? `stride:${scope}:thresholds` : 'stride:thresholds');

const profileFor = (profiles: SportProfileThresholds[], sport: Sport) => profiles.find((p) => p.types.includes(sport));

/** A profile value in Stride's units: threshold speed in m/s becomes seconds per km. */
function fromProfile(profile: SportProfileThresholds, key: ProfileKey): number | undefined {
  const value = profile[key];
  if (typeof value !== 'number' || value <= 0) return undefined;
  return Math.round(key === 'threshold_pace' ? 1000 / value : value);
}

async function readStride(stride: ThresholdSyncTarget['stride']): Promise<ThresholdValues> {
  const types = [...new Set(THRESHOLDS.flatMap((t) => t.strideRead))];
  const metrics = new Map(
    await Promise.all(types.map(async (type) => [type, (await stride.getCurrentMetric(type))?.value] as const))
  );
  const values: ThresholdValues = {};
  for (const spec of THRESHOLDS) {
    const value = spec.strideRead.map((type) => metrics.get(type)).find((v) => typeof v === 'number' && v > 0);
    if (value !== undefined) values[spec.field] = Math.round(value);
  }
  return values;
}

function readIntervals(profiles: SportProfileThresholds[]): ThresholdValues {
  const values: ThresholdValues = {};
  for (const spec of THRESHOLDS) {
    const profile = profileFor(profiles, spec.sport);
    const value = profile ? fromProfile(profile, spec.profileKey) : undefined;
    if (value !== undefined) values[spec.field] = value;
  }
  return values;
}

const specFor = (field: string) => THRESHOLDS.find((t) => t.field === field)!;

/** Write Stride's changes to the Intervals.icu profiles, one PUT per profile. */
async function writeIntervals(
  intervals: ThresholdSyncTarget['intervals'],
  profiles: SportProfileThresholds[],
  changes: ThresholdChange[]
): Promise<ThresholdChange[]> {
  const written: ThresholdChange[] = [];
  const byProfile = new Map<SportProfileThresholds, ThresholdChange[]>();
  for (const change of changes) {
    const profile = profileFor(profiles, specFor(change.field).sport);
    if (!profile) {
      logInfo(SCOPE, `No Intervals.icu ${specFor(change.field).sport} profile for ${change.field} — skipping`);
      continue;
    }
    byProfile.set(profile, [...(byProfile.get(profile) ?? []), change]);
  }
  for (const [profile, profileChanges] of byProfile) {
    const fields: Partial<Omit<SportProfileThresholds, 'id' | 'types'>> = {};
    for (const { field, to } of profileChanges) {
      const key = specFor(field).profileKey;
      if (key === 'threshold_pace') fields.threshold_pace = Number((1000 / to).toFixed(4));
      else fields[key] = to;
      // Indoor FTP follows FTP unless the athlete set it apart.
      if (key === 'ftp' && (profile.indoor_ftp === undefined || profile.indoor_ftp === profile.ftp)) fields.indoor_ftp = to;
    }
    const recalcHrZones = profileChanges.some(({ field }) => ['lthr', 'max_hr'].includes(specFor(field).profileKey));
    await intervals.updateSportProfileThresholds(profile.id, fields, recalcHrZones);
    written.push(...profileChanges);
  }
  return written;
}

/** A NOTE on today's Intervals.icu calendar saying what came from Stride. Best effort. */
async function noteChanges(intervals: ThresholdSyncTarget['intervals'], changes: ThresholdChange[]): Promise<void> {
  if (!changes.length) return;
  const line = ({ field, from, to }: ThresholdChange) => {
    const { label, format } = specFor(field);
    return from === null ? `${label} ${format(to)}` : `${label} ${format(from)} → ${format(to)}`;
  };
  try {
    const timezone = await intervals.getAthleteTimezone();
    await intervals.createEvent({
      category: 'NOTE',
      name: changes.length === 1 ? `Stride: ${line(changes[0])}` : 'Thresholds from Stride',
      description: changes.map((c) => `- ${line(c)}`).join('\n'),
      // Intervals.icu wants a datetime here, even for a whole-day note.
      start_date_local: `${getTodayInTimezone(timezone)}T00:00:00`,
      tags: [DOMESTIQUE_TAG],
    });
  } catch (error) {
    logWarn(SCOPE, 'Writing the note about the thresholds from Stride failed', error);
  }
}

/**
 * Bring the thresholds of the two apps in step: read both afresh, decide
 * each one's direction against the snapshot, write, then save the new
 * snapshot. A failed write throws, so the queue retries with the snapshot
 * untouched; changes already written then read as equal and settle.
 */
export async function syncThresholds(target: ThresholdSyncTarget, scope: string | undefined): Promise<RetryOutcome> {
  const redis = await getRedisClient();
  if (!redis) throw new Error('Redis is not configured');
  const key = thresholdsKey(scope);
  const [stored, profiles, stride] = await Promise.all([
    redis.get(key),
    target.intervals.getSportProfileThresholds(),
    readStride(target.stride),
  ]);
  const snapshot: ThresholdValues = stored ? JSON.parse(stored) : {};
  const plan = planThresholdSync(stride, readIntervals(profiles), snapshot);

  const wrote = new Set(await writeIntervals(target.intervals, profiles, plan.toIntervals));
  const written = plan.toIntervals.filter((change) => wrote.has(change));
  // A change with no profile to go to wasn't synced: the snapshot keeps what it had.
  for (const { field } of plan.toIntervals.filter((change) => !wrote.has(change))) {
    if (snapshot[field] === undefined) delete plan.snapshot[field];
    else plan.snapshot[field] = snapshot[field];
  }
  for (const { field, to } of plan.toStride) {
    await target.stride.createMetric({ type: specFor(field).strideWrite, value: to });
  }
  await redis.set(key, JSON.stringify(plan.snapshot));

  const describe = (c: ThresholdChange) => `${c.field} ${c.from ?? '—'} → ${c.to}`;
  if (written.length) logInfo(SCOPE, `From Stride: ${written.map(describe).join(', ')}`);
  if (plan.toStride.length) logInfo(SCOPE, `To Stride: ${plan.toStride.map(describe).join(', ')}`);
  await noteChanges(target.intervals, written);
  return 'done';
}
