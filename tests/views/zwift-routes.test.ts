import { describe, it, expect } from 'vitest';
import { ZWIFT_TRACKS, type PackedRoute } from 'virtual:zwift-tracks';
import { routes, worlds } from 'zwift-data';
import { planRide, unpackTrack } from '../../src/views/zwift-routes/ride.js';
import { zwiftWorld } from '../../src/utils/zwift-worlds.js';

type Tracked = PackedRoute & { track: string };
const route = (key: string) => ZWIFT_TRACKS[key] as Tracked;
const tracked = Object.entries(ZWIFT_TRACKS).filter((e): e is [string, Tracked] => e[1].track !== null);

describe('packed tracks', () => {
  it('cover nearly every route, each in its own world and with its listed length', () => {
    expect(Object.keys(ZWIFT_TRACKS)).toHaveLength(routes.length);
    expect(tracked.length).toBeGreaterThan(routes.length * 0.9);
    for (const [key, r] of tracked) {
      const { points, km, altitude } = unpackTrack(r.track);
      expect(points.length, key).toBe(altitude.length);
      expect(Math.abs(km[km.length - 1] / r.km - 1), key).toBeLessThan(0.15);
      expect(zwiftWorld(points)?.name, key).toBe(key.slice(0, key.indexOf('/')));
    }
    expect(worlds.length).toBeGreaterThan(0);
  });

  it('leave out a track of another length than the route', () => {
    expect(ZWIFT_TRACKS['Innsbruck/Lutscher'].track).toBeNull();
  });
});

describe('planRide', () => {
  const flat8 = route('Watopia/Big Flat 8');

  it('rides one pass of the route without a plan', () => {
    const ride = planRide(flat8, { planned: null, leadIn: 2, loop: true });
    expect(ride.x[0]).toBe(0);
    expect(ride.x[ride.x.length - 1]).toBeCloseTo(flat8.km);
    expect(ride).toMatchObject({ laps: 1, climb: flat8.climb, lapStarts: [], beyond: 0 });
  });

  it('repeats a loop up to the planned distance, after the lead-in', () => {
    const ride = planRide(flat8, { planned: 68, leadIn: 2, loop: true });
    expect(ride.x[0]).toBe(2);
    expect(ride.x[ride.x.length - 1]).toBeCloseTo(68);
    expect(ride.laps).toBeCloseTo(66 / flat8.km);
    expect(ride.lapStarts).toEqual([2 + flat8.km, 2 + 2 * flat8.km]);
    expect(ride.climb).toBeGreaterThan(2 * flat8.climb);
    expect(ride.climb).toBeLessThan(3 * flat8.climb);
    expect(ride.x.every((d, i) => i === 0 || d >= ride.x[i - 1])).toBe(true);
    expect(ride.points).toHaveLength(ride.x.length);
    expect(ride.altitude).toHaveLength(ride.x.length);
  });

  it('adds up whole laps exactly', () => {
    const ride = planRide(flat8, { planned: 2 * flat8.km, loop: true });
    expect(ride.laps).toBeCloseTo(2);
    expect(ride.climb).toBeCloseTo(2 * flat8.climb, 0);
    expect(ride.lapStarts).toHaveLength(1);
  });

  it('stops at the end of a route that is not a loop', () => {
    const ride = planRide(flat8, { planned: 40, leadIn: 1, loop: false });
    expect(ride.laps).toBe(1);
    expect(ride.beyond).toBeCloseTo(39 - flat8.km);
  });

  it('lists each pass of a climb or sprint, but not whole-lap segments', () => {
    const mixer = route('Paris/Montmartre Mixer');
    const once = planRide(mixer, { planned: null, loop: true }).segments;
    expect(once.length).toBeGreaterThan(0);
    expect(once.every((s) => s.type !== 'segment')).toBe(true);
    expect(planRide(mixer, { planned: 2 * mixer.km, loop: true }).segments).toHaveLength(2 * once.length);
  });

  it('has no profile when the track is flat but the route climbs, and a flat one when it does not', () => {
    expect(planRide(route('Makuri Islands/Mech Isle Loop Run'), { planned: null, loop: true }).altitude).toBeNull();
    const flat = planRide(route('Watopia/The Watopia 150!'), { planned: 68, loop: true });
    expect(flat.altitude).not.toBeNull();
    expect(flat.climb).toBe(0);
  });
});
