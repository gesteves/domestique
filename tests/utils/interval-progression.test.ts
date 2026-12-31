import { describe, expect, it } from 'vitest';
import { formatAveragePace, intervalProgression } from '../../src/utils/interval-progression.js';

const seconds = (n: number) => Array.from({ length: n }, (_, i) => i);
/** One value per third of a 180-second interval that starts at 60 s, with 999 outside it. */
const rep = (first: number, middle: number, last: number) =>
  seconds(300).map((t) => (t < 60 || t >= 240 ? 999 : t < 120 ? first : t < 180 ? middle : last));

describe('intervalProgression', () => {
  it('averages each third of the interval and nothing outside it', () => {
    const streams = [
      { type: 'time', data: seconds(300) },
      { type: 'watts', data: rep(315, 311, 309) },
      { type: 'heartrate', data: rep(146, 163, 168) },
      { type: 'cadence', data: rep(91, 68, 44) },
    ];
    expect(intervalProgression(streams, 60, 240, 'VirtualRide')).toEqual({
      by_third: {
        power: ['315 W', '311 W', '309 W'],
        heart_rate: ['146 bpm', '163 bpm', '168 bpm'],
        cadence: ['91 rpm', '68 rpm', '44 rpm'],
        pace: undefined,
      },
      end_hr: '168 bpm',
    });
  });

  it('gives runs pace and both-leg cadence', () => {
    const streams = [
      { type: 'time', data: seconds(300) },
      { type: 'velocity_smooth', data: rep(4, 4, 3.8) },
      { type: 'cadence', data: rep(93, 94, 94) },
    ];
    const { by_third, end_hr } = intervalProgression(streams, 60, 240, 'VirtualRun');
    expect(by_third?.pace).toEqual(['4:10/km', '4:10/km', '4:23/km']);
    expect(by_third?.cadence).toEqual(['186 spm', '188 spm', '188 spm']);
    expect(end_hr).toBeUndefined();
  });

  it('measures end_hr over the last 10 seconds only', () => {
    const heartrate = seconds(300).map((t) => (t >= 230 && t < 240 ? 130 : 150));
    const streams = [{ type: 'time', data: seconds(300) }, { type: 'heartrate', data: heartrate }];
    expect(intervalProgression(streams, 60, 240, 'Run').end_hr).toBe('130 bpm');
  });

  it('leaves out a metric that a third did not record', () => {
    const watts = rep(315, 311, 309).map((v, t) => (t >= 180 ? null : v));
    const streams = [
      { type: 'time', data: seconds(300) },
      { type: 'watts', data: watts },
      { type: 'heartrate', data: rep(146, 163, 168) },
    ];
    const { by_third } = intervalProgression(streams, 60, 240, 'Ride');
    expect(by_third?.power).toBeUndefined();
    expect(by_third?.heart_rate).toHaveLength(3);
  });

  it('returns nothing for short intervals or without a time stream', () => {
    const streams = [{ type: 'time', data: seconds(300) }, { type: 'watts', data: seconds(300) }];
    expect(intervalProgression(streams, 60, 149, 'Ride')).toEqual({});
    expect(intervalProgression([{ type: 'watts', data: seconds(300) }], 60, 240, 'Ride')).toEqual({});
  });
});

describe('formatAveragePace', () => {
  it('gives runs and swims a pace and rides none', () => {
    expect(formatAveragePace(4, 'Run')).toBe('4:10/km');
    expect(formatAveragePace(1, 'Swim')).toBe('1:40/100m');
    expect(formatAveragePace(10, 'Ride')).toBeUndefined();
    expect(formatAveragePace(0, 'Run')).toBeUndefined();
  });

  it('gives rowing and SkiErg a pace per 500 m, but not skiing on snow', () => {
    expect(formatAveragePace(3.7260869, 'Rowing')).toBe('2:14/500m');
    expect(formatAveragePace(3.294202, 'VirtualSki')).toBe('2:32/500m');
    expect(formatAveragePace(500 / 119.6, 'VirtualRow')).toBe('2:00/500m');
    expect(formatAveragePace(5, 'NordicSki')).toBeUndefined();
  });
});
