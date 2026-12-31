import { describe, it, expect } from 'vitest';
import { worlds } from 'zwift-data';
import { buildRoute, chooseGround, nearestSample, placeRoute, routeLines } from '../../src/views/workout/route.js';
import { isZwift, zwiftWorld } from '../../src/utils/zwift-worlds.js';

const london = buildRoute([51.5, 51.505, 51.51], [-0.12, -0.125, -0.13])!;
const watopia = buildRoute([-11.66055, -11.65721, -11.66273], [166.91496, 166.91558, 166.911])!;

describe('buildRoute', () => {
  it('keeps one position per sample, with gaps where none was recorded', () => {
    const route = buildRoute([null, 45.5, null, 45.52, 0], [-122.6, -122.6, null, -122.7, 0])!;
    expect(route.points).toEqual([null, [45.5, -122.6], null, [45.52, -122.7], null]);
    expect(route.bounds).toEqual([[45.5, -122.7], [45.52, -122.6]]);
    expect(route.start).toEqual([45.5, -122.6]);
    expect(route.finish).toEqual([45.52, -122.7]);
  });

  it('is null without positions', () => {
    expect(buildRoute(undefined, undefined)).toBeNull();
    expect(buildRoute([null, null], [null, null])).toBeNull();
    expect(buildRoute([45.5], [-122.6])).toBeNull();
  });

  it('is null when the track never leaves the spot', () => {
    expect(buildRoute([45.5, 45.5003, 45.5001], [-122.6, -122.6002, -122.6])).toBeNull();
  });
});

describe('routeLines', () => {
  const points = buildRoute([1, 1.1, null, 1.2, 1.3, null, 1.4], [2, 2, null, 2, 2, null, 2])!.points;

  it('breaks the line at gaps and drops lone points', () => {
    expect(routeLines(points)).toEqual([[[1, 2], [1.1, 2]], [[1.2, 2], [1.3, 2]]]);
  });

  it('returns a section of the route', () => {
    expect(routeLines(points, 3, 4)).toEqual([[[1.2, 2], [1.3, 2]]]);
    expect(routeLines(points, 5, 99)).toEqual([]);
  });
});

describe('chooseGround', () => {
  it('finds the Zwift world and its map', () => {
    expect(zwiftWorld(watopia.points)?.slug).toBe('watopia');
    expect(chooseGround(watopia, true, 'pk.x')).toMatchObject({ kind: 'zwift', world: { slug: 'watopia' }, color: '#0884e2' });
    expect(chooseGround(london, true, 'pk.x')).toMatchObject({ kind: 'zwift', world: { slug: 'london' } });
  });

  it('keeps a real ride in London on the real map', () => {
    expect(chooseGround(london, false, 'pk.x')).toEqual({ kind: 'mapbox', token: 'pk.x' });
  });

  it('draws the route alone in an unknown world, or without a token', () => {
    const elsewhere = buildRoute([10, 10.1], [20, 20.1])!;
    expect(chooseGround(elsewhere, true, 'pk.x')).toEqual({ kind: 'plain' });
    expect(chooseGround(london, false, null)).toEqual({ kind: 'plain' });
  });
});

describe('placeRoute', () => {
  const place = (route: NonNullable<ReturnType<typeof buildRoute>>) => placeRoute(route, chooseGround(route, true, null));

  // Without this, a route in these worlds is drawn off its roads, often out at sea.
  it('turns the route with the images Zwift turned, and no others', () => {
    const turned = worlds.filter(({ bounds: [[north, west], [south, east]] }) => {
      const inset = (east - west) / 1000;
      const route = buildRoute([north, (north + south) / 2, south], [west + inset, west + inset, west + inset])!;
      return place(route) !== route;
    });
    expect(turned.map((w) => w.name)).toEqual(['Makuri Islands', 'France', 'Paris', 'Scotland']);
  });

  it('puts north at the right of the image', () => {
    const [[north, west], [south, east]] = worlds.find((w) => w.slug === 'makuri-islands')!.bounds;
    const route = place(buildRoute([north, null, south], [west, null, west])!);
    expect(route.start[0]).toBeCloseTo(north, 6);
    expect(route.start[1]).toBeCloseTo(east, 6);
    expect(route.finish[0]).toBeCloseTo(north, 6);
    expect(route.finish[1]).toBeCloseTo(west, 6);
    expect(route.points).toEqual([route.start, null, route.finish]);
    expect(route.bounds).toEqual([route.finish, route.start]);
  });

  it('puts a run in Neokyo on the city', () => {
    const [[north, west], [south, east]] = worlds.find((w) => w.slug === 'makuri-islands')!.bounds;
    const [lat, lng] = place(buildRoute([-10.805142, -10.806142], [165.83943, 165.83943])!).start;
    expect((lng - west) / (east - west)).toBeCloseTo(0.411, 2);
    expect((north - lat) / (north - south)).toBeCloseTo(0.632, 2);
  });
});

describe('isZwift', () => {
  it('goes by the Zwift link or the device', () => {
    expect(isZwift({ zwift_url: 'https://www.zwift.com/activity/1' })).toBe(true);
    expect(isZwift({ device: 'ZWIFT 1' })).toBe(true);
    expect(isZwift({ device: 'Garmin Edge 1050' })).toBe(false);
    expect(isZwift({})).toBe(false);
  });
});

describe('nearestSample', () => {
  const pixels = [{ x: 0, y: 0 }, null, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 52, y: 1 }];

  it('takes the nearest one within reach', () => {
    expect(nearestSample(pixels, { x: 97, y: 5 }, null)).toBe(3);
    expect(nearestSample(pixels, { x: 50, y: 60 }, null)).toBeNull();
    expect(nearestSample([null], { x: 0, y: 0 }, null)).toBeNull();
  });

  it('stays on the lap the crosshair is on', () => {
    expect(nearestSample(pixels, { x: 50, y: 0 }, null)).toBe(2);
    expect(nearestSample(pixels, { x: 50, y: 0 }, 3)).toBe(2);
    expect(nearestSample(pixels, { x: 50, y: 0 }, 5)).toBe(4);
  });
});
