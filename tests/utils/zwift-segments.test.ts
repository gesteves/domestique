import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { segments } from 'zwift-data';
import { matchZwiftSegments, zwiftSegmentEfforts } from '../../src/utils/zwift-segments.js';
import { ZWIFT_SEGMENT_TRACKS } from '../../src/utils/zwift-segment-tracks.js';
import type { RawActivityStream } from '../../src/utils/streams.js';

type Point = [number, number];

const track = (slug: string): Point[] => {
  const flat = ZWIFT_SEGMENT_TRACKS[slug];
  return Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);
};
const meters = (a: Point, b: Point) => Math.hypot((b[0] - a[0]) * 111_320, (b[1] - a[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180));
const length = (points: Point[]) => points.slice(1).reduce((sum, p, i) => sum + meters(points[i], p), 0);
/** The track with a straight run-up and run-out, so the ride passes both gates. */
const through = (points: Point[], run = 0.001): Point[] => [
  [points[0][0] - run, points[0][1]],
  ...points,
  [points[points.length - 1][0] + run, points[points.length - 1][1]],
];

/** A ride along a path at a steady speed, sampled every second. */
function ride(path: Point[], speed = 10, extra: Record<string, number> = {}): RawActivityStream[] {
  const samples: Point[] = [];
  const total = length(path);
  let [leg, done] = [0, 0];
  for (let at = 0; at <= total; at += speed) {
    while (leg < path.length - 2 && done + meters(path[leg], path[leg + 1]) < at) done += meters(path[leg], path[++leg]);
    const u = (at - done) / (meters(path[leg], path[leg + 1]) || 1);
    samples.push([path[leg][0] + u * (path[leg + 1][0] - path[leg][0]), path[leg][1] + u * (path[leg + 1][1] - path[leg][1])]);
  }
  return [
    { type: 'time', data: samples.map((_, i) => i) },
    { type: 'distance', data: samples.map((_, i) => i * speed) },
    { type: 'latlng', data: samples.map((p) => p[0]), data2: samples.map((p) => p[1]) },
    ...Object.entries(extra).map(([type, value]) => ({ type, data: samples.map(() => value) })),
  ];
}

const kom = track('montmartre-kom');
const slugs = (streams: RawActivityStream[]) => matchZwiftSegments(streams).map((m) => m.segment.slug);

describe('ZWIFT_SEGMENT_TRACKS', () => {
  it('has every segment zwift-data has a track for (if not, run npm run build:zwift-segments)', () => {
    const folder = join(dirname(createRequire(import.meta.url).resolve('zwift-data/package.json')), 'lib/streams/segments');
    const files = readdirSync(folder).filter((f) => f.endsWith('.js')).map((f) => f.replace(/\.js$/, ''));
    const expected = segments.map((s) => s.slug).filter((slug) => files.includes(slug));
    expect(Object.keys(ZWIFT_SEGMENT_TRACKS).sort()).toEqual(expected.sort());
  });
});

describe('matchZwiftSegments', () => {
  it('times a climb from its start to its end', () => {
    const match = matchZwiftSegments(ride(through(kom))).find((m) => m.segment.slug === 'montmartre-kom')!;
    expect(match.end - match.start).toBeCloseTo(length(kom) / 10, 0);
    expect(match.distance).toBeCloseTo(length(kom), -1);
  });

  it('counts each pass of a repeated climb', () => {
    const lap = through(kom);
    const streams = ride([...lap, ...[...lap].reverse(), ...lap]);
    expect(slugs(streams).filter((s) => s === 'montmartre-kom')).toHaveLength(2);
  });

  it('counts back-to-back laps, where one ends as the next starts', () => {
    const lap = track('champs-elysees-rev');
    expect(slugs(ride([...lap, ...lap, ...lap])).filter((s) => s === 'champs-elysees-rev')).toHaveLength(3);
  });

  it('ignores a climb ridden backwards, left early, or cut short', () => {
    expect(slugs(ride(through([...kom].reverse())))).not.toContain('montmartre-kom');
    expect(slugs(ride(kom.slice(0, Math.floor(kom.length / 2))))).not.toContain('montmartre-kom');
    expect(slugs(ride(through([kom[0], kom[kom.length - 1]])))).not.toContain('montmartre-kom');
  });

  it('matches through a gap in the position', () => {
    const streams = ride(through(kom));
    const latlng = streams.find((s) => s.type === 'latlng')!;
    latlng.data![60] = null;
    expect(slugs(streams)).toContain('montmartre-kom');
  });

  it('finds nothing outside Zwift, or without a position', () => {
    expect(matchZwiftSegments(ride([[45.5, -122.6], [45.55, -122.6]]))).toEqual([]);
    expect(matchZwiftSegments([{ type: 'time', data: [0, 1] }, { type: 'distance', data: [0, 5] }])).toEqual([]);
  });
});

describe('zwiftSegmentEfforts', () => {
  it('describes each pass, with its averages', () => {
    const effort = zwiftSegmentEfforts(ride(through(kom), 10, { watts: 250, heartrate: 150, cadence: 90 }), 'VirtualRide').find((e) => e.name === 'Montmartre KOM');
    expect(effort).toMatchObject({
      type: 'climb',
      pass: 1,
      average_power: '250 W',
      average_hr: '150 bpm',
      average_cadence: '90 rpm',
      average_speed: expect.stringMatching(/^3[56]\.\d km\/h$/),
      average_pace: undefined,
      average_gradient: '4.2%',
      strava_segment_url: 'https://www.strava.com/segments/41640653',
    });
  });

  it('gives runs a pace, and short segments their length in meters', () => {
    const efforts = zwiftSegmentEfforts(ride(through(track('tchou-tchou-sprint')), 3), 'VirtualRun');
    expect(efforts[0]).toMatchObject({ average_speed: undefined, average_pace: expect.stringContaining('/km'), distance: expect.stringMatching(/^1\d\d m$/) });
  });
});
