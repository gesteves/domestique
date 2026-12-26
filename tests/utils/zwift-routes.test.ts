import { describe, expect, it } from 'vitest';
import { searchZwiftRoutes, ZWIFT_WORLDS } from '../../src/utils/zwift-routes.js';
import { METRIC_DEFAULTS, runWithUnitPreferences } from '../../src/utils/unit-context.js';

const names = (result: ReturnType<typeof searchZwiftRoutes>) => result.routes.map((r) => r.name);
const km = (value: string) => Number(value.replace(' km', ''));

describe('searchZwiftRoutes', () => {
  it('describes a route in the athlete\'s units', () => {
    const search = () => searchZwiftRoutes({ sport: 'cycling', query: 'tempus fugit' }).routes[0];
    expect(search()).toMatchObject({
      name: 'Tempus Fugit',
      world: 'Watopia',
      distance: '17.2 km',
      elevation_gain: '26 m',
      climbing_ratio: '1.5 m/km',
      lead_in_distance: '2.5 km',
      is_loop: true,
      event_only: undefined,
      zwift_insider_url: 'https://zwiftinsider.com/route/tempus-fugit',
    });
    expect(runWithUnitPreferences({ ...METRIC_DEFAULTS, system: 'imperial' }, search)).toMatchObject({
      distance: '10.7 mi',
      elevation_gain: '85 ft',
      climbing_ratio: '8.0 ft/mi',
    });
  });

  it('finds the flattest routes that cover a distance', () => {
    const { routes } = searchZwiftRoutes({ sport: 'cycling', min_distance: '68 km', sort_by: 'climbing_ratio' });
    expect(routes[0]).toMatchObject({ name: 'The Watopia 150!', elevation_gain: '0 m' });
    expect(routes[1].name).toBe('Sacre Bleu');
    expect(routes.every((r) => km(r.distance) >= 68)).toBe(true);
  });

  it('puts the longer route first when routes tie', () => {
    const flat = searchZwiftRoutes({ sport: 'cycling', max_elevation_gain: '0 m', sort_by: 'elevation_gain' });
    const distances = flat.routes.map((r) => km(r.distance));
    expect(distances.length).toBeGreaterThan(1);
    expect(distances).toEqual([...distances].sort((a, b) => b - a));
  });

  it('filters by climbing, hilliness and distance in either unit system', () => {
    const metric = searchZwiftRoutes({ sport: 'cycling', max_distance: '32.18688 km', max_climbing_ratio: '6 m/km', limit: 50 });
    const imperial = searchZwiftRoutes({ sport: 'cycling', max_distance: '20 mi', max_climbing_ratio: '31.68 ft/mi', limit: 50 });
    expect(metric.total_matches).toBeGreaterThan(0);
    expect(names(imperial)).toEqual(names(metric));
    expect(searchZwiftRoutes({ sport: 'cycling', min_elevation_gain: '3281 ft' }).total_matches).toBeGreaterThan(0);
  });

  it('ignores case and accents in names', () => {
    expect(names(searchZwiftRoutes({ sport: 'cycling', query: 'SACRE' }))).toEqual(expect.arrayContaining(['Sacre Bleu', 'Sacré Trois!']));
  });

  it('finds routes by segment, with how often it comes up', () => {
    const { routes } = searchZwiftRoutes({ sport: 'cycling', segment: 'lightning lap', query: 'watopia 150' });
    expect(routes[0].segments).toEqual([expect.objectContaining({ type: 'segment', times: 30 })]);
  });

  it('filters by world, and leaves out event-only routes unless asked for', () => {
    expect(ZWIFT_WORLDS).toContain('Makuri Islands');
    const base = { sport: 'cycling', world: 'New York' } as const;
    const all = searchZwiftRoutes({ ...base, include_event_only: true, limit: 50 });
    const free = searchZwiftRoutes({ ...base, limit: 50 });
    expect(free.total_matches).toBeLessThan(all.total_matches);
    expect(free.routes.every((r) => r.world === 'New York' && !r.event_only)).toBe(true);
    expect(all.routes.some((r) => r.event_only)).toBe(true);
  });

  it('leaves running-only routes out of cycling searches, and one-way routes out of loops', () => {
    const count = (extra: object) => searchZwiftRoutes({ sport: 'cycling', ...extra }).total_matches;
    expect(count({})).toBeLessThan(searchZwiftRoutes({ sport: 'running' }).total_matches);
    expect(count({ loops_only: true })).toBeLessThan(count({}));
  });

  it('sorts routes without XP last in both directions', () => {
    for (const order of ['asc', 'desc'] as const) {
      const { routes, total_matches } = searchZwiftRoutes({ sport: 'running', world: 'Watopia', include_event_only: true, sort_by: 'xp', order, limit: 50 });
      expect(total_matches).toBeGreaterThan(50);
      expect(routes[0].xp).toBeDefined();
    }
  });

  it('limits the routes but counts every match', () => {
    const result = searchZwiftRoutes({ sport: 'cycling' });
    expect(result.routes).toHaveLength(10);
    expect(result.total_matches).toBeGreaterThan(200);
    expect(searchZwiftRoutes({ sport: 'cycling', query: 'no such route' })).toEqual({ total_matches: 0, routes: [] });
  });

  it('explains bad input', () => {
    expect(() => searchZwiftRoutes({ sport: 'cycling', min_distance: '40' })).toThrow('distance "40"');
    expect(() => searchZwiftRoutes({ sport: 'cycling', max_climbing_ratio: '1%' })).toThrow('climbing ratio "1%"');
    expect(() => searchZwiftRoutes({ sport: 'cycling', min_distance: '50 km', max_distance: '20 km' })).toThrow('min_distance (50 km) is more than max_distance (20 km)');
  });
});
