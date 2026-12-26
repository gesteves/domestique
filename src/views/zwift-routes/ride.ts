import type { PackedRoute } from 'virtual:zwift-tracks';
import type { LatLng } from '../../utils/zwift-worlds.js';

/**
 * A ride on a Zwift route: the route's track, repeated in laps until the
 * planned distance. No DOM here, so tests can cover all of it. Distances are
 * in kilometers and heights in meters; the view converts them.
 */

export interface Ride {
  points: LatLng[];
  /** Kilometers from the start of the ride, lead-in included when a distance is planned. One per point. */
  x: number[];
  /** Meters, one per point; null when the track has no usable heights. */
  altitude: number[] | null;
  /** Where each lap after the first starts, on the same scale as `x`. */
  lapStarts: number[];
  /** Passes of the route, the last one often partial. */
  laps: number;
  /** Meters climbed on the route, without the lead-in. */
  climb: number;
  /** How far the plan goes past the end of a route that isn't a loop. */
  beyond: number;
  /** Every pass of a timed climb or sprint that starts and ends within the ride. */
  segments: Array<{ name: string; type: string; from: number; to: number }>;
}

export interface Track {
  points: LatLng[];
  km: number[];
  altitude: number[];
}

/** Undo `pack` in src/views/zwift-tracks.mjs. */
export function unpackTrack(text: string): Track {
  const track: Track = { points: [], km: [], altitude: [] };
  const last = [0, 0, 0, 0];
  let [field, value, shift] = [0, 0, 0];
  for (let i = 0; i < text.length; i++) {
    const bits = text.charCodeAt(i) - 63;
    value |= (bits & 0x1f) << shift;
    shift += 5;
    if (bits & 0x20) continue;
    last[field] += value & 1 ? ~(value >> 1) : value >> 1;
    [value, shift] = [0, 0];
    if (++field < 4) continue;
    field = 0;
    track.points.push([last[0] / 1e5, last[1] / 1e5]);
    track.km.push(last[2] / 100);
    track.altitude.push(last[3] / 2);
  }
  return track;
}

/** Points along the longest straights, so the crosshair moves evenly along the whole ride. */
const TARGET_POINTS = 800;
/** A track with less than this share of the listed climbing has no real heights. */
const MIN_CLIMB_SHARE = 0.5;

/**
 * Ride a route for `planned` kilometers, of which the first `leadIn` are
 * before the route starts. Without a plan, it's one pass of the route.
 */
export function planRide(route: PackedRoute & { track: string }, { planned, leadIn = 0, loop }: { planned: number | null; leadIn?: number; loop: boolean }): Ride {
  const track = unpackTrack(route.track);
  // The track's length is a little off the listed one: go by the listed.
  const scale = route.km / track.km[track.km.length - 1];
  const km = track.km.map((d) => d * scale);
  const start = planned === null ? 0 : leadIn;
  const wanted = planned === null ? route.km : Math.max(0.1, planned - leadIn);
  const length = loop ? wanted : Math.min(wanted, route.km);
  const passes = Math.ceil(length / route.km - 1e-6);

  const step = length / TARGET_POINTS;
  const ride: Ride = { points: [], x: [], altitude: [], lapStarts: [], laps: length / route.km, climb: 0, beyond: wanted - length, segments: [] };
  const heights: number[] = [];
  // The other segments are mostly whole laps, which the profile already marks.
  const timed = route.segments.filter((s) => s.type !== 'segment');
  for (let lap = 0; lap < passes; lap++) {
    const offset = lap * route.km;
    if (lap > 0) ride.lapStarts.push(start + offset);
    for (let i = 0; i < km.length; i++) {
      if (i > 0) {
        const span = km[i] - km[i - 1];
        const parts = Math.max(1, Math.ceil(span / step));
        const end = Math.min(1, span > 0 ? (length - offset - km[i - 1]) / span : 1);
        for (let part = 1; part <= parts; part++) {
          const t = Math.min(end, part / parts);
          const between = (a: number, b: number) => a + (b - a) * t;
          const [p, q] = [track.points[i - 1], track.points[i]];
          ride.points.push([between(p[0], q[0]), between(p[1], q[1])]);
          ride.x.push(start + offset + km[i - 1] + span * t);
          heights.push(between(track.altitude[i - 1], track.altitude[i]));
          if (t === end && end < 1) break;
        }
        if (end < 1) break;
      } else {
        ride.points.push(track.points[0]);
        ride.x.push(start + offset);
        heights.push(track.altitude[0]);
      }
    }
    for (const s of timed) {
      if (offset + s.to <= length + 1e-6) ride.segments.push({ ...s, from: start + offset + s.from, to: start + offset + s.to });
    }
  }

  const gainOf = (values: number[]) => values.reduce((sum, v, i) => (i ? sum + Math.max(0, v - values[i - 1]) : 0), 0);
  const lapGain = gainOf(track.altitude);
  // Some running routes come with a track that's flat all along, whatever they climb.
  const usable = lapGain >= route.climb * MIN_CLIMB_SHARE;
  ride.altitude = usable ? heights : null;
  const whole = Math.floor(ride.laps + 1e-6);
  const rest = ride.laps - whole;
  if (rest < 1e-6 || !usable || lapGain === 0) ride.climb = route.climb * ride.laps;
  else {
    // The last lap's own share of the listed climbing: the hills may be in the part that's left out.
    const from = ride.x.findIndex((d) => d >= start + whole * route.km - 1e-6);
    ride.climb = route.climb * (whole + gainOf(heights.slice(from)) / lapGain);
  }
  return ride;
}
