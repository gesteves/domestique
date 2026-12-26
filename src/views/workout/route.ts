import { worlds, type World } from 'zwift-data';

/**
 * The route behind the workout view's map: where the activity went, and what
 * to draw it on. No DOM here, so tests can cover all of it.
 */

export type LatLng = [latitude: number, longitude: number];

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

  let [south, west] = recorded[0];
  let [north, east] = recorded[0];
  for (const [lat, lng] of recorded) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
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

export function isZwift(workout: { zwift_url?: string; device?: string }): boolean {
  return !!workout.zwift_url || /^zwift/i.test(workout.device ?? '');
}

/** The Zwift world that holds most of the route. */
export function zwiftWorld(route: Route): World | null {
  const recorded = route.points.filter((p): p is LatLng => p !== null);
  return (
    worlds.find(({ bounds: [[north, west], [south, east]] }) => {
      const inside = recorded.filter(([lat, lng]) => lat <= north && lat >= south && lng >= west && lng <= east);
      return inside.length > recorded.length / 2;
    }) ?? null
  );
}

/**
 * What to draw the route on. Many Zwift worlds sit on the real place they're
 * modeled on, so coordinates alone never make an activity a Zwift one.
 */
export function chooseGround(route: Route, zwift: boolean, token: string | null): Ground {
  if (zwift) {
    const world = zwiftWorld(route);
    return world ? { kind: 'zwift', world, color: WORLD_COLORS[world.slug] ?? 'transparent' } : { kind: 'plain' };
  }
  return token ? { kind: 'mapbox', token } : { kind: 'plain' };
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
