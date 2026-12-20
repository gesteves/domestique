import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  DOMESTIQUE_TAG,
  areWorkoutsSimilar,
  matchWhoopActivity,
  enrichWorkoutsWithWhoop,
  enrichCompletedWorkouts,
  normalizeActivityTypeToSport,
  sportToActivityType,
  fetchAndMergePlannedWorkouts,
} from '../../src/utils/workout-utils.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { WhoopClient } from '../../src/clients/whoop.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';
import type { GarminClient, GarminActivity } from '../../src/clients/garmin.js';
import type { PlannedWorkout, NormalizedWorkout, StrainActivity } from '../../src/types/index.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/whoop.js');
vi.mock('../../src/clients/trainerroad.js');

describe('workout-utils', () => {
  describe('DOMESTIQUE_TAG', () => {
    it('should be the expected value', () => {
      expect(DOMESTIQUE_TAG).toBe('domestique');
    });
  });

  describe('areWorkoutsSimilar', () => {
    const createPlannedWorkout = (
      overrides: Partial<PlannedWorkout> = {}
    ): PlannedWorkout => ({
      id: 'test-id',
      name: 'Test Workout',
      scheduled_for: '2024-12-15T08:00:00',
      sport: 'Cycling',
      source: 'intervals.icu',
      ...overrides,
    });

    it('should return false for different days', () => {
      const a = createPlannedWorkout({ scheduled_for: '2024-12-15T08:00:00' });
      const b = createPlannedWorkout({ scheduled_for: '2024-12-16T08:00:00' });
      expect(areWorkoutsSimilar(a, b)).toBe(false);
    });

    it('should return true for matching external_id', () => {
      const a = createPlannedWorkout({ external_id: 'tr-123' });
      const b = createPlannedWorkout({ external_id: 'tr-123' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return true when a.id matches b.external_id', () => {
      const a = createPlannedWorkout({ id: 'tr-123' });
      const b = createPlannedWorkout({ external_id: 'tr-123' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return true when b.id matches a.external_id', () => {
      const a = createPlannedWorkout({ external_id: 'tr-123' });
      const b = createPlannedWorkout({ id: 'tr-123' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return true for similar names (partial match)', () => {
      const a = createPlannedWorkout({ name: 'Tempo Run' });
      const b = createPlannedWorkout({ name: 'Tempo' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return true for similar names (case insensitive)', () => {
      const a = createPlannedWorkout({ name: 'TEMPO RUN' });
      const b = createPlannedWorkout({ name: 'tempo run' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return true for similar names (ignoring special characters)', () => {
      const a = createPlannedWorkout({ name: 'Tempo Run - Easy' });
      const b = createPlannedWorkout({ name: 'TempoRunEasy' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return true for similar TSS (within 5)', () => {
      const a = createPlannedWorkout({ expected_tss: 50, name: 'Workout A' });
      const b = createPlannedWorkout({ expected_tss: 53, name: 'Workout B' });
      expect(areWorkoutsSimilar(a, b)).toBe(true);
    });

    it('should return false for different TSS (more than 5 apart)', () => {
      const a = createPlannedWorkout({ expected_tss: 50, name: 'Workout A' });
      const b = createPlannedWorkout({ expected_tss: 60, name: 'Workout B' });
      expect(areWorkoutsSimilar(a, b)).toBe(false);
    });

    it('should return false for completely different workouts', () => {
      const a = createPlannedWorkout({ name: 'Sprint Intervals', expected_tss: 80 });
      const b = createPlannedWorkout({ name: 'Recovery Ride', expected_tss: 30 });
      expect(areWorkoutsSimilar(a, b)).toBe(false);
    });
  });

  describe('matchWhoopActivity', () => {
    const createWorkout = (
      overrides: Partial<NormalizedWorkout> = {}
    ): NormalizedWorkout => ({
      id: 'w1',
      start_time: '2024-12-15T10:00:00Z',
      activity_type: 'Cycling',
      duration_seconds: 3600,
      source: 'intervals.icu',
      ...overrides,
    });

    const createStrainActivity = (
      overrides: Partial<StrainActivity> = {}
    ): StrainActivity => ({
      id: 'a1',
      start_time: '2024-12-15T10:02:00Z',
      end_time: '2024-12-15T11:02:00Z',
      activity_type: 'Cycling',
      strain_score: 10.5,
      average_heart_rate: 145,
      max_heart_rate: 175,
      calories: 500,
      distance: 25000,
      elevation_gain: 300,
      zone_durations: [600, 1200, 900, 600, 300],
      ...overrides,
    });

    it('should return matched Whoop data for matching activity', () => {
      const workout = createWorkout();
      const activities = [createStrainActivity()];

      const result = matchWhoopActivity(workout, activities);

      expect(result).not.toBeNull();
      expect(result?.id).toBe('a1');
      expect(result?.strain_score).toBe(10.5);
      expect(result?.average_heart_rate).toBe(145);
      expect(result?.max_heart_rate).toBe(175);
      expect(result?.calories).toBe(500);
      expect(result?.distance).toBe(25000);
      expect(result?.elevation_gain).toBe(300);
      expect(result?.zone_durations).toEqual([600, 1200, 900, 600, 300]);
    });

    it('should return null when no matching activity found', () => {
      const workout = createWorkout();
      const activities = [
        createStrainActivity({
          start_time: '2024-12-15T15:00:00Z', // Too far from workout
        }),
      ];

      const result = matchWhoopActivity(workout, activities);

      expect(result).toBeNull();
    });

    it('should return null when activities array is empty', () => {
      const workout = createWorkout();

      const result = matchWhoopActivity(workout, []);

      expect(result).toBeNull();
    });

    it('should handle undefined optional fields', () => {
      const workout = createWorkout();
      const activities = [
        {
          id: 'a1',
          start_time: '2024-12-15T10:02:00Z',
          end_time: '2024-12-15T11:02:00Z',
          activity_type: 'Cycling' as const,
          strain_score: 10.5,
          // No optional fields
        },
      ];

      const result = matchWhoopActivity(workout, activities);

      expect(result).not.toBeNull();
      expect(result?.strain_score).toBe(10.5);
      expect(result?.average_heart_rate).toBeUndefined();
      expect(result?.calories).toBeUndefined();
    });
  });

  describe('enrichWorkoutsWithWhoop', () => {
    const createWorkout = (
      overrides: Partial<NormalizedWorkout> = {}
    ): NormalizedWorkout => ({
      id: 'w1',
      start_time: '2024-12-15T10:00:00Z',
      activity_type: 'Cycling',
      duration_seconds: 3600,
      source: 'intervals.icu',
      ...overrides,
    });

    const mockWhoopActivities: StrainActivity[] = [
      {
        id: 'a1',
        start_time: '2024-12-15T10:02:00Z',
        end_time: '2024-12-15T11:02:00Z',
        activity_type: 'Cycling',
        strain_score: 10.5,
        average_heart_rate: 145,
        max_heart_rate: 175,
        calories: 500,
      },
    ];

    it('should return workouts with null whoop when no whoop client', async () => {
      const workouts = [createWorkout()];
      const result = await enrichWorkoutsWithWhoop(workouts, null, '2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].whoop).toBeNull();
      expect(result[0].id).toBe('w1');
    });

    it('should enrich workouts with matched Whoop data', async () => {
      const mockWhoop = new WhoopClient({
        accessToken: 'test',
        refreshToken: 'test',
        clientId: 'test',
        clientSecret: 'test',
      });
      vi.mocked(mockWhoop.getWorkouts).mockResolvedValue(mockWhoopActivities);

      const workouts = [createWorkout()];
      const result = await enrichWorkoutsWithWhoop(workouts, mockWhoop, '2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].whoop).not.toBeNull();
      expect(result[0].whoop?.strain_score).toBe(10.5);
    });

    it('flags whoop_unavailable on each workout when Whoop fetch errors', async () => {
      const mockWhoop = new WhoopClient({
        accessToken: 'test',
        refreshToken: 'test',
        clientId: 'test',
        clientSecret: 'test',
      });
      vi.mocked(mockWhoop.getWorkouts).mockRejectedValue(new Error('API Error'));

      const workouts = [createWorkout(), createWorkout({ id: 'w2' })];
      const result = await enrichWorkoutsWithWhoop(workouts, mockWhoop, '2024-12-15', '2024-12-15');

      expect(result).toHaveLength(2);
      expect(result[0].whoop).toBeNull();
      expect(result[0].whoop_unavailable).toBe(true);
      expect(result[1].whoop).toBeNull();
      expect(result[1].whoop_unavailable).toBe(true);
    });

    it('does not flag whoop_unavailable when fetch succeeds with no matches', async () => {
      const mockWhoop = new WhoopClient({
        accessToken: 'test',
        refreshToken: 'test',
        clientId: 'test',
        clientSecret: 'test',
      });
      vi.mocked(mockWhoop.getWorkouts).mockResolvedValue([]);

      const workouts = [createWorkout()];
      const result = await enrichWorkoutsWithWhoop(workouts, mockWhoop, '2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].whoop).toBeNull();
      expect(result[0].whoop_unavailable).toBeUndefined();
    });
  });

  describe('enrichCompletedWorkouts', () => {
    const workout = (overrides: Partial<NormalizedWorkout> = {}): NormalizedWorkout => ({
      id: 'i1',
      start_time: '2026-11-21T16:01:13-07:00',
      activity_type: 'Cycling',
      source: 'intervals.icu',
      intervals_icu_url: 'https://intervals.icu/activities/i1',
      zwift_url: 'https://www.zwift.com/activity/1',
      ...overrides,
    } as NormalizedWorkout);

    const zwiftRide: GarminActivity = {
      id: '111',
      name: 'Zwift - TrainerRoad: Geiger',
      start_time: '2026-11-21T23:01:13Z',
      activity_type: 'Cycling',
      training_effect: { aerobic: 5, anaerobic: 3, label: 'VO2 Max' },
    };

    function fakeGarmin(activities: GarminActivity[] | Error, detail = vi.fn().mockResolvedValue({ stamina: { start: '100%', end: '76%' } })) {
      return {
        getActivities: activities instanceof Error ? vi.fn().mockRejectedValue(activities) : vi.fn().mockResolvedValue(activities),
        getActivityDetail: detail,
      } as unknown as GarminClient & { getActivities: ReturnType<typeof vi.fn>; getActivityDetail: ReturnType<typeof vi.fn> };
    }

    it('leaves the garmin block out entirely when Garmin is not connected', async () => {
      const [result] = await enrichCompletedWorkouts([workout()], { whoop: null, garmin: null }, '2026-11-21', '2026-11-21');
      expect(result).not.toHaveProperty('garmin');
      expect(result.whoop).toBeNull();
    });

    it("matches a Zwift upload by start time and adds Garmin's Training Effect before the links", async () => {
      const garmin = fakeGarmin([zwiftRide]);
      const [result] = await enrichCompletedWorkouts([workout()], { whoop: null, garmin }, '2026-11-21', '2026-11-21');

      expect(result.garmin).toEqual({
        activity_id: '111',
        training_effect: { aerobic: 5, anaerobic: 3, label: 'VO2 Max' },
        url: 'https://connect.garmin.com/modern/activity/111',
      });
      expect(garmin.getActivityDetail).not.toHaveBeenCalled();
      const keys = Object.keys(result);
      expect(keys.indexOf('garmin')).toBeGreaterThan(keys.indexOf('whoop'));
      expect(keys.slice(-3)).toEqual(['source', 'intervals_icu_url', 'zwift_url']);
    });

    it('adds the per-activity detail only when asked', async () => {
      const garmin = fakeGarmin([zwiftRide]);
      const [result] = await enrichCompletedWorkouts([workout()], { whoop: null, garmin }, '2026-11-21', '2026-11-21', {
        garminDetail: true,
      });
      expect(garmin.getActivityDetail).toHaveBeenCalledWith('111');
      expect(result.garmin).toMatchObject({ stamina: { start: '100%', end: '76%' }, url: expect.any(String) });
    });

    it('keeps the Training Effect when the detail request fails', async () => {
      const garmin = fakeGarmin([zwiftRide], vi.fn().mockRejectedValue(new Error('boom')));
      const [result] = await enrichCompletedWorkouts([workout()], { whoop: null, garmin }, '2026-11-21', '2026-11-21', {
        garminDetail: true,
      });
      expect(result.garmin?.training_effect?.aerobic).toBe(5);
      expect(result.garmin).not.toHaveProperty('stamina');
    });

    it('matches each leg of a multisport race to its own Garmin activity', async () => {
      const legs: GarminActivity[] = [
        { id: '832', start_time: '2026-09-20T14:26:00Z', activity_type: 'Swimming', training_effect: { aerobic: 3.5 } },
        { id: '835', start_time: '2026-09-20T15:02:39Z', activity_type: 'Cycling', training_effect: { aerobic: 4.8 } },
        { id: '837', start_time: '2026-09-20T17:47:11Z', activity_type: 'Running', training_effect: { aerobic: 5 } },
      ];
      const result = await enrichCompletedWorkouts(
        [
          workout({ id: 'bike', start_time: '2026-09-20T08:02:39-07:00', activity_type: 'Cycling' }),
          workout({ id: 'run', start_time: '2026-09-20T10:47:11-07:00', activity_type: 'Running' }),
        ],
        { whoop: null, garmin: fakeGarmin(legs) },
        '2026-09-20',
        '2026-09-20'
      );
      expect(result.map((w) => w.garmin?.activity_id)).toEqual(['835', '837']);
    });

    it('sets garmin to null when nothing matches, and flags garmin_unavailable when the fetch fails', async () => {
      const [unmatched] = await enrichCompletedWorkouts(
        [workout({ activity_type: 'Running' })],
        { whoop: null, garmin: fakeGarmin([zwiftRide]) },
        '2026-11-21',
        '2026-11-21'
      );
      expect(unmatched.garmin).toBeNull();
      expect(unmatched.garmin_unavailable).toBeUndefined();

      const [failed] = await enrichCompletedWorkouts(
        [workout()],
        { whoop: null, garmin: fakeGarmin(new Error('Garmin down')) },
        '2026-11-21',
        '2026-11-21'
      );
      expect(failed.garmin).toBeNull();
      expect(failed.garmin_unavailable).toBe(true);
    });

    it("doesn't call Garmin for an empty list", async () => {
      const garmin = fakeGarmin([zwiftRide]);
      expect(await enrichCompletedWorkouts([], { whoop: null, garmin }, '2026-11-21', '2026-11-21')).toEqual([]);
      expect(garmin.getActivities).not.toHaveBeenCalled();
    });
  });

  describe('normalizeActivityTypeToSport', () => {
    it('should normalize known activity types', () => {
      expect(normalizeActivityTypeToSport('Cycling')).toBe('cycling');
      expect(normalizeActivityTypeToSport('Running')).toBe('running');
      expect(normalizeActivityTypeToSport('Swimming')).toBe('swimming');
      expect(normalizeActivityTypeToSport('Skiing')).toBe('skiing');
      expect(normalizeActivityTypeToSport('Hiking')).toBe('hiking');
      expect(normalizeActivityTypeToSport('Rowing')).toBe('rowing');
      expect(normalizeActivityTypeToSport('Strength')).toBe('strength');
    });

    it('should return other for unknown activity types', () => {
      expect(normalizeActivityTypeToSport('Yoga')).toBe('other');
      expect(normalizeActivityTypeToSport('Unknown')).toBe('other');
    });
  });

  describe('sportToActivityType', () => {
    it('should convert known sports to ActivityType', () => {
      expect(sportToActivityType('cycling')).toBe('Cycling');
      expect(sportToActivityType('running')).toBe('Running');
      expect(sportToActivityType('swimming')).toBe('Swimming');
      expect(sportToActivityType('skiing')).toBe('Skiing');
      expect(sportToActivityType('hiking')).toBe('Hiking');
      expect(sportToActivityType('rowing')).toBe('Rowing');
      expect(sportToActivityType('strength')).toBe('Strength');
    });

    it('should return undefined for unknown sports', () => {
      expect(sportToActivityType('yoga')).toBeUndefined();
      expect(sportToActivityType('other')).toBeUndefined();
    });
  });

  describe('fetchAndMergePlannedWorkouts', () => {
    let mockIntervals: IntervalsClient;
    let mockTrainerRoad: TrainerRoadClient;

    const trWorkouts: PlannedWorkout[] = [
      {
        id: 'tr-1',
        scheduled_for: '2024-12-15T09:00:00Z',
        name: 'Sweet Spot Base',
        expected_tss: 88,
        source: 'trainerroad',
      },
    ];

    const icuWorkouts: PlannedWorkout[] = [
      {
        id: 'int-1',
        scheduled_for: '2024-12-15T17:00:00Z',
        name: 'Easy Run',
        expected_tss: 35,
        source: 'intervals.icu',
      },
    ];

    beforeEach(() => {
      vi.clearAllMocks();
      mockIntervals = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
      mockTrainerRoad = new TrainerRoadClient({ calendarUrl: 'https://test.com' });
    });

    it('should merge workouts from both sources', async () => {
      vi.mocked(mockTrainerRoad.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervals.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, mockTrainerRoad, '2024-12-15', '2024-12-15', 'UTC'
      );

      expect(result).toHaveLength(2);
      expect(unavailable).toEqual([]);
    });

    it('should handle null TrainerRoad client', async () => {
      vi.mocked(mockIntervals.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, null, '2024-12-15', '2024-12-15', 'UTC'
      );

      expect(result).toHaveLength(1);
      expect(result[0].source).toBe('intervals.icu');
    });

    it('should handle TrainerRoad fetch error gracefully', async () => {
      vi.mocked(mockTrainerRoad.getPlannedWorkouts).mockRejectedValue(new Error('Failed'));
      vi.mocked(mockIntervals.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, mockTrainerRoad, '2024-12-15', '2024-12-15', 'UTC'
      );

      expect(result).toHaveLength(1);
      expect(result[0].source).toBe('intervals.icu');
      expect(unavailable).toEqual(['trainerroad']);
    });

    it('should handle Intervals.icu fetch error gracefully', async () => {
      vi.mocked(mockTrainerRoad.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervals.getPlannedEvents).mockRejectedValue(new Error('Failed'));

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, mockTrainerRoad, '2024-12-15', '2024-12-15', 'UTC'
      );

      expect(result).toHaveLength(1);
      expect(result[0].source).toBe('trainerroad');
      expect(unavailable).toEqual(['intervals.icu']);
    });

    it('should deduplicate similar workouts', async () => {
      const duplicateIcu: PlannedWorkout[] = [
        {
          id: 'int-dup',
          scheduled_for: '2024-12-15T09:00:00Z',
          name: 'Sweet Spot Base',
          expected_tss: 88,
          source: 'intervals.icu',
        },
      ];

      vi.mocked(mockTrainerRoad.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervals.getPlannedEvents).mockResolvedValue(duplicateIcu);

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, mockTrainerRoad, '2024-12-15', '2024-12-15', 'UTC'
      );

      expect(result).toHaveLength(1);
      expect(result[0].source).toBe('trainerroad');
    });

    it("puts Stride's sessions first and drops their copies from the other sources", async () => {
      const stride = {
        getPlannedWorkouts: vi.fn(async () => [
          { id: 'act_1', scheduled_for: '2024-12-15T09:00:00Z', name: 'Sweet Spot Base', expected_tss: 88, source: 'stride' } as PlannedWorkout,
        ]),
      };
      vi.mocked(mockTrainerRoad.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervals.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, mockTrainerRoad, '2024-12-15', '2024-12-15', 'UTC', stride as never
      );

      expect(result.map((w) => w.id)).toEqual(['act_1', 'int-1']);
      expect(stride.getPlannedWorkouts).toHaveBeenCalledWith('2024-12-15', '2024-12-15', 'UTC');
    });

    it('carries on without Stride when it fails', async () => {
      const stride = { getPlannedWorkouts: vi.fn(async () => { throw new Error('down'); }) };
      vi.mocked(mockIntervals.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const { workouts: result, unavailable_sources: unavailable } = await fetchAndMergePlannedWorkouts(
        mockIntervals, null, '2024-12-15', '2024-12-15', 'UTC', stride as never
      );

      expect(result.map((w) => w.id)).toEqual(['int-1']);
      expect(unavailable).toEqual(['stride']);
    });
  });
});
