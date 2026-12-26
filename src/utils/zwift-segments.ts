import { segments, type Segment } from 'zwift-data';
import type { ZwiftSegmentEffort } from '../types/index.js';
import { formatDistance, formatDuration, formatHR, formatLength, formatPercent, formatPower, formatSpeed } from './format-units.js';
import { formatAveragePace } from './interval-progression.js';
import { formatRecordedCadence } from './recorded-cadence.js';
import { bucketMean, type RawActivityStream } from './streams.js';
import { ZWIFT_SEGMENT_TRACKS } from './zwift-segment-tracks.js';
import { zwiftWorld, type LatLng } from './zwift-worlds.js';

/**
 * Finds the timed Zwift segments (climbs, sprints, laps) in a recorded
 * activity, the way Strava does: the athlete passes the segment's start,
 * follows its track, and passes its end. Checked against Strava's own efforts
 * on real rides: the same efforts, within a second.
 */

const METERS_PER_DEGREE = 111_320;
/** How near the start and the end the athlete has to pass. */
const GATE_METERS = 25;
/** How near the track they have to stay, for nearly all of it. */
const TRACK_METERS = 30;
const TRACK_SHARE = 0.95;
/** How far the distance covered can be from the segment's own. */
const LENGTH_TOLERANCE = 0.06;
const LENGTH_SLACK_METERS = 25;

type Point = { x: number; y: number };

/** The moment the athlete was nearest a gate, between two samples. */
interface Pass {
  index: number;
  off: number;
  time: number;
  distance: number;
}

interface Recording {
  points: Array<Point | null>;
  time: number[];
  distance: number[];
}

export interface SegmentMatch {
  segment: Segment;
  /** Seconds from the start of the activity. */
  start: number;
  end: number;
  /** Meters covered. */
  distance: number;
}

/** Position `u` (0 to 1) along a–b nearest to p, and how far that is. */
function nearestOnLine(p: Point, a: Point, b: Point): { u: number; off: number } {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const u = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return { u, off: Math.hypot(a.x + u * dx - p.x, a.y + u * dy - p.y) };
}

/** Each time the athlete came within reach of a gate between two samples, at the nearest moment. */
function passes({ points, time, distance }: Recording, gate: Point, from: number, to: number): Pass[] {
  const found: Pass[] = [];
  let best: Pass | null = null;
  for (let i = from; i < Math.min(to, points.length - 1); i++) {
    const [a, b] = [points[i], points[i + 1]];
    if (!a || !b) continue;
    const { u, off } = nearestOnLine(gate, a, b);
    if (off <= GATE_METERS) {
      if (!best || off < best.off) {
        best = {
          index: i,
          off,
          time: time[i] + u * (time[i + 1] - time[i]),
          distance: distance[i] + u * (distance[i + 1] - distance[i]),
        };
      }
    } else if (best) {
      found.push(best);
      best = null;
    }
  }
  if (best) found.push(best);
  return found;
}

