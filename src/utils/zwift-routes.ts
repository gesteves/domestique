import { routes, segments, worlds, type Route } from 'zwift-data';
import { ToolInputError } from '../errors/index.js';
import { parseDistanceToMeters } from './activity-input.js';
import { formatClimbingRatio, formatDistance, formatLength } from './format-units.js';

/** Zwift's worlds, by the names athletes see ("Makuri Islands"). */
export const ZWIFT_WORLDS = worlds.map((w) => w.name) as [string, ...string[]];

export const ZWIFT_ROUTE_SORTS = ['distance', 'elevation_gain', 'climbing_ratio', 'xp'] as const;
export const DEFAULT_ZWIFT_ROUTES = 10;

export interface SearchZwiftRoutesInput {
  sport: 'cycling' | 'running';
  query?: string;
  world?: string;
  segment?: string;
  min_distance?: string;
  max_distance?: string;
  min_elevation_gain?: string;
  max_elevation_gain?: string;
  min_climbing_ratio?: string;
  max_climbing_ratio?: string;
  loops_only?: boolean;
  include_event_only?: boolean;
  sort_by?: (typeof ZWIFT_ROUTE_SORTS)[number];
  order?: 'asc' | 'desc';
  limit?: number;
}

const WORLD_NAMES = new Map(worlds.map((w) => [w.slug, w.name]));
const SEGMENTS = new Map(segments.map((s) => [s.slug, s]));

/** Meters climbed per kilometer. */
const climbingRatio = (r: Route) => r.elevation / r.distance;

const SORT_VALUES: Record<(typeof ZWIFT_ROUTE_SORTS)[number], (r: Route) => number | undefined> = {
  distance: (r) => r.distance,
  elevation_gain: (r) => r.elevation,
  climbing_ratio: climbingRatio,
  xp: (r) => r.experience,
};

/** Lowercase, without accents, so "sacre" finds "Sacré Trois!". */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Parse climbing per distance ("6 m/km", "30 ft/mi") into meters per kilometer. */
function parseClimbingRatio(input: string): number {
  const match = input.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m\/km|ft\/mi)$/);
  if (!match) {
    throw new ToolInputError(`Couldn't read the climbing ratio "${input}". Give a number and a unit, e.g. "6 m/km" or "30 ft/mi".`);
  }
  return Number(match[1]) * (match[2] === 'm/km' ? 1 : 0.3048 / 1.609344);
}

/** A test for a value between two optional bounds, both inclusive. */
function within(name: string, min: string | undefined, max: string | undefined, parse: (input: string) => number): (value: number) => boolean {
  const low = min === undefined ? -Infinity : parse(min);
  const high = max === undefined ? Infinity : parse(max);
  if (low > high) throw new ToolInputError(`min_${name} (${min}) is more than max_${name} (${max}).`);
  return (value) => value >= low && value <= high;
}

function describeRoute(route: Route) {
  // Free rides often start nearer the route than events do.
  const freeRide = !route.eventOnly && route.leadInDistanceFreeRide !== undefined;
  const leadIn = freeRide ? route.leadInDistanceFreeRide : route.leadInDistance;
  const leadInElevation = freeRide ? route.leadInElevationFreeRide : route.leadInElevation;
  return {
    name: route.name,
    world: WORLD_NAMES.get(route.world) ?? route.world,
    distance: formatDistance(route.distance, false),
    elevation_gain: formatLength(route.elevation),
    climbing_ratio: formatClimbingRatio(climbingRatio(route)),
    lead_in_distance: leadIn === undefined ? undefined : formatDistance(leadIn, false),
    lead_in_elevation_gain: leadInElevation === undefined ? undefined : formatLength(leadInElevation),
    is_loop: route.lap,
    event_only: route.eventOnly || undefined,
    segments: route.segments.flatMap((slug) => {
      const segment = SEGMENTS.get(slug);
      if (!segment) return [];
      const times = route.segmentsOnRoute.filter((s) => s.segment === slug).length;
      return [{ name: segment.name, type: segment.type, times: times || undefined }];
    }),
    xp: route.experience,
    zwift_insider_url: route.zwiftInsiderUrl,
  };
}

/** Filter and sort Zwift's routes, from the list in the `zwift-data` package. */
export function searchZwiftRoutes(input: SearchZwiftRoutesInput) {
  const distance = within('distance', input.min_distance, input.max_distance, parseDistanceToMeters);
  const elevation = within('elevation_gain', input.min_elevation_gain, input.max_elevation_gain, parseDistanceToMeters);
  const ratio = within('climbing_ratio', input.min_climbing_ratio, input.max_climbing_ratio, parseClimbingRatio);
  const query = input.query === undefined ? undefined : plain(input.query);
  const segment = input.segment === undefined ? undefined : plain(input.segment);

  const matches = routes.filter(
    (r) =>
      r.sports.includes(input.sport) &&
      (input.include_event_only || !r.eventOnly) &&
      (!input.loops_only || r.lap) &&
      (input.world === undefined || WORLD_NAMES.get(r.world) === input.world) &&
      (query === undefined || plain(r.name).includes(query)) &&
      (segment === undefined || r.segments.some((slug) => plain(SEGMENTS.get(slug)?.name ?? '').includes(segment))) &&
      distance(r.distance * 1000) &&
      elevation(r.elevation) &&
      ratio(climbingRatio(r))
  );

  const valueOf = SORT_VALUES[input.sort_by ?? 'distance'];
  const direction = input.order === 'desc' ? -1 : 1;
  matches.sort((a, b) => {
    const [x, y] = [valueOf(a), valueOf(b)];
    // Routes without the value go last, whichever the direction.
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return (x - y) * direction || b.distance - a.distance || a.name.localeCompare(b.name);
  });

  return {
    total_matches: matches.length,
    routes: matches.slice(0, input.limit ?? DEFAULT_ZWIFT_ROUTES).map(describeRoute),
  };
}
