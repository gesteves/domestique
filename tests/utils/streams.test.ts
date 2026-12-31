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
    expect(availableChannels(['time', 'stance_time', 'vertical_ratio', 'left_right_balance', 'right_pedal_smoothness', 'core_temperature'])).toEqual([
      'core_temperature', 'ground_contact_time', 'vertical_ratio', 'left_right_balance', 'pedal_smoothness_right',
    ]);
  });

  describe('resolveStreamWindow', () => {
    it('defaults to the whole activity', () => {
      expect(resolveStreamWindow(3600, {})).toEqual({ start: 0, end: 3600 });
    });

    it('converts minutes and clamps to the recording', () => {
      expect(resolveStreamWindow(3600, { from_minute: 10, to_minute: 90 })).toEqual({ start: 600, end: 3600 });
    });

    it('counts last_minutes back from the end', () => {
      expect(resolveStreamWindow(3600, { last_minutes: 20 })).toEqual({ start: 2400, end: 3600 });
    });

    it('rejects both kinds of window at once, and one past the end', () => {
      expect(() => resolveStreamWindow(3600, { last_minutes: 20, from_minute: 5 })).toThrow('not both');
      expect(() => resolveStreamWindow(3600, { from_minute: 60 })).toThrow('lasts 60 minutes');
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

    it('gives rowing and SkiErg pace per 500 m and stroke rate, in either unit system', () => {
      const speed = { type: 'velocity_smooth', data: [4, 4, 0, 0] };
      const expected = [{ name: 'pace', unit: 's/500m', values: [125, null] }];
      expect(buildChannelOutputs('pace', speed, buckets, 'Rowing')).toEqual(expected);
      runWithUnitPreferences(IMPERIAL, () => {
        expect(buildChannelOutputs('pace', speed, buckets, 'VirtualSki')).toEqual(expected);
      });
      expect(buildChannelOutputs('cadence', { type: 'cadence', data: [36, 36, 38, 38] }, buckets, 'VirtualSki')).toEqual([
        { name: 'cadence', unit: 'spm', values: [36, 38] },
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

    it('converts running dynamics from millimeters, ignoring zeros from stops', () => {
      expect(buildChannelOutputs('ground_contact_time', { type: 'stance_time', data: [260, 0, 250, 270] }, buckets, 'Run')).toEqual([
        { name: 'ground_contact_time', unit: 'ms', values: [260, 260] },
      ]);
      expect(buildChannelOutputs('vertical_oscillation', { type: 'vertical_oscillation', data: [87, 87, 90, 0] }, buckets, 'Run')).toEqual([
        { name: 'vertical_oscillation', unit: 'cm', values: [8.7, 9] },
      ]);
      expect(buildChannelOutputs('step_length', { type: 'step_length', data: [1044, 1044, 0, 0] }, buckets, 'Run')).toEqual([
        { name: 'step_length', unit: 'm', values: [1.04, null] },
      ]);
      runWithUnitPreferences(IMPERIAL, () => {
        expect(buildChannelOutputs('vertical_oscillation', { type: 'vertical_oscillation', data: [87, 87, 90, 90] }, buckets, 'Run')).toEqual([
          { name: 'vertical_oscillation', unit: 'in', values: [3.4, 3.5] },
        ]);
        expect(buildChannelOutputs('step_length', { type: 'step_length', data: [1044, 1044, 1000, 1000] }, buckets, 'Run')).toEqual([
          { name: 'step_length', unit: 'ft', values: [3.43, 3.28] },
        ]);
      });
    });

    it("reports pedal balance as the left leg's share, like ground contact balance", () => {
      // Intervals.icu stores the right leg's share.
      expect(buildChannelOutputs('left_right_balance', { type: 'left_right_balance', data: [46, 47, 0, 50] }, buckets, 'Ride')).toEqual([
        { name: 'left_right_balance', unit: '% left', values: [53.5, 50] },
      ]);
      expect(buildChannelOutputs('ground_contact_balance', { type: 'stance_time_balance', data: [52, 52.2, 51, 51] }, buckets, 'Run')).toEqual([
        { name: 'ground_contact_balance', unit: '% left', values: [52.1, 51] },
      ]);
      expect(buildChannelOutputs('torque_effectiveness_left', { type: 'left_torque_effectiveness', data: [77, 78, 0, 0] }, buckets, 'Ride')).toEqual([
        { name: 'torque_effectiveness_left', unit: '%', values: [77.5, null] },
      ]);
    });

    it('converts core and skin temperature, and reports respiration rate', () => {
      runWithUnitPreferences(IMPERIAL, () => {
        expect(buildChannelOutputs('core_temperature', { type: 'core_temperature', data: [38, 38, 39, 39] }, buckets, 'Ride')).toEqual([
          { name: 'core_temperature', unit: '°F', values: [100.4, 102.2] },
        ]);
      });
      expect(buildChannelOutputs('skin_temperature', { type: 'skin_temperature', data: [31, 31.4, 32, 32] }, buckets, 'Ride')).toEqual([
        { name: 'skin_temperature', unit: '°C', values: [31.2, 32] },
      ]);
      expect(buildChannelOutputs('respiration_rate', { type: 'respiration', data: [35, 36, 40, 0] }, buckets, 'Ride')).toEqual([
        { name: 'respiration_rate', unit: 'breaths/min', values: [35.5, 40] },
      ]);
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
