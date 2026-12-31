import { bisectLeft, bisectRight } from 'd3-array';
import type { World } from 'zwift-data';
import { zwiftWorld, type LatLng } from '../../utils/zwift-worlds.js';

/**
 * The route behind the workout view's map: where the activity went, and what
 * to draw it on. No DOM here, so tests can cover all of it.
 */

export type { LatLng };

export interface Route {
  /** One position per stream sample, null where none was recorded: the same indexes as the charts. */
  points: Array<LatLng | null>;
  /** South-west and north-east corners. */
  bounds: [LatLng, LatLng];
  start: LatLng;
  finish: LatLng;
}

export type Ground =
  | { kind: 'zwift'; world: World; color: string }
  | { kind: 'mapbox'; token: string }
  /** The route alone. */
  | { kind: 'plain' };

/** Below this, the track is GPS drift on the spot rather than a route. */
const MIN_EXTENT_METERS = 100;
const METERS_PER_DEGREE = 111_320;

/**
 * What surrounds each world's image. From zwiftmap (MIT, Andi Pätzold):
 * https://github.com/andipaetzold/zwiftmap/blob/main/backend/src/shared/image/world.ts
 */
const WORLD_COLORS: Record<string, string> = {
  bologna: '#b9b9b8',
  'crit-city': '#7c9938',
  france: '#6f992d',
  innsbruck: '#7c9938',
  london: '#6f992d',
  'makuri-islands': '#7d9a35',
  'new-york': '#bbbbb7',
  paris: '#b9b9b9',
  richmond: '#7c9938',
  scotland: '#aba73a',
  watopia: '#0884e2',
  yorkshire: '#7c9938',
};

/**
 * The worlds whose image Zwift publishes a quarter turn clockwise from north.
 * Their bounds are for the map with north at the top, and zwift-data doesn't
 * say which ones are turned: compare a new world's routes with its roads.
 */
const TURNED_WORLDS = new Set(['makuri-islands', 'france', 'paris', 'scotland']);

/** The route from the latitude and longitude channels, or null when there's none worth a map. */
export function buildRoute(latitude: Array<number | null> | undefined, longitude: Array<number | null> | undefined): Route | null {
  if (!latitude || !longitude) return null;
  const points = latitude.map((lat, i): LatLng | null => {
    const lng = longitude[i];
    // 0, 0 is what a device writes before it has a fix.
    return lat == null || lng == null || (lat === 0 && lng === 0) ? null : [lat, lng];
  });
  const recorded = points.filter((p): p is LatLng => p !== null);
  if (recorded.length < 2) return null;

  const [[south, west], [north, east]] = boundsOf(recorded);
  const height = (north - south) * METERS_PER_DEGREE;
  const width = (east - west) * METERS_PER_DEGREE * Math.cos((((north + south) / 2) * Math.PI) / 180);
  if (Math.hypot(width, height) < MIN_EXTENT_METERS) return null;

  return {
    points,
    bounds: [
      [south, west],
      [north, east],
    ],
    start: recorded[0],
    finish: recorded[recorded.length - 1],
  };
}

function boundsOf(recorded: LatLng[]): Route['bounds'] {
  let [south, west] = recorded[0];
  let [north, east] = recorded[0];
  for (const [lat, lng] of recorded) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
  return [
    [south, west],
    [north, east],
  ];
}

/** The route as lines, from sample `from` to sample `to`, broken where the position is missing. */
export function routeLines(points: Array<LatLng | null>, from = 0, to = points.length - 1): LatLng[][] {
  const lines: LatLng[][] = [];
  let line: LatLng[] = [];
  for (let i = Math.max(0, from); i <= Math.min(to, points.length - 1); i++) {
    const point = points[i];
    if (point) line.push(point);
    else if (line.length) {
      lines.push(line);
      line = [];
    }
  }
  if (line.length) lines.push(line);
  return lines.filter((l) => l.length > 1);
}

/** First and last sample of a section: at least the two around it, so a short sprint still shows on the map. */
export function samplesBetween(x: number[], from: number, to: number): [number, number] {
  const [first, last] = [bisectLeft(x, from), bisectRight(x, to) - 1];
  return last - first >= 1 ? [first, last] : [Math.max(0, bisectRight(x, from) - 1), Math.min(x.length - 1, bisectLeft(x, to))];
}

/**
 * What to draw the route on. Many Zwift worlds sit on the real place they're
 * modeled on, so coordinates alone never make an activity a Zwift one.
 */
export function chooseGround(route: Route, zwift: boolean, token: string | null): Ground {
  if (zwift) {
    const world = zwiftWorld(route.points);
    return world ? { kind: 'zwift', world, color: WORLD_COLORS[world.slug] ?? 'transparent' } : { kind: 'plain' };
  }
  return token ? { kind: 'mapbox', token } : { kind: 'plain' };
}

/**
 * The route where it belongs on its ground: turned with the image in the
 * worlds that Zwift turned, so the map stays the way up it is in Zwift.
 */
export function placeRoute(route: Route, ground: Ground): Route {
  if (ground.kind !== 'zwift' || !TURNED_WORLDS.has(ground.world.slug)) return route;
  const [[north, west], [south, east]] = ground.world.bounds;
  const turn = ([lat, lng]: LatLng): LatLng => {
    const right = (lng - west) / (east - west);
    const down = (north - lat) / (north - south);
    return [north - right * (north - south), east - down * (east - west)];
  };
  const points = route.points.map((p) => p && turn(p));
  return {
    points,
    bounds: boundsOf(points.filter((p): p is LatLng => p !== null)),
    start: turn(route.start),
    finish: turn(route.finish),
  };
}

/**
 * The sample drawn nearest to a point on screen, within `reach` pixels. Laps
 * run over each other, so of the samples about as near, it takes the one
 * closest to `current`: the crosshair then follows one lap instead of jumping
 * between them.
 */
export function nearestSample(
  pixels: Array<{ x: number; y: number } | null>,
  at: { x: number; y: number },
  current: number | null,
  reach = 24
): number | null {
  const distances = pixels.map((p) => (p ? Math.hypot(p.x - at.x, p.y - at.y) : Infinity));
  const best = distances.reduce((a, b) => Math.min(a, b), Infinity);
  if (best > reach) return null;
  if (current == null) return distances.indexOf(best);
  let chosen = distances.indexOf(best);
  distances.forEach((d, i) => {
    if (d <= best + 6 && Math.abs(i - current) < Math.abs(chosen - current)) chosen = i;
  });
  return chosen;
}
