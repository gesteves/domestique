import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';
import type { PlannedWorkout } from '../../src/types/index.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/trainerroad.js');

// Stub the Claude-backed converter so unit tests don't hit Anthropic. The fake
// returns `structure` verbatim, which lets the pre-existing assertions on the
// stored description body keep working (they were written against the now-
// removed `workout_doc` input — identity passthrough preserves them).
const mockGenerateWorkoutDoc = vi.fn(
  async ({ structure }: { sport: 'cycling' | 'running' | 'swimming'; structure: string }) => structure
);
const mockGenerateWorkoutName = vi.fn(async (..._args: unknown[]) => 'Generated Name');
vi.mock('../../src/utils/workout-generator.js', () => ({
  generateWorkoutDoc: (...args: Parameters<typeof mockGenerateWorkoutDoc>) =>
    mockGenerateWorkoutDoc(...args),
  generateWorkoutName: (...args: unknown[]) => mockGenerateWorkoutName(...args),
}));

describe('PlanningTools sync operations', () => {
  let tools: PlanningTools;
  let mockIntervalsClient: IntervalsClient;
  let mockTrainerRoadClient: TrainerRoadClient;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateWorkoutDoc.mockClear();
    mockGenerateWorkoutDoc.mockImplementation(async ({ structure }) => structure);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-12-15T12:00:00Z'));

    mockIntervalsClient = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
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
    // The whole feed: by default, whatever the planned workouts mock returns.
    vi.mocked(mockTrainerRoadClient.getEventIds).mockImplementation(
      async () => new Set((await mockTrainerRoadClient.getPlannedWorkouts('', '')).map((w) => w.id))
    );

    tools = new PlanningTools(mockIntervalsClient, mockTrainerRoadClient);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('createWorkout (running)', () => {
    it('should create workout with all required fields', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 123,
        uid: 'uid-123',
        name: 'Test Run',
        start_date_local: '2024-12-16',
        type: 'Run',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-16',
        name: 'Test Run',
        structure: 'Warmup\n- 10m Z2 Pace',
      });

      expect(result.id).toBe(123);
      expect(result.uid).toBe('uid-123');
      expect(result.name).toBe('Test Run');
      expect(result.intervals_icu_url).toContain('2024-12-16');
    });

    it('passes start time, indoor, carbs per hour and extra tags', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 125,
        uid: 'uid-125',
        name: 'Treadmill Run',
        start_date_local: '2024-12-18T06:15:00',
        type: 'Run',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-18',
        name: 'Treadmill Run',
        structure: 'Main Set\n- 30m Z2 Pace',
        start_time: '06:15',
        indoor: true,
        carbs_per_hour: 60,
        tags: ['treadmill', 'Domestique'],
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-18T06:15:00',
          indoor: true,
          carbs_per_hour: 60,
          tags: ['domestique', 'treadmill'],
        })
      );
    });

    it('should create workout with optional fields', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 124,
        uid: 'uid-124',
        name: 'Interval Run',
        start_date_local: '2024-12-17',
        type: 'Run',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-17',
        name: 'Interval Run',
        description: 'RPE-based intervals',
        structure: 'Main Set 5x\n- 3m Z4 Pace',
        trainerroad_uid: 'tr-789',
      });

      expect(result.id).toBe(124);

      // Verify createEvent was called with correct parameters
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Interval Run',
          type: 'Run',
          category: 'WORKOUT',
          tags: ['domestique'],
          external_id: 'tr-789',
        })
      );
    });

    it('should put description before structure in the stored body', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 128,
        uid: 'uid-128',
        name: 'Ordered Run',
        start_date_local: '2024-12-22',
        type: 'Run',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-22',
        name: 'Ordered Run',
        description: 'Notes about the run',
        structure: 'Warmup\n- 10m Z2 Pace',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          description: 'Notes about the run\n\nWarmup\n- 10m Z2 Pace',
        })
      );
    });

    it('should add midnight time when only date is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 129,
        uid: 'uid-129',
        name: 'Date Only Run',
        start_date_local: '2024-12-23T00:00:00',
        type: 'Run',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-23',
        name: 'Date Only Run',
        structure: '- 10m Z2 Pace',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-23T00:00:00',
        })
      );
    });

    it('should preserve time when full datetime is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 130,
        uid: 'uid-130',
        name: 'Datetime Run',
        start_date_local: '2024-12-24T14:30:00',
        type: 'Run',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-24T14:30:00',
        name: 'Datetime Run',
        structure: '- 10m Z2 Pace',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-24T14:30:00',
        })
      );
    });

    it('should include domestique tag automatically', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 125,
        uid: 'uid-125',
        name: 'Tagged Run',
        start_date_local: '2024-12-18',
        type: 'Run',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-18',
        name: 'Tagged Run',
        structure: '- 30m Z2 Pace',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: ['domestique'],
        })
      );
    });

    it('should store trainerroad_uid in external_id', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 126,
        uid: 'uid-126',
        name: 'Synced Run',
        start_date_local: '2024-12-19',
        type: 'Run',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-19',
        name: 'Synced Run',
        structure: '- 20m Z3 Pace',
        trainerroad_uid: 'tr-abc-123',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          external_id: 'tr-abc-123',
        })
      );
    });

    it('should handle API errors gracefully', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockRejectedValue(
        new Error('API request failed: 500')
      );

      await expect(
        tools.createWorkout({
          sport: 'running',
          scheduled_for: '2024-12-20',
          name: 'Failed Run',
          structure: '- 10m Z1 Pace',
        })
      ).rejects.toThrow('API request failed');
    });

    it('should return correct response structure', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 127,
        uid: 'uid-127',
        name: 'Structure Test',
        start_date_local: '2024-12-21',
        type: 'Run',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-21',
        name: 'Structure Test',
        structure: '- 15m Z2 Pace',
      });

      expect(result).toHaveProperty('id');
      expect(result).toHaveProperty('uid');
      expect(result).toHaveProperty('name');
      expect(result).toHaveProperty('scheduled_for');
      expect(result).toHaveProperty('intervals_icu_url');
    });
  });

  describe('createWorkout parse check', () => {
    const created = {
      id: 150,
      uid: 'uid-150',
      name: 'Run Intervals',
      start_date_local: '2024-12-16T00:00:00',
      type: 'Run',
      category: 'WORKOUT',
    };
    const input = {
      sport: 'running' as const,
      scheduled_for: '2024-12-16',
      name: 'Run Intervals',
      structure: 'Warmup\n- RPE4 10m\n\nMain Set 5x\n- 3m 4:15-4:30/km Pace\n- Easy 3m',
    };
    const parsed = {
      steps: [
        { text: 'RPE4', warmup: true, duration: 600 },
        {
          reps: 5,
          text: 'Main Set 5x',
          steps: [
            { pace: { start: 255, end: 270, units: 'secs/km' }, duration: 180 },
            { text: 'Easy', duration: 180 },
          ],
          duration: 1800,
        },
      ],
      duration: 2400,
      distance: 7200,
    };

    it("reports what Intervals.icu read from the create response", async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        ...created,
        moving_time: 2400,
        distance: 7200,
        icu_training_load: 52,
        workout_doc: parsed,
      });

      const result = await tools.createWorkout(input);

      expect(result.planned).toEqual({
        duration: '0:40:00',
        distance: '7.2 km',
        load: 52,
        steps_without_target: ['RPE4 0:10:00', 'Easy 0:03:00 (in "Main Set 5x")'],
      });
      expect(mockIntervalsClient.getEvent).not.toHaveBeenCalled();
      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
    });

    it("reads the workout back when the response has no workout_doc", async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue(created);
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({ ...created, moving_time: 2400, workout_doc: parsed });

      const result = await tools.createWorkout(input);

      expect(mockIntervalsClient.getEvent).toHaveBeenCalledWith(150);
      expect(result.planned?.duration).toBe('0:40:00');
    });

    it('removes the workout and fails when Intervals.icu read no steps', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        ...created,
        workout_doc: { description: 'Warmup RPE4 for ten minutes' },
      });
      mockGenerateWorkoutDoc.mockResolvedValueOnce('Warmup RPE4 for ten minutes');

      await expect(tools.createWorkout(input)).rejects.toThrow(
        /couldn't read any steps[\s\S]*removed from the calendar[\s\S]*Warmup RPE4 for ten minutes/
      );
      expect(mockIntervalsClient.deleteEvent).toHaveBeenCalledWith(150);
    });

    it('names the workout to delete when removing it fails', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({ ...created, workout_doc: null });
      vi.mocked(mockIntervalsClient.deleteEvent).mockRejectedValue(new Error('boom'));

      await expect(tools.createWorkout(input)).rejects.toThrow(/delete event 150 with delete_workout/);
    });

    it("keeps the workout when it can't be read back", async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue(created);
      vi.mocked(mockIntervalsClient.getEvent).mockRejectedValue(new Error('timeout'));

      const result = await tools.createWorkout(input);

      expect(result.id).toBe(150);
      expect(result.planned).toBeUndefined();
      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
    });

    it('summarizes swims from the FORM text, not from Intervals.icu', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({ ...created, type: 'Swim' });

      const result = await tools.createWorkout({
        ...input,
        sport: 'swimming',
        structure: 'Main Set (2 rounds)\n4 × 100 freestyle at strong effort on 15s rest\n100 choice',
      });

      expect(mockIntervalsClient.getEvent).not.toHaveBeenCalled();
      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
      expect(result.planned).toEqual({
        distance: '1000 m/yd',
        steps_without_target: ['100 choice (in "Main Set (2 rounds)")'],
      });
    });
  });

  describe('createWorkout (cycling)', () => {
    it('should create cycling workout with all required fields', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 200,
        uid: 'uid-200',
        name: 'Sweet Spot Intervals',
        start_date_local: '2024-12-16',
        type: 'Ride',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-16',
        name: 'Sweet Spot Intervals',
        structure: 'Warmup\n- 10m ramp 50-75% 90rpm\n\nMain Set 3x\n- 15m 88-92% 85rpm\n- 5m 55% 90rpm\n\nCooldown\n- 10m ramp 55-40% 85rpm',
      });

      expect(result.id).toBe(200);
      expect(result.uid).toBe('uid-200');
      expect(result.name).toBe('Sweet Spot Intervals');
      expect(result.intervals_icu_url).toContain('2024-12-16');
    });

    it('should create cycling workout with optional description', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 201,
        uid: 'uid-201',
        name: 'VO2 Max Workout',
        start_date_local: '2024-12-17',
        type: 'Ride',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-17',
        name: 'VO2 Max Workout',
        description: 'High intensity intervals for VO2 max development',
        structure: 'Main Set 5x\n- 3m 120% 100rpm\n- 2m 50% 85rpm',
      });

      expect(result.id).toBe(201);

      // Verify createEvent was called with correct parameters
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'VO2 Max Workout',
          type: 'Ride',
          category: 'WORKOUT',
          tags: ['domestique'],
        })
      );
    });

    it('should put description before structure in the stored body', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 202,
        uid: 'uid-202',
        name: 'Ordered Ride',
        start_date_local: '2024-12-22',
        type: 'Ride',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-22',
        name: 'Ordered Ride',
        description: 'Notes about the workout',
        structure: 'Warmup\n- 10m 75% 90rpm',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          description: 'Notes about the workout\n\nWarmup\n- 10m 75% 90rpm',
        })
      );
    });

    it('should add midnight time when only date is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 203,
        uid: 'uid-203',
        name: 'Date Only Ride',
        start_date_local: '2024-12-23T00:00:00',
        type: 'Ride',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-23',
        name: 'Date Only Ride',
        structure: '- 60m 75% 90rpm',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-23T00:00:00',
        })
      );
    });

    it('should preserve time when full datetime is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 204,
        uid: 'uid-204',
        name: 'Datetime Ride',
        start_date_local: '2024-12-24T14:30:00',
        type: 'Ride',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-24T14:30:00',
        name: 'Datetime Ride',
        structure: '- 60m 75% 90rpm',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-24T14:30:00',
        })
      );
    });

    it('should include domestique tag automatically', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 205,
        uid: 'uid-205',
        name: 'Tagged Ride',
        start_date_local: '2024-12-18',
        type: 'Ride',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-18',
        name: 'Tagged Ride',
        structure: '- 90m 65-75% 85-95rpm',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: ['domestique'],
        })
      );
    });

    it('should use Ride as the workout type', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 206,
        uid: 'uid-206',
        name: 'Ride Type Test',
        start_date_local: '2024-12-19',
        type: 'Ride',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-19',
        name: 'Ride Type Test',
        structure: '- 30m 100% 90rpm',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'Ride',
        })
      );
    });

    it('should not include external_id (unlike run workouts)', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 207,
        uid: 'uid-207',
        name: 'No External ID',
        start_date_local: '2024-12-20',
        type: 'Ride',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-20',
        name: 'No External ID',
        structure: '- 45m 80% 90rpm',
      });

      const callArgs = vi.mocked(mockIntervalsClient.createEvent).mock.calls[0][0];
      expect(callArgs.external_id).toBeUndefined();
    });

    it('should handle API errors gracefully', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockRejectedValue(
        new Error('API request failed: 500')
      );

      await expect(
        tools.createWorkout({
          sport: 'cycling',
          scheduled_for: '2024-12-20',
          name: 'Failed Ride',
          structure: '- 10m 50% 90rpm',
        })
      ).rejects.toThrow('API request failed');
    });

    it('should return correct response structure', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 208,
        uid: 'uid-208',
        name: 'Structure Test',
        start_date_local: '2024-12-21',
        type: 'Ride',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-21',
        name: 'Structure Test',
        structure: '- 15m 88% 85rpm',
      });

      expect(result).toHaveProperty('id');
      expect(result).toHaveProperty('uid');
      expect(result).toHaveProperty('name');
      expect(result).toHaveProperty('scheduled_for');
      expect(result).toHaveProperty('intervals_icu_url');
    });
  });

  describe('createWorkout (swimming)', () => {
    it('should create swimming workout with all required fields', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 300,
        uid: 'uid-300',
        name: 'Threshold 10x100',
        start_date_local: '2024-12-16',
        type: 'Swim',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-16',
        name: 'Threshold 10x100',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      expect(result.id).toBe(300);
      expect(result.uid).toBe('uid-300');
      expect(result.name).toBe('Threshold 10x100');
      expect(result.intervals_icu_url).toContain('2024-12-16');
    });

    it('refuses a description, so the event holds only FORM text', async () => {
      await expect(
        tools.createWorkout({
          sport: 'swimming',
          scheduled_for: '2024-12-17',
          name: 'Endurance Swim',
          description: 'Focus on long steady sets',
          structure: 'Main Set\n1000 freestyle at easy effort',
        })
      ).rejects.toThrow(/don't take a `description`/);
      expect(mockGenerateWorkoutDoc).not.toHaveBeenCalled();
      expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
    });

    it("saves nothing when FORM couldn't import the converted text", async () => {
      mockGenerateWorkoutDoc.mockResolvedValueOnce('Main Set\n20 min easy');

      await expect(
        tools.createWorkout({
          sport: 'swimming',
          scheduled_for: '2024-12-17',
          name: 'Timed Swim',
          structure: 'swim easy for 20 minutes',
        })
      ).rejects.toThrow(/can't be imported into FORM[\s\S]*20 min easy/);
      expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
    });

    it('should add midnight time when only date is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 303,
        uid: 'uid-303',
        name: 'Date Only Swim',
        start_date_local: '2024-12-23T00:00:00',
        type: 'Swim',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-23',
        name: 'Date Only Swim',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-23T00:00:00',
        })
      );
    });

    it('should preserve time when full datetime is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 304,
        uid: 'uid-304',
        name: 'Datetime Swim',
        start_date_local: '2024-12-24T06:00:00',
        type: 'Swim',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-24T06:00:00',
        name: 'Datetime Swim',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date_local: '2024-12-24T06:00:00',
        })
      );
    });

    it('should include domestique tag automatically', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 305,
        uid: 'uid-305',
        name: 'Tagged Swim',
        start_date_local: '2024-12-18',
        type: 'Swim',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-18',
        name: 'Tagged Swim',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: ['domestique'],
        })
      );
    });

    it('should use Swim as the workout type', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 306,
        uid: 'uid-306',
        name: 'Swim Type Test',
        start_date_local: '2024-12-19',
        type: 'Swim',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-19',
        name: 'Swim Type Test',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'Swim',
        })
      );
    });

    it('should not include external_id', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 307,
        uid: 'uid-307',
        name: 'No External ID',
        start_date_local: '2024-12-20',
        type: 'Swim',
        category: 'WORKOUT',
      });

      await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-20',
        name: 'No External ID',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      const callArgs = vi.mocked(mockIntervalsClient.createEvent).mock.calls[0][0];
      expect(callArgs.external_id).toBeUndefined();
    });

    it('should handle API errors gracefully', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockRejectedValue(
        new Error('API request failed: 500')
      );

      await expect(
        tools.createWorkout({
          sport: 'swimming',
          scheduled_for: '2024-12-20',
          name: 'Failed Swim',
          structure: 'Main Set\n1000 freestyle at easy effort',
        })
      ).rejects.toThrow('API request failed');
    });

    it('should return correct response structure', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 308,
        uid: 'uid-308',
        name: 'Structure Test',
        start_date_local: '2024-12-21',
        type: 'Swim',
        category: 'WORKOUT',
      });

      const result = await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-21',
        name: 'Structure Test',
        structure: 'Main Set\n1000 freestyle at easy effort',
      });

      expect(result).toHaveProperty('id');
      expect(result).toHaveProperty('uid');
      expect(result).toHaveProperty('name');
      expect(result).toHaveProperty('scheduled_for');
      expect(result).toHaveProperty('intervals_icu_url');
    });
  });

  describe('createWorkout (structure conversion)', () => {
    it('calls generateWorkoutDoc with the right sport for cycling', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 400, uid: 'uid-400', name: 'Sweet Spot', start_date_local: '2024-12-16',
        type: 'Ride', category: 'WORKOUT',
      });
      mockGenerateWorkoutDoc.mockResolvedValueOnce('Warmup\n- 10m 65%');

      const result = await tools.createWorkout({
        sport: 'cycling',
        scheduled_for: '2024-12-16',
        name: 'Sweet Spot',
        structure: '10 min warmup at 65% FTP',
      });

      expect(mockGenerateWorkoutDoc).toHaveBeenCalledWith({
        sport: 'cycling',
        structure: '10 min warmup at 65% FTP',
      });
      expect(result.workout_doc).toBe('Warmup\n- 10m 65%');
    });

    it('calls generateWorkoutDoc with the right sport for running', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 401, uid: 'uid-401', name: 'Tempo', start_date_local: '2024-12-16',
        type: 'Run', category: 'WORKOUT',
      });
      mockGenerateWorkoutDoc.mockResolvedValueOnce('Main Set\n- 20m 4:30/km Pace');

      const result = await tools.createWorkout({
        sport: 'running',
        scheduled_for: '2024-12-16',
        name: 'Tempo',
        structure: '20 minutes at 4:30/km',
      });

      expect(mockGenerateWorkoutDoc).toHaveBeenCalledWith({
        sport: 'running',
        structure: '20 minutes at 4:30/km',
      });
      expect(result.workout_doc).toBe('Main Set\n- 20m 4:30/km Pace');
    });

    it('calls generateWorkoutDoc for swimming and stores only its text', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 402, uid: 'uid-402', name: 'Threshold Set', start_date_local: '2024-12-16',
        type: 'Swim', category: 'WORKOUT',
      });
      const form = 'Main Set\n10 × 100 freestyle at strong effort on 1:45';
      mockGenerateWorkoutDoc.mockResolvedValueOnce(form);

      const result = await tools.createWorkout({
        sport: 'swimming',
        scheduled_for: '2024-12-16',
        name: 'Threshold Set',
        structure: '10x100m free, strong, on 1:45',
      });

      expect(mockGenerateWorkoutDoc).toHaveBeenCalledWith({
        sport: 'swimming',
        structure: '10x100m free, strong, on 1:45',
      });
      expect(result.workout_doc).toBe(form);
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ description: form })
      );
    });

    describe('naming', () => {
      const input = {
        sport: 'running' as const,
        scheduled_for: '2024-12-16',
        description: 'Raise threshold',
        structure: '5x3 min at threshold',
      };

      beforeEach(() => {
        mockGenerateWorkoutName.mockClear();
        vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
          id: 403, uid: 'uid-403', name: 'n', start_date_local: '2024-12-16', type: 'Run', category: 'WORKOUT',
        });
      });

      it.each([undefined, '  '])('names the workout when the name is %j', async (name) => {
        await tools.createWorkout({ ...input, name });

        expect(mockGenerateWorkoutName).toHaveBeenCalledWith({
          sport: 'running',
          structure: '5x3 min at threshold',
          description: 'Raise threshold',
        });
        expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Generated Name' }));
      });

      it('keeps a given name', async () => {
        await tools.createWorkout({ ...input, name: 'Birthday Run' });

        expect(mockGenerateWorkoutName).not.toHaveBeenCalled();
        expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Birthday Run' }));
      });

      it('needs the TrainerRoad name for a mirrored run', async () => {
        await expect(tools.createWorkout({ ...input, trainerroad_uid: 'tr-1' })).rejects.toThrow(/TrainerRoad workout name verbatim/);

        expect(mockGenerateWorkoutName).not.toHaveBeenCalled();
        expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
      });

      it("saves nothing when the workout can't be named", async () => {
        mockGenerateWorkoutName.mockRejectedValueOnce(new Error('Pass a `name`'));

        await expect(tools.createWorkout(input)).rejects.toThrow('Pass a `name`');
        expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
      });
    });

    it('throws when structure is empty', async () => {
      await expect(
        tools.createWorkout({
          sport: 'cycling',
          scheduled_for: '2024-12-16',
          name: 'Empty',
          structure: '   ',
        })
      ).rejects.toThrow(/`structure` is required/);
      expect(mockGenerateWorkoutDoc).not.toHaveBeenCalled();
      expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
    });
  });

  describe('deleteWorkout', () => {
    it('should delete workout with domestique tag successfully', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 123,
        uid: 'uid-123',
        name: 'Test Run',
        start_date_local: '2024-12-16',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });
      vi.mocked(mockIntervalsClient.deleteEvent).mockResolvedValue(undefined);

      const result = await tools.deleteWorkout('123');

      expect(result.deleted).toBe(true);
      expect(result.message).toContain('Test Run');
      expect(mockIntervalsClient.deleteEvent).toHaveBeenCalledWith('123');
    });

    it('deletes a workout Domestique did not create', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 124,
        uid: 'uid-124',
        name: 'User Created Run',
        start_date_local: '2024-12-17',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['manual'],
      });

      const result = await tools.deleteWorkout('124');

      expect(result.deleted).toBe(true);
      expect(mockIntervalsClient.deleteEvent).toHaveBeenCalledWith('124');
    });

    it('refuses to delete a calendar entry with the workout tool', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 125,
        uid: 'uid-125',
        name: 'Sick',
        start_date_local: '2024-12-18',
        type: 'Note',
        category: 'SICK',
      });

      await expect(tools.deleteWorkout('125')).rejects.toThrow('not a planned workout');
      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
    });

    it('should handle non-existent event (404)', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockRejectedValue(
        new Error('API request failed: 404')
      );

      await expect(tools.deleteWorkout('999')).rejects.toThrow('API request failed');
    });

    it('should return correct response structure', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 126,
        uid: 'uid-126',
        name: 'Deleted Run',
        start_date_local: '2024-12-19',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });
      vi.mocked(mockIntervalsClient.deleteEvent).mockResolvedValue(undefined);

      const result = await tools.deleteWorkout('126');

      expect(result).toHaveProperty('deleted');
      expect(result).toHaveProperty('message');
      expect(typeof result.deleted).toBe('boolean');
      expect(typeof result.message).toBe('string');
    });
  });

  describe('syncTRRuns', () => {
    const trRuns: PlannedWorkout[] = [
      {
        id: 'tr-1',
        scheduled_for: '2024-12-16T09:00:00Z',
        name: 'Easy Run',
        sport: 'Running',
        source: 'trainerroad',
        description: '30min Easy RPE4',
        expected_tss: 30,
        expected_duration: '30m',
      },
      {
        id: 'tr-2',
        scheduled_for: '2024-12-18T09:00:00Z',
        name: 'Interval Run',
        sport: 'Running',
        source: 'trainerroad',
        description: '5x3min Hard',
        expected_tss: 65,
        expected_duration: '45m',
      },
    ];

    it('defaults newest to exactly 30 days after oldest', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([]);

      await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(mockTrainerRoadClient.getPlannedWorkouts).toHaveBeenCalledWith('2024-12-15', '2025-01-14', 'UTC');
    });

    it('should identify TR runs without matching ICU workout', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.tr_runs_found).toBe(2);
      expect(result.runs_to_sync).toHaveLength(2);
      expect(result.runs_to_sync[0].tr_uid).toBe('tr-1');
      expect(result.runs_to_sync[1].tr_uid).toBe('tr-2');
    });

    it('should not include already synced runs', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 100,
          uid: 'uid-100',
          name: 'Easy Run',
          external_id: 'tr-1', // Already synced
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
          description: '30min Easy RPE4',
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_sync).toHaveLength(1);
      expect(result.runs_to_sync[0].tr_uid).toBe('tr-2');
    });

    it('should identify orphaned Domestique workouts', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([trRuns[0]]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 100,
          uid: 'uid-100',
          name: 'Easy Run',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
          description: '30min Easy RPE4',
        },
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 101,
          uid: 'uid-101',
          name: 'Deleted TR Run',
          external_id: 'tr-deleted', // TR workout no longer exists
          tags: ['domestique'],
          start_date_local: '2024-12-17T09:00:00',
        },
      ]);
      vi.mocked(mockIntervalsClient.deleteEvent).mockResolvedValue(undefined);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.orphans_deleted).toBe(1);
      expect(result.deleted).toHaveLength(1);
      expect(result.deleted[0].reason).toContain('no longer exists');
    });

    it('should return correct counts', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 100,
          uid: 'uid-100',
          name: 'Easy Run', // Match name to avoid change detection
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
          description: '30min Easy RPE4',
        },
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 101,
          uid: 'uid-101',
          name: 'Orphan',
          external_id: 'tr-gone',
          tags: ['domestique'],
          start_date_local: '2024-12-19T09:00:00',
        },
      ]);
      vi.mocked(mockIntervalsClient.deleteEvent).mockResolvedValue(undefined);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.tr_runs_found).toBe(2);
      expect(result.runs_to_sync).toHaveLength(1); // tr-2 not synced
      expect(result.orphans_deleted).toBe(1);
    });

    it('keeps the copy of a run TrainerRoad moved out of the range', async () => {
      // tr-1 moved from Dec 16 to Jan 20, past the default 30-day window.
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([trRuns[1]]);
      vi.mocked(mockTrainerRoadClient.getEventIds).mockResolvedValue(new Set(['tr-1', 'tr-2']));
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        { id: 100, uid: 'uid-100', category: 'WORKOUT', type: 'Run', name: 'Easy Run', external_id: 'tr-1', tags: ['domestique'], start_date_local: '2024-12-16T09:00:00' },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
      expect(result.orphans_deleted).toBe(0);
    });

    it('finds the old copy of a run TrainerRoad moved into the range, instead of creating a second', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([trRuns[0]]);
      // Its copy is still on its old date, two months out.
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        { id: 100, uid: 'uid-100', category: 'WORKOUT', type: 'Run', name: 'Easy Run', external_id: 'tr-1', tags: ['domestique'], start_date_local: '2025-02-14T09:00:00' },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      const [, from, to] = vi.mocked(mockIntervalsClient.getEventsByTag).mock.calls[0];
      expect(from < '2024-12-15' && to > '2025-01-14').toBe(true);
      expect(result.runs_to_sync).toEqual([]);
      expect(result.runs_to_update).toEqual([expect.objectContaining({ tr_uid: 'tr-1', icu_event_id: '100', changes: ['date'] })]);
    });

    it('never deletes a tagged event that is not a synced run', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([trRuns[0]]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        // Another app's ride that picked up the tag, and a note.
        { id: 200, uid: 'uid-200', category: 'WORKOUT', type: 'Ride', name: 'Zwift ride', external_id: 'zwift-9', tags: ['domestique'], start_date_local: '2024-12-17T09:00:00' },
        { id: 201, uid: 'uid-201', category: 'NOTE', type: 'Note', name: 'Travel', external_id: 'x', tags: ['domestique'], start_date_local: '2024-12-17T00:00:00' },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
      expect(result.orphans_deleted).toBe(0);
    });

    it('should handle missing TrainerRoad config', async () => {
      const toolsWithoutTr = new PlanningTools(mockIntervalsClient, null);

      const result = await toolsWithoutTr.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.errors).toContain('TrainerRoad is not configured');
      expect(result.tr_runs_found).toBe(0);
    });

    it('should handle API errors gracefully', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockRejectedValue(
        new Error('Network error')
      );

      await expect(tools.syncTRRuns({ oldest: '2024-12-15' })).rejects.toThrow('Network error');
    });

    it('should use correct date range defaults', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([]);

      await tools.syncTRRuns({});

      // Should default to today + 30 days (Dec 15 + 30 = Jan 14)
      // Note: date-fns addDays may vary slightly, so we just verify the start date
      // and that an end date ~30 days later is passed
      expect(mockTrainerRoadClient.getPlannedWorkouts).toHaveBeenCalledWith(
        '2024-12-15',
        expect.stringMatching(/^2025-01-1[34]$/), // Jan 13 or 14
        'UTC'
      );
    });

    it('should return runs_to_sync with expected structure', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([trRuns[0]]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_sync[0]).toHaveProperty('tr_uid');
      expect(result.runs_to_sync[0]).toHaveProperty('tr_name');
      expect(result.runs_to_sync[0]).toHaveProperty('scheduled_for');
      expect(result.runs_to_sync[0].tr_uid).toBe('tr-1');
      expect(result.runs_to_sync[0].tr_name).toBe('Easy Run');
    });

    it('should include TR workout description in runs_to_sync', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([trRuns[0]]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_sync[0].tr_description).toBe('30min Easy RPE4');
    });

    it('keeps synced runs when TrainerRoad returns no workouts at all', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          id: 101,
          uid: 'uid-101',
          category: 'WORKOUT',
          type: 'Run',
          name: 'Easy Run',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
      expect(result.orphans_deleted).toBe(0);
      expect(result.errors[0]).toContain("TrainerRoad's calendar came back empty");
    });

    it('should handle errors during orphan deletion', async () => {
      // A ride keeps the feed from looking empty.
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue([{ ...trRuns[0], id: 'tr-ride', sport: 'Cycling' }]);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 101,
          uid: 'uid-101',
          name: 'Failed Delete',
          external_id: 'tr-fail',
          tags: ['domestique'],
          start_date_local: '2024-12-17T09:00:00',
        },
      ]);
      vi.mocked(mockIntervalsClient.deleteEvent).mockRejectedValue(new Error('Delete failed'));

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain('Failed to delete orphan');
      expect(result.orphans_deleted).toBe(0);
    });

    describe('with Stride connected', () => {
      const stride = { getPlannedWorkouts: vi.fn() };
      const strideCopy: PlannedWorkout = {
        id: 'act_2',
        scheduled_for: '2024-12-18T08:00:00Z',
        name: 'Interval Run 45min — 5x3min @ 5k pace',
        sport: 'Running',
        source: 'stride',
      };

      beforeEach(() => {
        tools = new PlanningTools(mockIntervalsClient, mockTrainerRoadClient, stride as never);
        vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trRuns);
        vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([]);
      });

      it("doesn't offer to create a run that's already a Stride session", async () => {
        stride.getPlannedWorkouts.mockResolvedValue([strideCopy]);

        const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

        expect(result.runs_to_sync.map((r) => r.tr_uid)).toEqual(['tr-1']);
        expect(result.runs_in_stride).toEqual([
          { tr_uid: 'tr-2', tr_name: 'Interval Run', scheduled_for: '2024-12-18T09:00:00Z', stride_id: 'act_2', stride_name: strideCopy.name },
        ]);
      });

      it('points out a run that is in Intervals.icu as well, without deleting it', async () => {
        stride.getPlannedWorkouts.mockResolvedValue([strideCopy]);
        vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
          { id: 200, uid: 'u', name: 'Old name', start_date_local: '2024-12-18T00:00:00', type: 'Run', category: 'WORKOUT', external_id: 'tr-2' },
        ]);

        const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

        expect(result.runs_in_stride).toMatchObject([{ tr_uid: 'tr-2', icu_event_id: '200' }]);
        expect(result.runs_to_update).toEqual([]);
        expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
      });

      it("warns that runs may already be in Stride when it can't be read", async () => {
        stride.getPlannedWorkouts.mockRejectedValue(new Error('down'));

        const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

        expect(result.runs_to_sync).toHaveLength(2);
        expect(result.errors[0]).toContain("Stride couldn't be read");
      });
    });
  });

  describe('enhanced deduplication', () => {
    it('should deduplicate by external_id match', async () => {
      const trWorkouts: PlannedWorkout[] = [
        {
          id: 'tr-123',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'TR Run',
          source: 'trainerroad',
        },
      ];

      const icuWorkouts: PlannedWorkout[] = [
        {
          id: 'icu-456',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'Different Name', // Different name but same external_id
          external_id: 'tr-123',
          source: 'intervals.icu',
        },
      ];

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      // Should only have 1 workout (deduplicated by external_id)
      expect(result.workouts).toHaveLength(1);
      expect(result.workouts[0].source).toBe('trainerroad');
    });

    it('should match TR id to ICU external_id', async () => {
      const trWorkouts: PlannedWorkout[] = [
        {
          id: 'tr-abc',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'Original Name',
          source: 'trainerroad',
        },
      ];

      const icuWorkouts: PlannedWorkout[] = [
        {
          id: 'icu-xyz',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'ICU Name',
          external_id: 'tr-abc', // Matches TR id
          source: 'intervals.icu',
        },
      ];

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts).toHaveLength(1);
    });

    it('should still fallback to name matching when no external_id', async () => {
      const trWorkouts: PlannedWorkout[] = [
        {
          id: 'tr-1',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'Sweet Spot Base',
          source: 'trainerroad',
        },
      ];

      const icuWorkouts: PlannedWorkout[] = [
        {
          id: 'icu-1',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'sweet spot base', // Same name, different case
          source: 'intervals.icu',
        },
      ];

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trWorkouts);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue(icuWorkouts);

      const result = await tools.getUpcomingActivities({ oldest: '2024-12-15' });

      expect(result.workouts).toHaveLength(1);
    });
  });

  // Note: Proactive hints are now generated at the tool wrapper level (withToolResponse)
  // and added to _hints in the structuredContent, not in the raw tool response.
  // Tests for hints are in tests/utils/hints/*.test.ts

  describe('change detection in syncTRRuns', () => {
    const baseTrRuns: PlannedWorkout[] = [
      {
        id: 'tr-1',
        scheduled_for: '2024-12-16T09:00:00Z',
        name: 'Easy Run',
        sport: 'Running',
        source: 'trainerroad',
        description: '30min Easy RPE4',
        expected_tss: 30,
        expected_duration: '30m',
      },
    ];

    it('should detect name change', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 100,
          uid: 'uid-100',
          name: 'Old Name', // Different from TR name
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
          description: '30min Easy RPE4',
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_update).toHaveLength(1);
      expect(result.runs_to_update[0].changes).toContain('name');
      expect(result.runs_to_update[0].icu_event_id).toBe('100');
      expect(result.runs_to_update[0].icu_name).toBe('Old Name');
    });

    it('should detect date change', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 101,
          uid: 'uid-101',
          name: 'Easy Run',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-17T09:00:00', // Different date
          description: '30min Easy RPE4',
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_update).toHaveLength(1);
      expect(result.runs_to_update[0].changes).toContain('date');
    });

    it("doesn't flag a run whose synced copy words the description differently", async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 102,
          uid: 'uid-102',
          name: 'Easy Run',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
          description: 'Completely different description', // The model's own wording
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_update).toEqual([]);
    });

    it('should not flag as changed when TR description is contained in ICU', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 103,
          uid: 'uid-103',
          name: 'Easy Run',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
          // ICU has TR description + workout_doc appended
          description: '30min Easy RPE4\n\nWarmup\n- 10m Z2 Pace',
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      // No changes should be detected
      expect(result.runs_to_update).toHaveLength(0);
      expect(result.runs_to_sync).toHaveLength(0);
    });

    it('should detect multiple changes at once', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 104,
          uid: 'uid-104',
          name: 'Old Name',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-20T09:00:00', // Different date
          description: 'Old description', // Different description
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_update).toHaveLength(1);
      expect(result.runs_to_update[0].changes).toEqual(['name', 'date']);
    });

    it('should not flag unchanged workouts', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 105,
          uid: 'uid-105',
          name: 'Easy Run', // Same name
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00', // Same date
          description: '30min Easy RPE4', // Same description
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_update).toHaveLength(0);
      expect(result.runs_to_sync).toHaveLength(0);
    });

    it('should handle mixed scenario (create + update + delete)', async () => {
      const trRuns: PlannedWorkout[] = [
        {
          id: 'tr-new',
          scheduled_for: '2024-12-16T09:00:00Z',
          name: 'New Run',
          sport: 'Running',
          source: 'trainerroad',
        },
        {
          id: 'tr-changed',
          scheduled_for: '2024-12-18T09:00:00Z',
          name: 'Updated Run Name',
          sport: 'Running',
          source: 'trainerroad',
        },
      ];

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        // Matches tr-changed but with old name
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 200,
          uid: 'uid-200',
          name: 'Old Run Name',
          external_id: 'tr-changed',
          tags: ['domestique'],
          start_date_local: '2024-12-18T09:00:00',
        },
        // Orphan - TR workout no longer exists
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 201,
          uid: 'uid-201',
          name: 'Orphan Run',
          external_id: 'tr-orphan',
          tags: ['domestique'],
          start_date_local: '2024-12-19T09:00:00',
        },
      ]);
      vi.mocked(mockIntervalsClient.deleteEvent).mockResolvedValue(undefined);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      // tr-new should be in runs_to_sync (new)
      expect(result.runs_to_sync).toHaveLength(1);
      expect(result.runs_to_sync[0].tr_uid).toBe('tr-new');

      // tr-changed should be in runs_to_update (changed name)
      expect(result.runs_to_update).toHaveLength(1);
      expect(result.runs_to_update[0].tr_uid).toBe('tr-changed');
      expect(result.runs_to_update[0].changes).toContain('name');

      // tr-orphan should be deleted
      expect(result.orphans_deleted).toBe(1);
      expect(result.deleted[0].name).toBe('Orphan Run');
    });

    it('should return runs_to_update with correct structure', async () => {
      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(baseTrRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 300,
          uid: 'uid-300',
          name: 'Old Name',
          external_id: 'tr-1',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00',
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      expect(result.runs_to_update[0]).toHaveProperty('tr_uid');
      expect(result.runs_to_update[0]).toHaveProperty('tr_name');
      expect(result.runs_to_update[0]).toHaveProperty('scheduled_for');
      expect(result.runs_to_update[0]).toHaveProperty('icu_event_id');
      expect(result.runs_to_update[0]).toHaveProperty('icu_name');
      expect(result.runs_to_update[0]).toHaveProperty('changes');
      expect(result.runs_to_update[0].tr_description).toBe('30min Easy RPE4');
      expect(result.runs_to_update[0].expected_tss).toBe(30);
      expect(result.runs_to_update[0].expected_duration).toBe('30m');
    });

    it('should compare only date portion ignoring time', async () => {
      const trRuns: PlannedWorkout[] = [
        {
          id: 'tr-time-test',
          scheduled_for: '2024-12-16T14:30:00Z', // Different time
          name: 'Time Test Run',
          sport: 'Running',
          source: 'trainerroad',
        },
      ];

      vi.mocked(mockTrainerRoadClient.getPlannedWorkouts).mockResolvedValue(trRuns);
      vi.mocked(mockIntervalsClient.getEventsByTag).mockResolvedValue([
        {
          category: 'WORKOUT',
          type: 'Run',
          id: 400,
          uid: 'uid-400',
          name: 'Time Test Run',
          external_id: 'tr-time-test',
          tags: ['domestique'],
          start_date_local: '2024-12-16T09:00:00', // Same date, different time
        },
      ]);

      const result = await tools.syncTRRuns({ oldest: '2024-12-15' });

      // Should not detect a change since only the time is different
      expect(result.runs_to_update).toHaveLength(0);
    });
  });
});
