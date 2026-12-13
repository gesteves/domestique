import { describe, it, expect } from 'vitest';
import {
  normalizeActivityType,
  areActivityTypesCompatible,
  matchActivities,
  findMatchingWhoopActivity,
  findMatchingIntervalsActivity,
  findMatchingGarminActivity,
} from '../../src/utils/activity-matcher.js';
import type { NormalizedWorkout, StrainActivity } from '../../src/types/index.js';

describe('activity-matcher', () => {
  describe('normalizeActivityType', () => {
    it('normalizes gravel, MTB, e-bike, trail-run and virtual-row types (not Other)', () => {
      expect(normalizeActivityType('GravelRide')).toBe('Cycling');
      expect(normalizeActivityType('MountainBikeRide')).toBe('Cycling');
      expect(normalizeActivityType('EBikeRide')).toBe('Cycling');
      expect(normalizeActivityType('EMountainBikeRide')).toBe('Cycling');
      expect(normalizeActivityType('TrailRun')).toBe('Running');
      expect(normalizeActivityType('VirtualRow')).toBe('Rowing');
    });

    it('should normalize cycling types', () => {
      expect(normalizeActivityType('Ride')).toBe('Cycling');
      expect(normalizeActivityType('ride')).toBe('Cycling');
      expect(normalizeActivityType('Cycling')).toBe('Cycling');
      expect(normalizeActivityType('VirtualRide')).toBe('Cycling');
      // Note: virtual_ride becomes "virtual ride" which is not in the map
    });

    it('should normalize running types', () => {
      expect(normalizeActivityType('Run')).toBe('Running');
      expect(normalizeActivityType('running')).toBe('Running');
      expect(normalizeActivityType('VirtualRun')).toBe('Running');
    });

    it('should normalize swimming types', () => {
      expect(normalizeActivityType('Swim')).toBe('Swimming');
      expect(normalizeActivityType('swimming')).toBe('Swimming');
    });

    it('should normalize skiing types', () => {
      expect(normalizeActivityType('AlpineSki')).toBe('Skiing');
      expect(normalizeActivityType('alpine skiing')).toBe('Skiing');
      expect(normalizeActivityType('BackcountrySki')).toBe('Skiing');
      expect(normalizeActivityType('NordicSki')).toBe('Skiing');
      expect(normalizeActivityType('cross country skiing')).toBe('Skiing');
      expect(normalizeActivityType('downhill skiing')).toBe('Skiing');
    });

    it('should normalize hiking types', () => {
      expect(normalizeActivityType('Hike')).toBe('Hiking');
      expect(normalizeActivityType('hiking')).toBe('Hiking');
    });

    it('should normalize rowing types', () => {
      expect(normalizeActivityType('Rowing')).toBe('Rowing');
      expect(normalizeActivityType('row')).toBe('Rowing');
    });

    it('should normalize strength types', () => {
      expect(normalizeActivityType('WeightTraining')).toBe('Strength');
      expect(normalizeActivityType('strength')).toBe('Strength');
      expect(normalizeActivityType('Workout')).toBe('Strength');
      expect(normalizeActivityType('functional fitness')).toBe('Strength');
      expect(normalizeActivityType('HIIT')).toBe('Strength');
    });

    it('should return Other for unknown types', () => {
      expect(normalizeActivityType('Unknown')).toBe('Other');
      expect(normalizeActivityType('yoga')).toBe('Other');
      expect(normalizeActivityType('meditation')).toBe('Other');
    });
  });

  describe('areActivityTypesCompatible', () => {
    it('should return true for exact matches', () => {
      expect(areActivityTypesCompatible('Cycling', 'Cycling')).toBe(true);
      expect(areActivityTypesCompatible('Running', 'Running')).toBe(true);
    });

    it('should return true when either type is Other', () => {
      expect(areActivityTypesCompatible('Cycling', 'Other')).toBe(true);
      expect(areActivityTypesCompatible('Other', 'Running')).toBe(true);
      expect(areActivityTypesCompatible('Other', 'Other')).toBe(true);
    });

    it('should return false for different types', () => {
      expect(areActivityTypesCompatible('Cycling', 'Running')).toBe(false);
      expect(areActivityTypesCompatible('Swimming', 'Skiing')).toBe(false);
    });
  });

  describe('matchActivities', () => {
    const createWorkout = (
      id: string,
      startTime: string,
      type: string
    ): NormalizedWorkout => ({
      id,
      start_time: startTime,
      activity_type: normalizeActivityType(type),
      duration_seconds: 3600,
      source: 'intervals.icu',
    });

    const createStrainActivity = (
      id: string,
      startTime: string,
      type: string
    ): StrainActivity => ({
      id,
      start_time: startTime,
      end_time: new Date(new Date(startTime).getTime() + 3600000).toISOString(),
      activity_type: normalizeActivityType(type),
      strain_score: 10,
    });

    it('should match activities by timestamp', () => {
      const workouts = [
        createWorkout('w1', '2024-12-15T10:00:00Z', 'Ride'),
      ];
      const activities = [
        createStrainActivity('a1', '2024-12-15T10:02:00Z', 'Cycling'),
      ];

      const result = matchActivities(workouts, activities);

      expect(result).toHaveLength(1);
      expect(result[0].intervals_workout?.id).toBe('w1');
      expect(result[0].whoop_activity?.id).toBe('a1');
    });

    it('should not match activities when timestamps differ by more than 5 minutes', () => {
      const workouts = [
        createWorkout('w1', '2024-12-15T10:00:00Z', 'Ride'),
      ];
      const activities = [
        createStrainActivity('a1', '2024-12-15T15:00:00Z', 'Cycling'),
      ];

      const result = matchActivities(workouts, activities);

      expect(result).toHaveLength(2);
      expect(result[0].intervals_workout?.id).toBe('w1');
      expect(result[0].whoop_activity).toBeUndefined();
      expect(result[1].whoop_activity?.id).toBe('a1');
      expect(result[1].intervals_workout).toBeUndefined();
    });

    it('should not match activities when types differ', () => {
      const workouts = [
        createWorkout('w1', '2024-12-15T10:00:00Z', 'Ride'),
      ];
      const activities = [
        createStrainActivity('a1', '2024-12-15T15:00:00Z', 'Running'),
      ];

      const result = matchActivities(workouts, activities);

      expect(result).toHaveLength(2);
      expect(result[0].intervals_workout?.id).toBe('w1');
      expect(result[0].whoop_activity).toBeUndefined();
      expect(result[1].whoop_activity?.id).toBe('a1');
      expect(result[1].intervals_workout).toBeUndefined();
    });

    it('should include unmatched workouts', () => {
      const workouts = [
        createWorkout('w1', '2024-12-15T10:00:00Z', 'Ride'),
      ];
      const activities: StrainActivity[] = [];

      const result = matchActivities(workouts, activities);

      expect(result).toHaveLength(1);
      expect(result[0].intervals_workout?.id).toBe('w1');
      expect(result[0].whoop_activity).toBeUndefined();
    });

    it('should include unmatched Whoop activities', () => {
      const workouts: NormalizedWorkout[] = [];
      const activities = [
        createStrainActivity('a1', '2024-12-15T10:00:00Z', 'Cycling'),
      ];

      const result = matchActivities(workouts, activities);

      expect(result).toHaveLength(1);
      expect(result[0].intervals_workout).toBeUndefined();
      expect(result[0].whoop_activity?.id).toBe('a1');
    });

    it('should handle multiple activities on the same day', () => {
      const workouts = [
        createWorkout('w1', '2024-12-15T08:00:00Z', 'Ride'),
        createWorkout('w2', '2024-12-15T17:00:00Z', 'Run'),
      ];
      const activities = [
        createStrainActivity('a1', '2024-12-15T08:01:00Z', 'Cycling'),
        createStrainActivity('a2', '2024-12-15T17:02:00Z', 'Running'),
      ];

      const result = matchActivities(workouts, activities);

      expect(result).toHaveLength(2);
      expect(result[0].intervals_workout?.id).toBe('w1');
      expect(result[0].whoop_activity?.id).toBe('a1');
      expect(result[1].intervals_workout?.id).toBe('w2');
      expect(result[1].whoop_activity?.id).toBe('a2');
    });

    it('should not reuse Whoop activities for multiple workouts', () => {
      const workouts = [
        createWorkout('w1', '2024-12-15T08:00:00Z', 'Ride'),
        createWorkout('w2', '2024-12-15T09:00:00Z', 'Ride'),
      ];
      const activities = [
        createStrainActivity('a1', '2024-12-15T08:01:00Z', 'Cycling'),
      ];

      const result = matchActivities(workouts, activities);

      // First workout gets the match, second doesn't
      const matchedActivities = result.filter((r) => r.whoop_activity);
      expect(matchedActivities).toHaveLength(1);
    });
  });

  describe('findMatchingWhoopActivity', () => {
    const workout: NormalizedWorkout = {
      id: 'w1',
      start_time: '2024-12-15T10:00:00Z',
      activity_type: 'Cycling',
      duration_seconds: 3600,
      source: 'intervals.icu',
    };

    it('should find matching activity by timestamp', () => {
      const activities: StrainActivity[] = [
        {
          id: 'a1',
          start_time: '2024-12-15T10:02:00Z',
          end_time: '2024-12-15T11:02:00Z',
          activity_type: 'Cycling',
          strain_score: 10,
        },
      ];

      const result = findMatchingWhoopActivity(workout, activities);

      expect(result?.id).toBe('a1');
    });

    it('picks the closest same-type activity, not the first one within the window', () => {
      const activities: StrainActivity[] = [
        { id: 'other-4min', start_time: '2024-12-15T10:04:00Z', end_time: '2024-12-15T11:00:00Z', activity_type: 'Other', strain_score: 5 },
        { id: 'ride-3min', start_time: '2024-12-15T10:03:00Z', end_time: '2024-12-15T11:00:00Z', activity_type: 'Cycling', strain_score: 9 },
        { id: 'ride-0min', start_time: '2024-12-15T10:00:00Z', end_time: '2024-12-15T11:00:00Z', activity_type: 'Cycling', strain_score: 12 },
      ];

      expect(findMatchingWhoopActivity(workout, activities)?.id).toBe('ride-0min');
    });

    it('prefers an exact type match over a closer Other wildcard', () => {
      const activities: StrainActivity[] = [
        { id: 'other-0min', start_time: '2024-12-15T10:00:00Z', end_time: '2024-12-15T11:00:00Z', activity_type: 'Other', strain_score: 5 },
        { id: 'ride-2min', start_time: '2024-12-15T10:02:00Z', end_time: '2024-12-15T11:00:00Z', activity_type: 'Cycling', strain_score: 9 },
      ];

      expect(findMatchingWhoopActivity(workout, activities)?.id).toBe('ride-2min');
    });

    it('should return null when timestamps differ by more than 5 minutes', () => {
      const activities: StrainActivity[] = [
        {
          id: 'a1',
          start_time: '2024-12-15T15:00:00Z',
          end_time: '2024-12-15T16:00:00Z',
          activity_type: 'Cycling',
          strain_score: 10,
        },
      ];

      const result = findMatchingWhoopActivity(workout, activities);

      expect(result).toBeNull();
    });

    it('should return null when no match found', () => {
      const activities: StrainActivity[] = [
        {
          id: 'a1',
          start_time: '2024-12-14T10:00:00Z', // Different day
          end_time: '2024-12-14T11:00:00Z',
          activity_type: 'Cycling',
          strain_score: 10,
        },
      ];

      const result = findMatchingWhoopActivity(workout, activities);

      expect(result).toBeNull();
    });

    it('should return the first high confidence match found', () => {
      const activities: StrainActivity[] = [
        {
          id: 'a1',
          start_time: '2024-12-15T10:01:00Z', // Close timestamp (high confidence)
          end_time: '2024-12-15T11:01:00Z',
          activity_type: 'Cycling',
          strain_score: 10,
        },
        {
          id: 'a2',
          start_time: '2024-12-15T15:00:00Z', // Same day, but >5 min difference (no match)
          end_time: '2024-12-15T16:00:00Z',
          activity_type: 'Cycling',
          strain_score: 10,
        },
      ];

      const result = findMatchingWhoopActivity(workout, activities);

      expect(result?.id).toBe('a1');
    });
  });

  describe('findMatchingIntervalsActivity', () => {
    const whoop = {
      id: 'w1',
      activity_type: 'Cycling',
      start_time: '2026-07-09T08:00:00-06:00',
    } as StrainActivity;
    const icu = (id: string, start: string, type: NormalizedWorkout['activity_type'] = 'Cycling', extra: Partial<NormalizedWorkout> = {}) =>
      ({ id, start_time: start, activity_type: type, source: 'intervals.icu', ...extra }) as NormalizedWorkout;

    it('returns the activity that starts within five minutes with a compatible type', () => {
      const match = findMatchingIntervalsActivity(whoop, [
        icu('far', '2026-07-09T08:30:00-06:00'),
        icu('near', '2026-07-09T08:03:00-06:00'),
      ]);
      expect(match?.id).toBe('near');
    });

    it('compares instants across timezone offsets', () => {
      expect(findMatchingIntervalsActivity(whoop, [icu('utc', '2026-07-09T14:02:00Z')])?.id).toBe('utc');
    });

    it('prefers the closest start, then an exact type over Other', () => {
      expect(
        findMatchingIntervalsActivity(whoop, [
          icu('two', '2026-07-09T08:02:00-06:00'),
          icu('one', '2026-07-09T08:01:00-06:00'),
        ])?.id
      ).toBe('one');
      expect(
        findMatchingIntervalsActivity(whoop, [
          icu('other', '2026-07-09T08:00:00-06:00', 'Other'),
          icu('exact', '2026-07-09T08:04:00-06:00'),
        ])?.id
      ).toBe('exact');
    });

    it('returns null for a different type, a start too far away, or a Strava-only activity', () => {
      expect(findMatchingIntervalsActivity(whoop, [icu('run', '2026-07-09T08:00:00-06:00', 'Running')])).toBeNull();
      expect(findMatchingIntervalsActivity(whoop, [icu('late', '2026-07-09T08:06:00-06:00')])).toBeNull();
      expect(
        findMatchingIntervalsActivity(whoop, [
          icu('strava', '2026-07-09T08:00:00-06:00', undefined, { unavailable: true }),
        ])
      ).toBeNull();
    });
  });
});