/** The first sample at or past a distance. Distance only grows. */
function sampleAt(distance: number[], meters: number): number {
  let [low, high] = [0, distance.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (distance[middle] < meters) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Whether the athlete stayed on the track between two passes. */
function followed(recording: Recording, track: Point[], lengths: number[], start: Pass, end: Pass): boolean {
  const { points, distance } = recording;
  const total = lengths[lengths.length - 1];
  const scale = (end.distance - start.distance) / total;
  const step = Math.max(10, total / 200);
  const reach = 40 + total * 0.01;
  let [near, checked, leg] = [0, 0, 0];
  for (let along = step / 2; along < total; along += step) {
    while (lengths[leg + 1] < along) leg++;
    const u = (along - lengths[leg]) / (lengths[leg + 1] - lengths[leg] || 1);
    const [a, b] = [track[leg], track[leg + 1]];
    const expected = { x: a.x + u * (b.x - a.x), y: a.y + u * (b.y - a.y) };
    const at = start.distance + along * scale;
    checked++;
    for (let i = Math.max(0, sampleAt(distance, at - reach) - 1); i < points.length - 1 && distance[i] <= at + reach; i++) {
      const [from, to] = [points[i], points[i + 1]];
      if (from && to && nearestOnLine(expected, from, to).off < TRACK_METERS) {
        near++;
        break;
      }
    }
  }
  return checked > 0 && near / checked >= TRACK_SHARE;
}

function matchSegment(recording: Recording, segment: Segment, track: Point[]): SegmentMatch[] {
  const lengths = [0];
  for (let i = 1; i < track.length; i++) lengths.push(lengths[i - 1] + Math.hypot(track[i].x - track[i - 1].x, track[i].y - track[i - 1].y));
  const total = lengths[lengths.length - 1];
  const tolerance = total * LENGTH_TOLERANCE + LENGTH_SLACK_METERS;
  const { points, distance } = recording;

  const matches: SegmentMatch[] = [];
  for (const start of passes(recording, track[0], 0, points.length)) {
    // A lap ends where the next one starts, so only a pass well inside the last match is the same effort.
    const last = matches[matches.length - 1];
    if (last && start.time < (last.start + last.end) / 2) continue;
    const from = Math.max(start.index, sampleAt(distance, start.distance + total - tolerance) - 1);
    const to = sampleAt(distance, start.distance + total + tolerance);
    const [end] = passes(recording, track[track.length - 1], from, to)
      .filter((p) => p.time > start.time)
      .sort((a, b) => a.off - b.off);
    if (end && followed(recording, track, lengths, start, end)) {
      matches.push({ segment, start: start.time, end: end.time, distance: end.distance - start.distance });
    }
  }
  return matches;
}

/** Every pass of a Zwift segment in an activity's raw streams, in order. */
export function matchZwiftSegments(streams: RawActivityStream[]): SegmentMatch[] {
  const stream = (type: string) => streams.find((s) => s.type === type);
  const time = stream('time')?.data;
  const latlng = stream('latlng');
  const recorded = stream('distance')?.data;
  if (!time || !recorded || !latlng?.data || !latlng.data2) return [];

  const positions = time.map((_, i): LatLng | null => {
    const [lat, lng] = [latlng.data![i], latlng.data2![i]];
    return lat == null || lng == null || (lat === 0 && lng === 0) ? null : [lat, lng];
  });
  const world = zwiftWorld(positions);
  const first = positions.find((p) => p !== null);
  if (!world || !first) return [];

  const scale = Math.cos((first[0] * Math.PI) / 180) * METERS_PER_DEGREE;
  const project = (lat: number, lng: number): Point => ({ x: lng * scale, y: lat * METERS_PER_DEGREE });
  let covered = 0;
  const recording: Recording = {
    points: positions.map((p) => p && project(...p)),
    time: time.map((t, i) => t ?? i),
    distance: recorded.map((d) => (covered = Math.max(covered, d ?? 0))),
  };

  return segments
    .filter((s) => s.world === world.slug && ZWIFT_SEGMENT_TRACKS[s.slug])
    .flatMap((s) => {
      const flat = ZWIFT_SEGMENT_TRACKS[s.slug];
      const track = Array.from({ length: flat.length / 2 }, (_, i) => project(flat[2 * i], flat[2 * i + 1]));
      return matchSegment(recording, s, track);
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
}

/** The segments in an activity, as the tools return them. */
export function zwiftSegmentEfforts(streams: RawActivityStream[], activityType: string): ZwiftSegmentEffort[] {
  const time = streams.find((s) => s.type === 'time')?.data ?? [];
  const passesSoFar = new Map<string, number>();
  return matchZwiftSegments(streams).map(({ segment, start, end, distance }) => {
    const pass = (passesSoFar.get(segment.slug) ?? 0) + 1;
    passesSoFar.set(segment.slug, pass);
    const first = time.findIndex((t) => t != null && t >= Math.round(start));
    const next = time.findIndex((t) => t != null && t > Math.round(end));
    const mean = (type: string) =>
      bucketMean(streams.find((s) => s.type === type)?.data, [first, next === -1 ? time.length - 1 : next - 1]);
    const [power, hr, cadence] = [mean('watts'), mean('heartrate'), mean('cadence')];
    const speed = distance / (end - start);
    const pace = formatAveragePace(speed, activityType);
    return {
      name: segment.name,
      type: segment.type,
      pass,
      start_offset: formatDuration(start),
      duration: formatDuration(end - start),
      distance: distance < 1000 ? formatLength(distance) : formatDistance(distance / 1000, false),
      average_power: power != null ? formatPower(power) : undefined,
      average_hr: hr != null ? formatHR(hr) : undefined,
      average_cadence: cadence != null ? formatRecordedCadence(cadence, activityType) : undefined,
      average_speed: pace ? undefined : formatSpeed(speed * 3.6),
      average_pace: pace,
      average_gradient: segment.type === 'climb' && segment.avgIncline ? formatPercent(segment.avgIncline, 1) : undefined,
      climb_category: segment.climbType,
      strava_segment_url: segment.stravaSegmentUrl,
    };
  });
}
