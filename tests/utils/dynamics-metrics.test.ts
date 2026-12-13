import { describe, it, expect } from 'vitest';
import { calculateDynamicsMetrics } from '../../src/utils/dynamics-metrics.js';
import { runWithUnitPreferences } from '../../src/utils/unit-context.js';
import type { UnitPreferences } from '../../src/types/index.js';

const IMPERIAL: UnitPreferences = {
  system: 'imperial', weight: 'lb', temperature: 'fahrenheit', wind: 'mph', precipitation: 'inches', height: 'feet',
};

const stream = (type: string, data: Array<number | null>) => ({ type, data });

describe('calculateDynamicsMetrics', () => {
  it('averages running dynamics over the recorded samples, ignoring stops', () => {
    const metrics = calculateDynamicsMetrics([
      stream('stance_time', [260, 265, 0, null, 262]),
      stream('stance_time_balance', [52, 52.1, 0, 51.9]),
      stream('vertical_oscillation', [86, 88, 0, 87]),
      stream('vertical_ratio', [8.1, 8.3, 0, 8.1]),
    ]);

    expect(metrics).toEqual({
      running_dynamics: {
        ground_contact_time: '262 ms',
        ground_contact_balance: { left: '52.0%', right: '48.0%' },
        vertical_oscillation: '8.7 cm',
        vertical_ratio: '8.2%',
      },
    });
  });

  it("reports pedal balance as each leg's share, from the activity's average when there is one", () => {
    const streams = [
      stream('left_right_balance', [46, 47, 0]),
      stream('left_torque_effectiveness', [77, 78]),
      stream('right_torque_effectiveness', [76, 76]),
      stream('left_pedal_smoothness', [22, 23]),
      stream('right_pedal_smoothness', [23.5, 23.5]),
    ];

    // Intervals.icu's avg_lr_balance and stream are the right leg's share.
    expect(calculateDynamicsMetrics(streams, 46.45).pedaling).toEqual({
      balance: { left: '53.5%', right: '46.5%' },
      torque_effectiveness: { left: '77.5%', right: '76.0%' },
      pedal_smoothness: { left: '22.5%', right: '23.5%' },
    });
    expect(calculateDynamicsMetrics(streams, null).pedaling?.balance).toEqual({ left: '53.5%', right: '46.5%' });
  });

  it('summarizes respiration and CORE core and skin temperature', () => {
    const metrics = calculateDynamicsMetrics([
      stream('respiration', [35, 37, 0]),
      stream('core_temperature', [38.1, 38.25, 38.4]),
      stream('skin_temperature', [31, 31.3, 32]),
    ]);
    expect(metrics).toEqual({
      average_respiration_rate: '36.0 breaths/min',
      median_core_temperature: '38.3 °C',
      max_core_temperature: '38.4 °C',
      median_skin_temperature: '31.3 °C',
    });
  });

  it("follows the athlete's units", () => {
    runWithUnitPreferences(IMPERIAL, () => {
      const metrics = calculateDynamicsMetrics([
        stream('vertical_oscillation', [87]),
        stream('core_temperature', [38.5]),
      ]);
      expect(metrics.running_dynamics).toEqual({ vertical_oscillation: '3.4 in' });
      expect(metrics.max_core_temperature).toBe('101.3 °F');
    });
  });

  it('returns nothing for streams with no recorded values', () => {
    expect(calculateDynamicsMetrics([stream('stance_time', [0, 0, null]), stream('watts', [200])])).toEqual({});
    expect(calculateDynamicsMetrics([])).toEqual({});
  });
});
