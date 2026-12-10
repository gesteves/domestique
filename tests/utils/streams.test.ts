import { describe, it, expect } from 'vitest';
import {
  availableChannels,
  buildBuckets,
  bucketMean,
  buildChannelOutputs,
  resolveStreamWindow,
  sampleRange,
} from '../../src/utils/streams.js';
import { runWithUnitPreferences } from '../../src/utils/unit-context.js';
import type { UnitPreferences } from '../../src/types/index.js';

const IMPERIAL: UnitPreferences = {
  system: 'imperial', weight: 'lb', temperature: 'fahrenheit', wind: 'mph', precipitation: 'inches', height: 'feet',
};

describe('streams utils', () => {
  it('maps recorded stream types to channels', () => {
    expect(availableChannels(['time', 'watts', 'heartrate', 'velocity_smooth', 'latlng'])).toEqual([
      'power', 'heart_rate', 'speed', 'pace', 'position',
    ]);
    expect(availableChannels(undefined)).toEqual([]);
  });

  describe('resolveStreamWindow', () => {
    it('defaults to the whole activity', () => {
      expect(resolveStreamWindow(3600, {})).toEqual({ start: 0, end: 3600 });
    });

    it('converts minutes and clamps to the recording', () => {
      expect(resolveStreamWindow(3600, { from_minute: 10, to_minute: 90 })).toEqual({ start: 600, end: 3600 });
    });

    it('counts last_minutes back from the end', () => {
      expect(resolveStreamWindow(3600, { last_minutes: 20, from_minute: 5 })).toEqual({ start: 2400, end: 3600 });
    });

    it('rejects an inverted window', () => {
      expect(() => resolveStreamWindow(3600, { from_minute: 30, to_minute: 10 })).toThrow('to_minute');
    });
  });

  it('finds the samples inside a window', () => {
    const time = [0, 1, 2, 5, 6, 10];
    expect(sampleRange(time, 2, 6)).toEqual({ first: 2, last: 4 });
    expect(sampleRange(time, 7, 9)).toBeNull();
  });

  it('splits samples into equal buckets', () => {
    expect(buildBuckets(0, 9, 3)).toEqual([[0, 2], [3, 5], [6, 9]]);
    expect(buildBuckets(5, 7, 300)).toEqual([[5, 5], [6, 6], [7, 7]]);
  });

  it('averages only recorded values', () => {
    expect(bucketMean([100, null, 200], [0, 2])).toBe(150);
    expect(bucketMean([null, null], [0, 1])).toBeNull();
  });

  describe('buildChannelOutputs', () => {
    const buckets: Array<[number, number]> = [[0, 1], [2, 3]];

    it('emits metric speed and pace from m/s', () => {
      const stream = { type: 'velocity_smooth', data: [5, 5, 0, 0] };
      expect(buildChannelOutputs('speed', stream, buckets, 'Run')).toEqual([
        { name: 'speed', unit: 'km/h', values: [18, 0] },
      ]);
      // 1000 m / 5 m/s = 200 s/km; stopped → null
      expect(buildChannelOutputs('pace', stream, buckets, 'Run')).toEqual([
        { name: 'pace', unit: 's/km', values: [200, null] },
      ]);
    });

    it('follows imperial preferences', () => {
      runWithUnitPreferences(IMPERIAL, () => {
        expect(buildChannelOutputs('altitude', { type: 'altitude', data: [100, 100, 200, 200] }, buckets, 'Ride')).toEqual([
          { name: 'altitude', unit: 'ft', values: [328, 656] },
        ]);
        expect(buildChannelOutputs('temperature', { type: 'temp', data: [20, 20, 30, 30] }, buckets, 'Ride')).toEqual([
          { name: 'temperature', unit: '°F', values: [68, 86] },
        ]);
        expect(buildChannelOutputs('distance', { type: 'distance', data: [0, 1609.344, 2000, 3218.688] }, buckets, 'Ride')).toEqual([
          { name: 'distance', unit: 'mi', values: [1, 2] },
        ]);
      });
    });

    it('labels running cadence in steps', () => {
      expect(buildChannelOutputs('cadence', { type: 'cadence', data: [170, 172, 180, 180] }, buckets, 'Run')[0].unit).toBe('spm');
      expect(buildChannelOutputs('cadence', { type: 'cadence', data: [90, 90, 90, 90] }, buckets, 'Ride')[0].unit).toBe('rpm');
    });

    it('splits position into latitude and longitude', () => {
      const stream = { type: 'latlng', data: [40.1, 40.1, 40.2, 40.2], data2: [-105.1, -105.1, -105.2, -105.2] };
      expect(buildChannelOutputs('position', stream, buckets, 'Ride')).toEqual([
        { name: 'latitude', unit: '°', values: [40.1, 40.2] },
        { name: 'longitude', unit: '°', values: [-105.1, -105.2] },
      ]);
    });
  });
});
