import { describe, it, expect } from 'vitest';
import { hasParsedSteps, stepsWithMisreadMessages, stepsWithoutTarget, summarizePlannedWorkout } from '../../src/utils/workout-check.js';

// Step shapes as Intervals.icu returns them in an event's `workout_doc`.
const warmup = { text: 'RPE4', warmup: true, duration: 600 };
const repeat = {
  reps: 5,
  text: 'Main Set 5x',
  steps: [
    { pace: { start: 255, end: 270, units: 'secs/km' }, duration: 180 },
    { text: 'Easy', duration: 180 },
  ],
  distance: 5863.1,
  duration: 1800,
};
const strides = {
  reps: 4,
  steps: [
    { pace: { value: 210, units: 'secs/km' }, distance: 100, duration: 21 },
    { distance: 100, duration: 36 },
  ],
};
const cooldown = { pace: { units: 'pace_zone', value: 1 }, cooldown: true, distance: 2000, duration: 750 };

describe('workout-check', () => {
  describe('hasParsedSteps', () => {
    it('is true when Intervals.icu read at least one step', () => {
      expect(hasParsedSteps({ workout_doc: { steps: [warmup] } })).toBe(true);
    });

    it('is false with no steps, an empty list, or no workout_doc', () => {
      expect(hasParsedSteps({ workout_doc: { description: 'Just prose' } })).toBe(false);
      expect(hasParsedSteps({ workout_doc: { steps: [] } })).toBe(false);
      expect(hasParsedSteps({ workout_doc: null })).toBe(false);
      expect(hasParsedSteps({})).toBe(false);
    });
  });

  describe('stepsWithoutTarget', () => {
    it('lists untargeted steps once each, with their repeat', () => {
      expect(stepsWithoutTarget([warmup, repeat, strides, cooldown])).toEqual([
        'RPE4 0:10:00',
        'Easy 0:03:00 (in "Main Set 5x")',
        '0.1 km (in "4x")',
      ]);
    });

    it('treats power and heart-rate targets as targets', () => {
      expect(stepsWithoutTarget([
        { power: { units: '%ftp', value: 95 }, duration: 600 },
        { hr: { units: 'hr_zone', value: 2 }, duration: 600 },
      ])).toEqual([]);
    });
  });

  describe('stepsWithMisreadMessages', () => {
    const power = { units: '%ftp', value: 75 };
    // `- Settle in 60^Halfway<!> 3m 75%`: no space after the `^`.
    const misread = { text: 'Settle in 60^Halfway', power, duration: 180 };
    const read = {
      text: 'Settle in. Halfway.',
      text_events: [{ text: 'Settle in', timeoffset: 0 }, { text: 'Halfway', timeoffset: 60 }],
      power,
      duration: 180,
    };

    it('lists steps that kept the time code in their text, with their repeat', () => {
      expect(stepsWithMisreadMessages([misread, read, { reps: 3, text: 'Main Set 3x', steps: [misread, read] }])).toEqual([
        'Settle in 60^Halfway 0:03:00',
        'Settle in 60^Halfway 0:03:00 (in "Main Set 3x")',
      ]);
    });

    it('is reported in the summary only when there are any', () => {
      expect(summarizePlannedWorkout({ workout_doc: { steps: [misread] } }).misread_messages)
        .toEqual(['Settle in 60^Halfway 0:03:00']);
      expect(summarizePlannedWorkout({ workout_doc: { steps: [read, warmup, repeat] } })).not.toHaveProperty('misread_messages');
    });
  });

  describe('summarizePlannedWorkout', () => {
    it('reports duration, distance, load and untargeted steps', () => {
      expect(summarizePlannedWorkout({
        moving_time: 3150,
        distance: 9863.1,
        icu_training_load: 58,
        workout_doc: { steps: [warmup, repeat, cooldown], duration: 3150, distance: 9863.1 },
      })).toEqual({
        duration: '0:52:30',
        distance: '9.9 km',
        load: 58,
        steps_without_target: ['RPE4 0:10:00', 'Easy 0:03:00 (in "Main Set 5x")'],
      });
    });

    it("falls back to workout_doc's totals and leaves out what's missing", () => {
      expect(summarizePlannedWorkout({
        workout_doc: { steps: [cooldown], duration: 750 },
      })).toEqual({ duration: '0:12:30' });
    });
  });
});
