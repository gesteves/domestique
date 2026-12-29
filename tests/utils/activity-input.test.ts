import { describe, it, expect } from 'vitest';
import { ToolInputError } from '../../src/errors/index.js';
import { parseDistanceToMeters, parseThresholdPace, parseTimeOfDay } from '../../src/utils/activity-input.js';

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

describe('parseThresholdPace', () => {
  it.each([
    ['4:10/km', 'running', 4],
    ['6:50 / mi', 'running', 1609.344 / 410],
    ['1:40/100m', 'swimming', 1],
    ['95s/100m', 'swimming', 100 / 95],
    ['1:27/100yd', 'swimming', 91.44 / 87],
  ] as const)('reads %s for %s', (input, sport, speed) => {
    expect(parseThresholdPace(input, sport)).toBeCloseTo(speed, 6);
  });

  it.each([
    ['4:15', 'running'],
    ['4/km', 'running'],
    ['4:75/km', 'running'],
    ['0:00/km', 'running'],
    ['1:45/km', 'running'],
    ['4:15/100m', 'running'],
    ['4:15/km', 'swimming'],
  ] as const)('refuses %s for %s', (input, sport) => {
    expect(() => parseThresholdPace(input, sport)).toThrow(ToolInputError);
  });
});
