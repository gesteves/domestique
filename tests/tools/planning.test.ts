import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';
import type { PlannedWorkout, Race } from '../../src/types/index.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/trainerroad.js');

describe('PlanningTools', () => {
  let tools: PlanningTools;
  let mockIntervalsClient: IntervalsClient;
  let mockTrainerRoadClient: TrainerRoadClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-12-15T12:00:00Z'));

    mockIntervalsClient = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });

    vi.mocked(mockIntervalsClient.isOwnActivity).mockResolvedValue(true);
    mockTrainerRoadClient = new TrainerRoadClient({ calendarUrl: 'https://test.com' });

    // Mock getAthleteTimezone to return UTC
    vi.mocked(mockIntervalsClient.getAthleteTimezone).mockResolvedValue('UTC');
    vi.mocked(mockIntervalsClient.getAthleteTimezoneStrict).mockResolvedValue('UTC');
    // Default annotations to empty so getUpcomingActivities doesn't choke on auto-mocks.
    vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([]);
    vi.mocked(mockIntervalsClient.getRaces).mockResolvedValue([]);
    vi.mocked(mockTrainerRoadClient.getAnnotations).mockResolvedValue([]);
    vi.mocked(mockTrainerRoadClient.getTrainingPhaseStarts).mockResolvedValue([]);
    vi.mocked(mockTrainerRoadClient.getCurrentTrainingPhase).mockResolvedValue(null);
    vi.mocked(mockTrainerRoadClient.getUpcomingRaces).mockResolvedValue([]);

    tools = new PlanningTools(mockIntervalsClient, mockTrainerRoadClient);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getUpcomingActivities weekly targets', () => {
    it('adds Intervals.icu weekly targets and tolerates their failure', async () => {
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getRaces).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getWeeklyTargets).mockResolvedValue([
        { week_start: '2024-12-16', sport: 'Cycling', load: 450 },
      ]);

      const tools = new PlanningTools(mockIntervalsClient, null);
      const result = await tools.getUpcomingActivities({ oldest: '2024-12-16', newest: '2024-12-22' });
      expect(result.weekly_targets).toEqual([{ week_start: '2024-12-16', sport: 'Cycling', load: 450 }]);
      expect(mockIntervalsClient.getWeeklyTargets).toHaveBeenCalledWith('2024-12-16', '2024-12-22');

      vi.mocked(mockIntervalsClient.getWeeklyTargets).mockRejectedValue(new Error('down'));
      const withoutTargets = await tools.getUpcomingActivities({ oldest: '2024-12-16', newest: '2024-12-22' });
      expect(withoutTargets.weekly_targets).toBeUndefined();
    });
  });

  describe('getUpcomingActivities', () => {
    const trainerroadWorkouts: PlannedWorkout[] = [
      {
        id: 'tr-1',
        scheduled_for: '2024-12-16T09:00:00Z',
        name: 'Sweet Spot Base',
        expected_tss: 88,
        source: 'trainerroad',
      },
      {
        id: 'tr-2',
        scheduled_for: '2024-12-18T09:00:00Z',
        name: 'VO2max Intervals',
        expected_tss: 75,
        source: 'trainerroad',
      },
    ];

    const intervalsWorkouts: PlannedWorkout[] = [
      {
        id: 'int-1',
        scheduled_for: '2024-12-17T17:00:00Z',
        name: 'Easy Run',
        expected_tss: 35,
        source: 'intervals.icu',
      },
      {
        id: 'int-2',
        scheduled_for: '2024-12-19T08:00:00Z',
        name: 'Long Ride',
        expected_tss: 120,
        source: 'intervals.icu',
      },
    ];

    it("gives Stride sessions in the first two weeks their steps, like today's tools", async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      const steps = [{ label: 'Easy', duration: '0:30:00', target: 'Zone 2' }];
      const stride = {
        getPlannedWorkouts: vi.fn(async () => [
          { id: 'act_1', scheduled_for: '2024-12-15T09:00:00Z', name: 'Easy spin', source: 'stride' },
          { id: 'act_2', scheduled_for: '2025-01-10T09:00:00Z', name: 'Later', source: 'stride' },
        ]),
        getPlannedSteps: vi.fn(async () => steps),
        getAnnotations: vi.fn(async () => []),
        getRaces: vi.fn(async () => []),
      };
      const withStride = new PlanningTools(mockIntervalsClient, mockTrainerRoadClient, stride as never);

      const result = await withStride.getUpcomingActivities({ oldest: '2024-12-15', newest: '2025-01-15' });

      expect(result.workouts.map((w) => [w.id, 'steps' in w])).toEqual([
        ['act_1', true],
        ['act_2', false],
      ]);
      expect(stride.getPlannedSteps).toHaveBeenCalledTimes(1);
    });

    it('names the calendars that failed, so an empty list is not read as nothing planned', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockRejectedValue(new Error('ICU down'));

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts.map((w) => w.id)).toEqual(['tr-1', 'tr-2']);
      expect(result.unavailable_sources).toEqual(['intervals.icu']);
    });

    it('omits unavailable_sources when every calendar loads', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result).not.toHaveProperty('unavailable_sources');
    });

    it('should return merged workouts from both sources', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts).toHaveLength(4);
    });

    it('should sort workouts by date', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      const dates = result.workouts.map((w) => new Date(w.scheduled_for).getTime());
      for (let i = 1; i < dates.length; i++) {
        expect(dates[i]).toBeGreaterThanOrEqual(dates[i - 1]);
      }
    });

    it('should deduplicate similar workouts', async () => {
      const duplicateWorkout: PlannedWorkout = {
        id: 'int-dup',
        scheduled_for: '2024-12-16T09:00:00Z',
        name: 'Sweet Spot Base',
        expected_tss: 88,
        source: 'intervals.icu',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([duplicateWorkout]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts).toHaveLength(2); // Only TR workouts, duplicate removed
      expect(result.workouts.find((w) => w.source === 'intervals.icu')).toBeUndefined();
    });

    it('should handle TrainerRoad client not configured', async () => {
      const toolsWithoutTr = new PlanningTools(mockIntervalsClient, null);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);

      const result = await toolsWithoutTr.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts).toHaveLength(2);
    });

    it('should handle errors gracefully', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockRejectedValue(new Error('Failed'));
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts).toHaveLength(2);
    });

    it('should use correct date range with oldest only (defaults to 7 days)', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(mockIntervalsClient.getPlannedEvents).toHaveBeenCalledWith(
        '2024-12-15',
        '2024-12-22'
      );
    });

    it('should use correct date range with both oldest and newest', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      await tools.getUpcomingActivities({ oldest: '2024-12-15', newest: '2024-12-31' });

      expect(mockIntervalsClient.getPlannedEvents).toHaveBeenCalledWith(
        '2024-12-15',
        '2024-12-31'
      );
    });

    it('should parse natural language dates', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      await tools.getUpcomingActivities({ oldest: 'today', newest: 'next week' });

      // System time is set to 2024-12-15, "next week" should resolve to 2024-12-22
      expect(mockIntervalsClient.getPlannedEvents).toHaveBeenCalledWith(
        '2024-12-15',
        '2024-12-22'
      );
    });

    it('should default oldest to today when not provided', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      await tools.getUpcomingActivities({});

      // System time is set to 2024-12-15, should default to today + 7 days
      expect(mockIntervalsClient.getPlannedEvents).toHaveBeenCalledWith(
        '2024-12-15',
        '2024-12-22'
      );
    });

    it('should filter by sport when specified', async () => {
      const bikeWorkout: PlannedWorkout = {
        id: 'tr-1',
        scheduled_for: '2024-12-16T09:00:00Z',
        name: 'Sweet Spot Base',
        expected_tss: 88,
        sport: 'Cycling',
        source: 'trainerroad',
      };

      const runWorkout: PlannedWorkout = {
        id: 'int-1',
        scheduled_for: '2024-12-17T17:00:00Z',
        name: 'Easy Run',
        expected_tss: 35,
        sport: 'Running',
        source: 'intervals.icu',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([bikeWorkout]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([runWorkout]);

      const cyclingResult = await tools.getUpcomingActivities({ oldest: '2024-12-15', sport: 'cycling' });
      expect(cyclingResult.workouts).toHaveLength(1);
      expect(cyclingResult.workouts[0].sport).toBe('Cycling');

      const runningResult = await tools.getUpcomingActivities({ oldest: '2024-12-15', sport: 'running' });
      expect(runningResult.workouts).toHaveLength(1);
      expect(runningResult.workouts[0].sport).toBe('Running');
    });

    it('should deduplicate annotations by name+overlap with Intervals.icu winning over TrainerRoad', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([
        {
          id: 'icu-vac',
          category: 'Holiday',
          name: 'Vacation',
          start_date: '2024-12-16',
          end_date: '2024-12-20',
          training_availability: 'Unavailable',
        },
      ]);
      vi.mocked(mockTrainerRoadClient.getAnnotations).mockResolvedValue([
        {
          id: 'tr-vac',
          category: 'Note',
          name: 'Vacation',
          start_date: '2024-12-17',
          end_date: '2024-12-19',
        },
      ]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.annotations).toHaveLength(1);
      expect(result.annotations[0].id).toBe('icu-vac');
      expect(result.annotations[0].category).toBe('Holiday');
      expect(result.annotations[0].training_availability).toBe('Unavailable');
    });

    it('should concatenate annotations from Intervals.icu and TrainerRoad sorted by start_date', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([
        {
          id: 'icu-1',
          category: 'Sick',
          name: 'Cold',
          start_date: '2024-12-18',
        },
      ]);
      vi.mocked(mockTrainerRoadClient.getAnnotations).mockResolvedValue([
        {
          id: 'tr-1',
          category: 'Note',
          name: 'Vacation',
          start_date: '2024-12-16',
          end_date: '2024-12-17',
        },
      ]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.annotations).toHaveLength(2);
      expect(result.annotations[0].id).toBe('tr-1');
      expect(result.annotations[1].id).toBe('icu-1');
      expect(mockTrainerRoadClient.getAnnotations).toHaveBeenCalledWith(
        '2024-12-15',
        '2024-12-22',
        'UTC'
      );
    });

    it('should return empty array when sport filter has no match', async () => {
      const bikeWorkout: PlannedWorkout = {
        id: 'tr-1',
        scheduled_for: '2024-12-16T09:00:00Z',
        name: 'Sweet Spot Base',
        expected_tss: 88,
        sport: 'Cycling',
        source: 'trainerroad',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([bikeWorkout]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15', sport: 'swimming' });

      expect(result.workouts).toEqual([]);
    });

    it('should include races detected within the requested range', async () => {
      const inRangeRace: Race = {
        scheduled_for: '2024-12-20T08:00:00Z',
        name: 'Local Crit',
        sport: 'Triathlon',
      };
      const outOfRangeRace: Race = {
        scheduled_for: '2025-01-15T08:00:00Z',
        name: 'New Year Race',
        sport: 'Triathlon',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      vi.mocked(mockTrainerRoadClient.getUpcomingRaces).mockResolvedValue([inRangeRace, outOfRangeRace]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15', newest: '2024-12-31' });

      expect(result.races).toEqual([inRangeRace]);
    });

    it('merges races from both Intervals.icu and TrainerRoad', async () => {
      const icuRace: Race = {
        scheduled_for: '2024-12-22T08:00:00Z',
        name: 'Boston Marathon',
        sport: 'Running',
        priority: 'A',
      };
      const trRace: Race = {
        scheduled_for: '2024-12-20T08:00:00Z',
        name: 'Local Tri',
        sport: 'Triathlon',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getRaces).mockResolvedValue([icuRace]);
      vi.mocked(mockTrainerRoadClient.getUpcomingRaces).mockResolvedValue([trRace]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15', newest: '2024-12-31' });

      // Sorted by scheduled_for ascending, both sources represented.
      expect(result.races).toEqual([trRace, icuRace]);
      expect(result.races[1].priority).toBe('A');
    });

    it('dedupes a same-name+sport+date collision in favor of the ICU entry for non-tri', async () => {
      const trCopy: Race = {
        scheduled_for: '2024-12-22T08:00:00Z',
        name: 'Boston Marathon',
        sport: 'Running',
        description: 'TR fallback',
      };
      const icuCanonical: Race = {
        scheduled_for: '2024-12-22T08:00:00Z',
        name: 'Boston Marathon',
        sport: 'Running',
        description: 'ICU canonical',
        priority: 'A',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getRaces).mockResolvedValue([icuCanonical]);
      vi.mocked(mockTrainerRoadClient.getUpcomingRaces).mockResolvedValue([trCopy]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15', newest: '2024-12-31' });

      expect(result.races).toHaveLength(1);
      expect(result.races[0].description).toBe('ICU canonical');
      expect(result.races[0].priority).toBe('A');
    });

    it('should return empty races when TrainerRoad client is not configured', async () => {
      const toolsWithoutTr = new PlanningTools(mockIntervalsClient, null);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      const result = await toolsWithoutTr.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.races).toEqual([]);
    });

    it('should zero out races when type is "workouts"', async () => {
      const race: Race = {
        scheduled_for: '2024-12-20T08:00:00Z',
        name: 'Local Crit',
        sport: 'Triathlon',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);
      vi.mocked(mockTrainerRoadClient.getUpcomingRaces).mockResolvedValue([race]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15', type: 'workouts' });

      expect(result.races).toEqual([]);
      expect(result.workouts.length).toBeGreaterThan(0);
    });

    it('should zero out workouts when type is "races"', async () => {
      const race: Race = {
        scheduled_for: '2024-12-20T08:00:00Z',
        name: 'Local Crit',
        sport: 'Triathlon',
      };

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trainerroadWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(intervalsWorkouts);
      vi.mocked(mockTrainerRoadClient.getUpcomingRaces).mockResolvedValue([race]);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15', type: 'races' });

      expect(result.workouts).toEqual([]);
      expect(result.races).toEqual([race]);
    });
  });

  describe('setWorkoutIntervals', () => {
    it('should set intervals on activity successfully', async () => {
      vi.mocked(mockIntervalsClient.updateActivityIntervals).mockResolvedValue(undefined);

      const result = await tools.setWorkoutIntervals({
        activity_id: 'i12345_activity123',
        intervals: [
          { start_time: 0, end_time: 300, type: 'RECOVERY', label: 'Warmup' },
          { start_time: 300, end_time: 600, type: 'WORK', label: 'Interval 1' },
          { start_time: 600, end_time: 660, type: 'RECOVERY', label: 'Recovery 1' },
        ],
      });

      expect(result.activity_id).toBe('i12345_activity123');
      expect(result.intervals_set).toBe(3);
      expect(result.intervals_icu_url).toBe('https://intervals.icu/activities/i12345_activity123');

      expect(mockIntervalsClient.updateActivityIntervals).toHaveBeenCalledWith(
        'i12345_activity123',
        [
          { start_time: 0, end_time: 300, type: 'RECOVERY', label: 'Warmup' },
          { start_time: 300, end_time: 600, type: 'WORK', label: 'Interval 1' },
          { start_time: 600, end_time: 660, type: 'RECOVERY', label: 'Recovery 1' },
        ],
        true
      );
    });

    it('should pass replace_existing_intervals=false to client when specified', async () => {
      vi.mocked(mockIntervalsClient.updateActivityIntervals).mockResolvedValue(undefined);

      await tools.setWorkoutIntervals({
        activity_id: 'activity123',
        intervals: [{ start_time: 0, end_time: 300, type: 'WORK' }],
        replace_existing_intervals: false,
      });

      expect(mockIntervalsClient.updateActivityIntervals).toHaveBeenCalledWith(
        'activity123',
        [{ start_time: 0, end_time: 300, type: 'WORK' }],
        false
      );
    });

    it('should pass replace_existing_intervals=true to client when explicitly specified', async () => {
      vi.mocked(mockIntervalsClient.updateActivityIntervals).mockResolvedValue(undefined);

      await tools.setWorkoutIntervals({
        activity_id: 'activity123',
        intervals: [{ start_time: 0, end_time: 300, type: 'WORK' }],
        replace_existing_intervals: true,
      });

      expect(mockIntervalsClient.updateActivityIntervals).toHaveBeenCalledWith(
        'activity123',
        [{ start_time: 0, end_time: 300, type: 'WORK' }],
        true
      );
    });

    it('should set intervals without labels', async () => {
      vi.mocked(mockIntervalsClient.updateActivityIntervals).mockResolvedValue(undefined);

      const result = await tools.setWorkoutIntervals({
        activity_id: 'activity456',
        intervals: [
          { start_time: 0, end_time: 300, type: 'WORK' },
          { start_time: 300, end_time: 360, type: 'RECOVERY' },
        ],
      });

      expect(result.intervals_set).toBe(2);
    });

    it('should throw error when intervals array is empty', async () => {
      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'activity123',
          intervals: [],
        })
      ).rejects.toThrow('At least one interval is required');
    });

    it('should throw error for negative start_time', async () => {
      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'activity123',
          intervals: [{ start_time: -1, end_time: 300, type: 'WORK' }],
        })
      ).rejects.toThrow('Interval 1: start_time must be a non-negative number');
    });

    it('should throw error when end_time is not greater than start_time', async () => {
      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'activity123',
          intervals: [{ start_time: 300, end_time: 300, type: 'WORK' }],
        })
      ).rejects.toThrow('Interval 1: end_time must be greater than start_time');
    });

    it('should throw error when end_time is less than start_time', async () => {
      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'activity123',
          intervals: [{ start_time: 300, end_time: 200, type: 'WORK' }],
        })
      ).rejects.toThrow('Interval 1: end_time must be greater than start_time');
    });

    it('should throw error for invalid interval type', async () => {
      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'activity123',
          intervals: [{ start_time: 0, end_time: 300, type: 'INVALID' as 'WORK' }],
        })
      ).rejects.toThrow("Interval 1: type must be 'WORK' or 'RECOVERY'");
    });

    it('should validate all intervals and report first error', async () => {
      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'activity123',
          intervals: [
            { start_time: 0, end_time: 300, type: 'WORK' }, // valid
            { start_time: 300, end_time: 200, type: 'RECOVERY' }, // invalid
            { start_time: -1, end_time: 100, type: 'WORK' }, // also invalid but checked second
          ],
        })
      ).rejects.toThrow('Interval 2: end_time must be greater than start_time');
    });

    it('should propagate API errors', async () => {
      vi.mocked(mockIntervalsClient.updateActivityIntervals).mockRejectedValue(
        new Error('Activity not found')
      );

      await expect(
        tools.setWorkoutIntervals({
          activity_id: 'nonexistent',
          intervals: [{ start_time: 0, end_time: 300, type: 'WORK' }],
        })
      ).rejects.toThrow('Activity not found');
    });
  });
});