describe('findMatchingGarminActivity', () => {
  const workout = (start_time: string, activity_type: NormalizedWorkout['activity_type'] = 'Running') =>
    ({ id: 'i1', start_time, activity_type, source: 'intervals.icu' }) as NormalizedWorkout;

  it('matches on the absolute start time', () => {
    const garmin = [{ id: 'g1', start_time: '2026-11-21T23:01:13Z', activity_type: 'Cycling' as const }];
    expect(findMatchingGarminActivity(workout('2026-11-21T16:01:13-07:00', 'Cycling'), garmin)?.id).toBe('g1');
  });

  it("falls back to wall-clock time for an activity recorded outside the athlete's home time zone", () => {
    // A run in Portland (UTC-8) for an athlete whose Intervals.icu time zone is Mountain (UTC-7).
    const garmin = [
      { id: 'g1', start_time: '2026-12-06T15:07:13Z', local_start_time: '2026-12-06T07:07:13', activity_type: 'Running' as const },
    ];
    const match = findMatchingGarminActivity(workout('2026-12-06T07:07:13-07:00'), garmin);
    expect(match).toBe(garmin[0]);
  });

  it('still requires a compatible sport on the wall-clock fallback', () => {
    const garmin = [
      { id: 'g1', start_time: '2026-12-06T15:07:13Z', local_start_time: '2026-12-06T07:07:13', activity_type: 'Cycling' as const },
    ];
    expect(findMatchingGarminActivity(workout('2026-12-06T07:07:13-07:00'), garmin)).toBeNull();
  });
});
