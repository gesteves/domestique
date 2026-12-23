import { describe, it, expect } from 'vitest';
import { parseTrainerRoadSports, trainerRoadPlans } from '../../src/utils/trainerroad-sports.js';

describe('parseTrainerRoadSports', () => {
  it.each([
    [undefined, null],
    ['', null],
    ['cycling', ['cycling']],
    [' Swimming, cycling ,cycling', ['cycling', 'swimming']],
    ['cycling,running,swimming', null],
    ['cycling,bike', 'invalid'],
  ])('%s → %s', (raw, expected) => {
    expect(parseTrainerRoadSports(raw)).toEqual(expected);
  });
});

describe('trainerRoadPlans', () => {
  it('leaves out only the sports the athlete could have picked', () => {
    expect(trainerRoadPlans(['cycling'], 'Cycling')).toBe(true);
    expect(trainerRoadPlans(['cycling'], 'Running')).toBe(false);
    expect(trainerRoadPlans(['cycling'], 'Hiking')).toBe(true);
    expect(trainerRoadPlans(['cycling'], undefined)).toBe(true);
    expect(trainerRoadPlans(null, 'Running')).toBe(true);
  });
});
