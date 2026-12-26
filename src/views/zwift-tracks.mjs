// The track of every Zwift route, for the Zwift routes view: a Vite plugin
// that serves them as `virtual:zwift-tracks`. The zwift-data package keeps
// them at full detail (33 MB on disk); here each is simplified and packed into
// a string, so the page can hold them all. Built with the view, so there's no
// generated file to commit. src/views/zwift-routes/ride.ts unpacks them.
import { routes, segments, worlds } from 'zwift-data';
import { routes as latlng } from 'zwift-data/streams/latlng';
import { routes as distance } from 'zwift-data/streams/distance';
import { routes as altitude } from 'zwift-data/streams/altitude';

const ID = 'virtual:zwift-tracks';
/** How far the drawn line may be from the road, and the profile from the real one, in meters. */
const TOLERANCE = { position: 8, altitude: 1.5 };
/** A track this much longer or shorter than the route is of something else. */
const MAX_LENGTH_MISMATCH = 0.1;
const METERS_PER_DEGREE = 111_320;

/** Douglas-Peucker over position and altitude together: the indexes to keep. */
function simplify(track, along, heights) {
  const scale = Math.cos((track[0][0] * Math.PI) / 180);
  const points = track.map(([lat, lng], i) => [
    (lng * METERS_PER_DEGREE * scale) / TOLERANCE.position,
    (lat * METERS_PER_DEGREE) / TOLERANCE.position,
    heights[i] / TOLERANCE.altitude,
  ]);
  const keep = new Set([0, track.length - 1]);
  const stack = [[0, track.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const length = along[to] - along[from];
    let [far, farthest] = [1, -1];
    for (let i = from + 1; i < to; i++) {
      const t = length ? (along[i] - along[from]) / length : 0;
      const off = Math.hypot(...points[i].map((v, k) => v - (points[from][k] + t * (points[to][k] - points[from][k]))));
      if (off > far) [far, farthest] = [off, i];
    }
    if (farthest !== -1) {
      keep.add(farthest);
      stack.push([from, farthest], [farthest, to]);
    }
  }
  return [...keep].sort((a, b) => a - b);
}

/** Integers as text, small ones in one character: the encoding of Google's polylines. */
function pack(numbers) {
  let text = '';
  for (const n of numbers) {
    let value = n < 0 ? ~(n << 1) : n << 1;
    while (value >= 0x20) {
      text += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    text += String.fromCharCode(value + 63);
  }
  return text;
}

function packTrack(route) {
  const [track, along, heights] = [latlng[route.slug], distance[route.slug], altitude[route.slug]];
  if (!track || track.length < 2 || along?.length !== track.length || heights?.length !== track.length) return null;
  const length = along.at(-1) / 1000;
  if (Math.abs(length - route.distance) > route.distance * MAX_LENGTH_MISMATCH) return null;
  let previous = [0, 0, 0, 0];
  return pack(
    simplify(track, along, heights).flatMap((i) => {
      // 0.00001 degrees (about 1 m), 10 m along, and half a meter of height.
      const values = [track[i][0] * 1e5, track[i][1] * 1e5, along[i] / 10, heights[i] * 2].map(Math.round);
      const delta = values.map((v, k) => v - previous[k]);
      previous = values;
      return delta;
    })
  );
}

export function zwiftTracks() {
  const names = new Map(worlds.map((w) => [w.slug, w.name]));
  const known = new Map(segments.map((s) => [s.slug, s]));
  const load = () =>
    Object.fromEntries(
      routes.map((r) => [
        `${names.get(r.world) ?? r.world}/${r.name}`,
        {
          km: r.distance,
          climb: r.elevation,
          track: packTrack(r),
          segments: r.segmentsOnRoute.flatMap(({ from, to, segment }) => {
            const s = known.get(segment);
            return s ? [{ name: s.name, type: s.type, from, to }] : [];
          }),
        },
      ])
    );
  return {
    name: 'zwift-tracks',
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    load: (id) => (id === `\0${ID}` ? `export const ZWIFT_TRACKS = JSON.parse(${JSON.stringify(JSON.stringify(load()))});` : null),
  };
}
