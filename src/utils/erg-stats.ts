import { bucketMean, type RawActivityStream } from './streams.js';

/**
 * A longer gap between samples is a pause in the recording, such as the rest
 * between intervals. Strokes are seconds apart, and gaps of up to 18 seconds
 * come up in easy rowing.
 */
const PAUSE_SECONDS = 30;

/** The fields of an Intervals.icu interval used here. */
interface ErgInterval {
  group_id?: string | null;
  start_time: number;
  end_time: number;
  distance?: number | null;
  average_watts?: number | null;
  average_speed?: number | null;
}

interface ErgGroup {
  id: string;
  average_watts?: number | null;
  average_speed?: number | null;
}

/** Elapsed time and average power of a stretch of an erg session, leaving pauses out. */
function recordedStats(streams: RawActivityStream[], start: number, end: number): { watts: number | null; paused: number } {
  const time = streams.find((s) => s.type === 'time')?.data ?? [];
  const watts = streams.find((s) => s.type === 'watts')?.data;
  let joules = 0;
  let seconds = 0;
  let paused = 0;
  for (let i = 0; i < time.length - 1; i++) {
    const [from, to] = [time[i], time[i + 1]];
    if (from == null || to == null) continue;
    const held = Math.min(to, end) - Math.max(from, start);
    if (held <= 0) continue;
    if (to - from > PAUSE_SECONDS) {
      paused += held;
      continue;
    }
    const power = bucketMean(watts, [i, i]);
    if (power == null) continue;
    joules += power * held;
    seconds += held;
  }
  return { watts: seconds > 0 ? joules / seconds : null, paused };
}

/**
 * Average power of a rowing or SkiErg session, weighted by time: the machines
 * record a sample per stroke, not per second, so a plain mean counts quick
 * strokes too much. Each sample holds until the next one, except over a pause.
 * Null when no power was recorded.
 */
export function averageErgPower(streams: RawActivityStream[]): number | null {
  return recordedStats(streams, 0, Infinity).watts;
}

/**
 * Complete an erg session's intervals and groups from its streams.
 * Intervals.icu leaves out their average power, and counts a pause in the
 * recording as part of the interval before it, which makes its speed far too
 * low. Power it does give, and the speed of intervals without a pause, are kept.
 */
export function withErgStats<I extends ErgInterval, G extends ErgGroup>(
  intervals: I[],
  groups: G[],
  streams: RawActivityStream[]
): { intervals: I[]; groups: G[] } {
  const measured = intervals.map((interval) => {
    const { watts, paused } = recordedStats(streams, interval.start_time, interval.end_time);
    const seconds = interval.end_time - interval.start_time - paused;
    const pausedSpeed = paused > 0 && interval.distance && seconds > 0 ? interval.distance / seconds : null;
    return {
      seconds,
      paused,
      interval: {
        ...interval,
        average_watts: interval.average_watts ?? watts ?? undefined,
        average_speed: pausedSpeed ?? interval.average_speed ?? undefined,
      },
    };
  });

  return {
    intervals: measured.map((m) => m.interval),
    groups: groups.map((group) => {
      const members = measured.filter((m) => m.interval.group_id === group.id);
      /** The members' average of a value, weighted by their duration. */
      const mean = (value: (interval: ErgInterval) => number | null | undefined) => {
        let sum = 0;
        let seconds = 0;
        for (const m of members) {
          const v = value(m.interval);
          if (v == null || m.seconds <= 0) continue;
          sum += v * m.seconds;
          seconds += m.seconds;
        }
        return seconds > 0 ? sum / seconds : undefined;
      };
      return {
        ...group,
        average_watts: group.average_watts ?? mean((i) => i.average_watts),
        average_speed: members.some((m) => m.paused > 0) ? mean((i) => i.average_speed) : group.average_speed ?? undefined,
      };
    }),
  };
}
