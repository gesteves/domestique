import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { getViewData } from '../../src/utils/response-builder.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/trainerroad.js');

// Identity-passthrough mock so the recovery-logic tests (which were written
// against the now-removed `workout_doc` input) keep working unchanged when the
// input field is renamed to `structure`.
const mockGenerateWorkoutDoc = vi.fn(
  async ({ structure }: { sport: 'cycling' | 'running' | 'swimming'; structure: string }) => structure
);
const mockGenerateWorkoutName = vi.fn(async (..._args: unknown[]) => 'Generated Name');
vi.mock('../../src/utils/workout-generator.js', () => ({
  generateWorkoutDoc: (...args: Parameters<typeof mockGenerateWorkoutDoc>) =>
    mockGenerateWorkoutDoc(...args),
  generateWorkoutName: (...args: unknown[]) => mockGenerateWorkoutName(...args),
}));

describe('PlanningTools updateWorkout', () => {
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

    tools = new PlanningTools(mockIntervalsClient, mockTrainerRoadClient);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('updateWorkout', () => {
    const existing = {
      id: 321,
      uid: 'uid-321',
      name: 'Tempo Run',
      start_date_local: '2024-12-20T00:00:00',
      type: 'Run',
      category: 'WORKOUT',
      tags: ['domestique', 'tempo'],
    };

    it('keeps the existing date when only start_time changes', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, start_date_local: '2024-12-20T06:30:00' });

      const result = await tools.updateWorkout({ event_id: '321', start_time: '06:30' });

      expect(result.updated_fields).toEqual(['start_time']);
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '321',
        expect.objectContaining({ start_date_local: '2024-12-20T06:30:00' })
      );
    });

    it('sets indoor and carbs_per_hour', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(existing);

      const result = await tools.updateWorkout({ event_id: '321', indoor: true, carbs_per_hour: 80.4 });

      expect(result.updated_fields).toEqual(['indoor', 'carbs_per_hour']);
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '321',
        expect.objectContaining({ indoor: true, carbs_per_hour: 80 })
      );
    });

    it('adds and removes tags but never removes the domestique tag', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(existing);

      const result = await tools.updateWorkout({
        event_id: '321',
        add_tags: ['Treadmill', 'domestique'],
        remove_tags: ['TEMPO', 'domestique'],
      });

      expect(result.updated_fields).toEqual(['tags']);
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '321',
        expect.objectContaining({ tags: ['domestique', 'Treadmill'] })
      );
    });

    it('lists every updatable field when nothing is given', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);

      await expect(tools.updateWorkout({ event_id: '321' })).rejects.toThrow(
        /start_time, type, indoor, carbs_per_hour, add_tags, remove_tags/
      );
    });

    describe('renaming a run mirrored from TrainerRoad', () => {
      const mirror = { ...existing, external_id: 'tr-1' };

      beforeEach(() => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(mirror);
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(mirror);
        vi.mocked(mockTrainerRoadClient.getWorkoutName).mockResolvedValue('Tempo Run 40');
      });

      it('refuses any other name, and changes nothing', async () => {
        await expect(tools.updateWorkout({ event_id: '321', name: 'Threshold Run', indoor: true })).rejects.toThrow(
          /has to stay "Tempo Run 40"/
        );

        expect(mockTrainerRoadClient.getWorkoutName).toHaveBeenCalledWith('tr-1');
        expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
      });

      it("accepts TrainerRoad's new name, so the sync can pass it on", async () => {
        await tools.updateWorkout({ event_id: '321', name: 'Tempo Run 40' });

        expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('321', expect.objectContaining({ name: 'Tempo Run 40' }));
      });

      it('accepts any name once the run is gone from TrainerRoad', async () => {
        vi.mocked(mockTrainerRoadClient.getWorkoutName).mockResolvedValue(undefined);

        await tools.updateWorkout({ event_id: '321', name: 'Threshold Run' });

        expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('321', expect.objectContaining({ name: 'Threshold Run' }));
      });

      it("doesn't read TrainerRoad for its other fields, or for a workout that isn't a mirror", async () => {
        await tools.updateWorkout({ event_id: '321', name: 'Tempo Run', indoor: true });
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({ ...mirror, tags: [] });
        await tools.updateWorkout({ event_id: '321', name: 'Threshold Run' });

        expect(mockTrainerRoadClient.getWorkoutName).not.toHaveBeenCalled();
        expect(mockIntervalsClient.updateEvent).toHaveBeenCalledTimes(2);
      });
    });

    it('should update workout name', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 123,
        uid: 'uid-123',
        name: 'Original Name',
        start_date_local: '2024-12-16T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 123,
        uid: 'uid-123',
        name: 'Updated Name',
        start_date_local: '2024-12-16T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '123',
        name: 'Updated Name',
      });

      expect(result.name).toBe('Updated Name');
      expect(result.updated_fields).toContain('name');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '123',
        expect.objectContaining({
          name: 'Updated Name',
          tags: ['domestique'],
        })
      );
    });

    it('should update workout description', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 124,
        uid: 'uid-124',
        name: 'Test Run',
        start_date_local: '2024-12-17T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 124,
        uid: 'uid-124',
        name: 'Test Run',
        start_date_local: '2024-12-17T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '124',
        description: 'New workout notes',
      });

      expect(result.updated_fields).toContain('description');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '124',
        expect.objectContaining({
          description: 'New workout notes',
          tags: ['domestique'],
        })
      );
    });

    // What Intervals.icu returns once it has read the new structure's steps.
    const parsed = { steps: [{ duration: 600, pace: { units: 'pace_zone', value: 2 } }], duration: 600 };

    it('should update structure', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 125,
        uid: 'uid-125',
        name: 'Interval Run',
        start_date_local: '2024-12-18T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        workout_doc: parsed,
        id: 125,
        uid: 'uid-125',
        name: 'Interval Run',
        start_date_local: '2024-12-18T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '125',
        structure: 'Warmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
      });

      expect(result.updated_fields).toContain('structure');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '125',
        expect.objectContaining({
          description: 'Warmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
          tags: ['domestique'],
        })
      );
    });

    it('should combine description and structure', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 126,
        uid: 'uid-126',
        name: 'Combined Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        workout_doc: parsed,
        id: 126,
        uid: 'uid-126',
        name: 'Combined Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '126',
        description: 'RPE based intervals',
        structure: 'Main Set 3x\n- 5m Z3 Pace',
      });

      expect(result.updated_fields).toContain('description');
      expect(result.updated_fields).toContain('structure');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '126',
        expect.objectContaining({
          description: 'RPE based intervals\n\nMain Set 3x\n- 5m Z3 Pace',
        })
      );
    });

    it('preserves existing workout_doc when only description is updated', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 140,
        uid: 'uid-140',
        name: 'Preserve Doc Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        description: 'Old description\n\nWarmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
        workout_doc: { description: 'Old description' },
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 140,
        uid: 'uid-140',
        name: 'Preserve Doc Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      await tools.updateWorkout({
        event_id: '140',
        description: 'New description',
      });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '140',
        expect.objectContaining({
          description: 'New description\n\nWarmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
        })
      );
    });

    it('preserves multi-paragraph description when only structure is updated', async () => {
      // The prose half of an existing description can itself contain blank
      // lines, so a naive `split on first \n\n` would corrupt it. Using
      // workout_doc.description as the boundary handles this correctly.
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 141,
        uid: 'uid-141',
        name: 'Preserve Description Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        description: 'First paragraph.\n\nSecond paragraph with details.\n\nWarmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
        workout_doc: { description: 'First paragraph.\n\nSecond paragraph with details.' },
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        workout_doc: parsed,
        id: 141,
        uid: 'uid-141',
        name: 'Preserve Description Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      await tools.updateWorkout({
        event_id: '141',
        structure: 'Cooldown\n- 5m Z1 Pace',
      });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '141',
        expect.objectContaining({
          description: 'First paragraph.\n\nSecond paragraph with details.\n\nCooldown\n- 5m Z1 Pace',
        })
      );
    });

    it('treats existing description as workout_doc only when no parsed prose exists', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 142,
        uid: 'uid-142',
        name: 'No Prose Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        description: 'Warmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
        workout_doc: {},
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 142,
        uid: 'uid-142',
        name: 'No Prose Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      await tools.updateWorkout({
        event_id: '142',
        description: 'New notes',
      });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '142',
        expect.objectContaining({
          description: 'New notes\n\nWarmup\n- 10m Z2 Pace\n\nMain Set 5x\n- 3m Z4 Pace',
        })
      );
    });

    it('clears description when explicitly set to empty string while preserving workout_doc', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 143,
        uid: 'uid-143',
        name: 'Clear Description Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        description: 'Old description\n\nWarmup\n- 10m Z2 Pace',
        workout_doc: { description: 'Old description' },
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 143,
        uid: 'uid-143',
        name: 'Clear Description Test',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      await tools.updateWorkout({
        event_id: '143',
        description: '',
      });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '143',
        expect.objectContaining({
          description: 'Warmup\n- 10m Z2 Pace',
        })
      );
    });

    describe('parse check', () => {
      const before = {
        ...existing,
        description: 'Warmup\n- 10m 5:30-6:00/km Pace',
        indoor: false,
        workout_doc: { steps: [{ pace: { start: 330, end: 360, units: 'secs/km' }, duration: 600 }] },
      };

      it('rolls the update back and fails when Intervals.icu read no steps', async () => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(before);
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, workout_doc: { description: 'Tempo for twenty' } });
        mockGenerateWorkoutDoc.mockResolvedValueOnce('Tempo for twenty');

        await expect(tools.updateWorkout({ event_id: '321', structure: 'Tempo for twenty', indoor: true }))
          .rejects.toThrow(/couldn't read any steps[\s\S]*rolled back[\s\S]*Tempo for twenty/);

        expect(mockIntervalsClient.updateEvent).toHaveBeenLastCalledWith('321', {
          description: 'Warmup\n- 10m 5:30-6:00/km Pace',
          indoor: false,
          tags: ['domestique', 'tempo'],
        });
      });

      it('says so when the rollback fails', async () => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(before);
        vi.mocked(mockIntervalsClient.updateEvent)
          .mockResolvedValueOnce({ ...existing, workout_doc: null })
          .mockRejectedValueOnce(new Error('boom'));

        await expect(tools.updateWorkout({ event_id: '321', structure: 'Tempo for twenty' }))
          .rejects.toThrow(/Rolling it back failed/);
      });

      it('reports what Intervals.icu read after a structure change', async () => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(before);
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
          ...existing,
          moving_time: 1200,
          workout_doc: { steps: [{ text: 'RPE6', duration: 1200 }], duration: 1200 },
        });

        const result = await tools.updateWorkout({ event_id: '321', structure: '20 min at RPE6' });

        expect(result.planned).toEqual({ duration: '0:20:00', steps_without_target: ['RPE6 0:20:00'] });
      });

      it("gives the view the whole workout when its steps didn't change", async () => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({ ...before, moving_time: 600, indoor: true });
        const { workout_doc: _, ...renamed } = { ...existing, workout_doc: undefined };
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(renamed);

        const result = await tools.updateWorkout({ event_id: '321', description: 'Take it easy' });

        expect(result.planned).toBeUndefined();
        expect(getViewData(result)).toMatchObject({
          indoor: true,
          planned: { duration: '0:10:00' },
          steps: [{ duration: 600, target: { text: '5:30–6:00/km' } }],
        });
      });

      it("doesn't check when the structure is unchanged", async () => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(before);
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, workout_doc: null });

        const result = await tools.updateWorkout({ event_id: '321', name: 'Renamed' });

        expect(result.planned).toBeUndefined();
        expect(mockIntervalsClient.updateEvent).toHaveBeenCalledTimes(1);
      });

      it("doesn't check a type change on a workout that had no steps", async () => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({ ...existing, description: 'Easy 45 minutes' });
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, type: 'Ride', workout_doc: null });

        const result = await tools.updateWorkout({ event_id: '321', type: 'Ride' });

        expect(result.planned).toBeUndefined();
        expect(mockIntervalsClient.updateEvent).toHaveBeenCalledTimes(1);
      });
    });

    it('should update scheduled_for with date only, keeping the start time', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 127,
        uid: 'uid-127',
        name: 'Date Change Test',
        start_date_local: '2024-12-16T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 127,
        uid: 'uid-127',
        name: 'Date Change Test',
        start_date_local: '2024-12-20T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '127',
        scheduled_for: '2024-12-20',
      });

      expect(result.updated_fields).toContain('scheduled_for');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '127',
        expect.objectContaining({
          start_date_local: '2024-12-20T09:00:00',
        })
      );
    });

    it('should update scheduled_for with full datetime', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 128,
        uid: 'uid-128',
        name: 'Time Change Test',
        start_date_local: '2024-12-16T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 128,
        uid: 'uid-128',
        name: 'Time Change Test',
        start_date_local: '2024-12-21T14:30:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '128',
        scheduled_for: '2024-12-21T14:30:00',
      });

      expect(result.updated_fields).toContain('scheduled_for');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '128',
        expect.objectContaining({
          start_date_local: '2024-12-21T14:30:00',
        })
      );
    });

    it('should update type', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 129,
        uid: 'uid-129',
        name: 'Type Change Test',
        start_date_local: '2024-12-17T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 129,
        uid: 'uid-129',
        name: 'Type Change Test',
        start_date_local: '2024-12-17T09:00:00',
        type: 'Ride',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '129',
        type: 'Ride',
      });

      expect(result.updated_fields).toContain('type');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '129',
        expect.objectContaining({
          type: 'Ride',
        })
      );
    });

    it('should preserve domestique tag when updating', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 130,
        uid: 'uid-130',
        name: 'Tag Test',
        start_date_local: '2024-12-18T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique', 'running', 'easy'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 130,
        uid: 'uid-130',
        name: 'Tag Test Updated',
        start_date_local: '2024-12-18T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique', 'running', 'easy'],
      });

      await tools.updateWorkout({
        event_id: '130',
        name: 'Tag Test Updated',
      });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '130',
        expect.objectContaining({
          tags: ['domestique', 'running', 'easy'],
        })
      );
    });

    it('updates a workout Domestique did not create, keeping its tags', async () => {
      const existing = {
        id: 131,
        uid: 'uid-131',
        name: 'User Created Run',
        start_date_local: '2024-12-19T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['manual'],
      };
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, name: 'Renamed' });

      await tools.updateWorkout({ event_id: '131', name: 'Renamed' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '131',
        expect.objectContaining({ name: 'Renamed', tags: ['manual'] })
      );
    });

    it('never adds the domestique tag to an untagged workout', async () => {
      const existing = {
        id: 132,
        uid: 'uid-132',
        name: 'No Tags Run',
        start_date_local: '2024-12-20T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
      };
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, name: 'Renamed' });

      await tools.updateWorkout({ event_id: '132', name: 'Renamed' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '132',
        expect.objectContaining({ tags: [] })
      );
    });

    it("ignores add_tags: ['domestique'], which would make another app's workout deletable by the sync", async () => {
      const existing = {
        id: 134,
        uid: 'uid-134',
        name: 'Zwift Ride',
        start_date_local: '2024-12-20T09:00:00',
        type: 'Ride',
        category: 'WORKOUT',
        tags: ['zwift'],
      };
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(existing);

      await tools.updateWorkout({ event_id: '134', add_tags: ['Domestique', 'indoor'] });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('134', expect.objectContaining({ tags: ['zwift', 'indoor'] }));
    });

    it('should throw error when no fields provided', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 133,
        uid: 'uid-133',
        name: 'Empty Update Test',
        start_date_local: '2024-12-21T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      await expect(
        tools.updateWorkout({
          event_id: '133',
        })
      ).rejects.toThrow('No fields provided to update');
    });

    it('should handle API errors gracefully', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 134,
        uid: 'uid-134',
        name: 'API Error Test',
        start_date_local: '2024-12-22T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockRejectedValue(
        new Error('API request failed: 500')
      );

      await expect(
        tools.updateWorkout({
          event_id: '134',
          name: 'Will Fail',
        })
      ).rejects.toThrow('API request failed');
    });

    it('should handle non-existent event (404)', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockRejectedValue(
        new Error('API request failed: 404')
      );

      await expect(
        tools.updateWorkout({
          event_id: '999',
          name: 'Non-existent',
        })
      ).rejects.toThrow('API request failed');
    });

    it('should return correct response structure', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 135,
        uid: 'uid-135',
        name: 'Structure Test',
        start_date_local: '2024-12-23T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 135,
        uid: 'uid-135',
        name: 'Updated Structure Test',
        start_date_local: '2024-12-23T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '135',
        name: 'Updated Structure Test',
      });

      expect(result).toHaveProperty('id');
      expect(result).toHaveProperty('uid');
      expect(result).toHaveProperty('name');
      expect(result).toHaveProperty('scheduled_for');
      expect(result).toHaveProperty('intervals_icu_url');
      expect(result).toHaveProperty('updated_fields');
      expect(result.intervals_icu_url).toContain('2024-12-23');
    });

    it('should update multiple fields at once', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 136,
        uid: 'uid-136',
        name: 'Multi Update Test',
        start_date_local: '2024-12-16T09:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 136,
        uid: 'uid-136',
        name: 'New Name',
        start_date_local: '2024-12-25T10:00:00',
        type: 'Run',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      const result = await tools.updateWorkout({
        event_id: '136',
        name: 'New Name',
        scheduled_for: '2024-12-25T10:00:00',
        description: 'New notes',
      });

      expect(result.updated_fields).toContain('name');
      expect(result.updated_fields).toContain('scheduled_for');
      expect(result.updated_fields).toContain('description');
      expect(result.updated_fields).toHaveLength(3);
    });
  });

  describe('swim workouts', () => {
    const swimEvent = {
      id: 300,
      uid: 'uid-300',
      name: 'CSS swim',
      start_date_local: '2024-12-16T07:00:00',
      type: 'Swim',
      category: 'WORKOUT',
      tags: ['domestique'],
      description: 'Old notes\n\n400 warmup\n8x100 @ CSS',
      // With no steps to read, Intervals.icu can report all the text as prose.
      workout_doc: { description: 'Old notes\n\n400 warmup\n8x100 @ CSS' },
    };
    const form = 'Main Set\n10 × 100 freestyle at CSS pace on 15s rest';

    beforeEach(() => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(swimEvent);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(swimEvent);
    });

    it('replaces all of the text with the new FORM text', async () => {
      const result = await tools.updateWorkout({ event_id: '300', structure: form });

      expect(mockGenerateWorkoutDoc).toHaveBeenCalledWith({ sport: 'swimming', structure: form });
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('300', expect.objectContaining({ description: form }));
      expect(result.workout_doc).toBe(form);
      expect(result.planned).toEqual({ distance: '1000 m/yd' });
    });

    it.each([
      ['alone', undefined],
      ['with a structure', form],
    ])('refuses a description %s', async (_name, structure) => {
      await expect(tools.updateWorkout({ event_id: '300', description: 'New notes', structure })).rejects.toThrow(
        "don't take a `description`"
      );
      expect(mockGenerateWorkoutDoc).not.toHaveBeenCalled();
      expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
    });

    it("changes nothing when FORM couldn't import the new text", async () => {
      await expect(tools.updateWorkout({ event_id: '300', structure: 'Main Set\n20 min easy' })).rejects.toThrow(
        "can't be imported into FORM"
      );
      expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
    });

    it('leaves the text alone when only other fields change', async () => {
      const result = await tools.updateWorkout({ event_id: '300', name: 'Renamed' });

      expect(vi.mocked(mockIntervalsClient.updateEvent).mock.calls[0][1]).not.toHaveProperty('description');
      expect(result.workout_doc).toBe(swimEvent.description);
      expect(result.planned).toBeUndefined();
    });

    it("drops a run's prose when the workout becomes a swim", async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        ...swimEvent,
        type: 'Run',
        description: 'Easy day\n\n- 30m 6:00/km Pace',
        workout_doc: { description: 'Easy day', steps: [{ duration: 1800 }] },
      });

      await tools.updateWorkout({ event_id: '300', type: 'Swim', structure: form });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('300', expect.objectContaining({ description: form }));
    });

    it("doesn't carry the swim text over when the workout becomes a run", async () => {
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        ...swimEvent,
        type: 'Run',
        workout_doc: { steps: [{ duration: 1800 }] },
      });

      await tools.updateWorkout({ event_id: '300', type: 'Run', structure: '- 30m 6:00/km Pace' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '300',
        expect.objectContaining({ description: '- 30m 6:00/km Pace' })
      );
    });

    it("keeps the steps of a swim written in Intervals.icu's syntax when its description changes", async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        ...swimEvent,
        description: 'Old notes\n\n- 0.4km Z2 Pace',
        workout_doc: { description: 'Old notes', steps: [{ distance: 400 }] },
      });

      await tools.updateWorkout({ event_id: '300', description: 'New notes' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '300',
        expect.objectContaining({ description: 'New notes\n\n- 0.4km Z2 Pace' })
      );
    });
  });
});
