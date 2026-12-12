import { describe, it, expect } from 'vitest';
import {
  stripDurationFromName,
  stripWorkoutVariant,
  workoutBaseName,
  workoutMatchKey,
} from '../../src/utils/workout-name.js';

describe('workout-name', () => {
  describe('stripDurationFromName', () => {
    it('strips the calendar duration prefix', () => {
      expect(stripDurationFromName('2:00 - Gibbs')).toBe('Gibbs');
      expect(stripDurationFromName('1:30 – Polar Bear -3')).toBe('Polar Bear -3');
    });

    it('leaves other names alone', () => {
      expect(stripDurationFromName('Gibbs')).toBe('Gibbs');
      expect(stripDurationFromName('60 min Power Zone Ride')).toBe('60 min Power Zone Ride');
    });
  });

  describe('workoutBaseName', () => {
    it('strips the platform and TrainerRoad prefixes', () => {
      expect(workoutBaseName('Zwift - TrainerRoad: Yarbrough')).toBe('Yarbrough');
      expect(workoutBaseName('Rouvy - TrainerRoad: Polar Bear -3')).toBe('Polar Bear -3');
      expect(workoutBaseName('TrainerRoad: Tallac +3')).toBe('Tallac +3');
    });

    it('drops the route Zwift once appended', () => {
      expect(workoutBaseName('Zwift - TrainerRoad: Klammspitze on Petit Boucle in France')).toBe('Klammspitze');
    });

    it('keeps " on " in names that are not Zwift TrainerRoad rides', () => {
      expect(workoutBaseName('Rouvy - TrainerRoad: Lights on Hill')).toBe('Lights on Hill');
      expect(workoutBaseName('Hills on Lookout')).toBe('Hills on Lookout');
    });

    it('trims and collapses whitespace', () => {
      expect(workoutBaseName('  Easy   Run ')).toBe('Easy Run');
    });
  });

  describe('stripWorkoutVariant', () => {
    it('strips a trailing +N or -N', () => {
      expect(stripWorkoutVariant('Polar Bear -3')).toBe('Polar Bear');
      expect(stripWorkoutVariant('Tallac +3')).toBe('Tallac');
      expect(stripWorkoutVariant('Yarbrough')).toBe('Yarbrough');
    });
  });

  describe('workoutMatchKey', () => {
    it('matches the same workout across platforms, case-insensitively', () => {
      expect(workoutMatchKey('Zwift - TrainerRoad: Yarbrough')).toBe(workoutMatchKey('Rouvy - TrainerRoad: YARBROUGH'));
    });

    it('tells variants apart unless asked not to', () => {
      expect(workoutMatchKey('Polar Bear -3')).not.toBe(workoutMatchKey('Polar Bear -2'));
      expect(workoutMatchKey('Polar Bear -3', { includeVariants: true }))
        .toBe(workoutMatchKey('Zwift - TrainerRoad: Polar Bear -2', { includeVariants: true }));
    });
  });
});
