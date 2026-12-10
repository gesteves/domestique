import { describe, it, expect } from 'vitest';
import { parseDistanceToMeters, parseTimeOfDay } from '../../src/utils/activity-input.js';

describe('parseDistanceToMeters', () => {
  it('reads distances with their units', () => {
    expect(parseDistanceToMeters('10 km')).toBe(10000);
    expect(parseDistanceToMeters('6.2mi')).toBe(9977.9);
    expect(parseDistanceToMeters('1500 m')).toBe(1500);
    expect(parseDistanceToMeters('1650 YD')).toBe(1508.8);
  });

  it('refuses a distance without a known unit', () => {
    expect(() => parseDistanceToMeters('10')).toThrow(/Give a number and a unit/);
    expect(() => parseDistanceToMeters('10 furlongs')).toThrow(/Give a number and a unit/);
  });
});

describe('parseTimeOfDay', () => {
  it('reads 24-hour times and rejects others', () => {
    expect(parseTimeOfDay('6:30')).toBe('06:30:00');
    expect(parseTimeOfDay('17:45')).toBe('17:45:00');
    expect(() => parseTimeOfDay('25:00')).toThrow(/24-hour/);
    expect(() => parseTimeOfDay('6pm')).toThrow(/24-hour/);
  });
});
