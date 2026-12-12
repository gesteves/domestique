import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { IntervalsClient } from '../../src/clients/intervals.js';

vi.mock('../../src/clients/intervals.js');

describe('PlanningTools activity writes', () => {
  let tools: PlanningTools;
  let intervals: IntervalsClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-12-15T12:00:00Z'));
    intervals = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
    vi.mocked(intervals.isOwnActivity).mockResolvedValue(true);
    vi.mocked(intervals.getAthleteTimezone).mockResolvedValue('UTC');
    vi.mocked(intervals.getAthleteTimezoneStrict).mockResolvedValue('UTC');
    tools = new PlanningTools(intervals, null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("another athlete's activity", () => {
    it('is refused by every activity write tool, before anything is written', async () => {
      vi.mocked(intervals.isOwnActivity).mockResolvedValue(false);

      await expect(tools.addActivityComment({ activity_id: 'i9', comment: 'Nice' })).rejects.toThrow('belongs to another athlete');
      await expect(tools.updateActivity({ activity_id: 'i9', name: 'Mine now' })).rejects.toThrow('belongs to another athlete');
      await expect(
        tools.setWorkoutIntervals({ activity_id: 'i9', intervals: [{ start_time: 0, end_time: 60, type: 'WORK' }] })
      ).rejects.toThrow('belongs to another athlete');

      expect(intervals.addActivityComment).not.toHaveBeenCalled();
      expect(intervals.updateActivity).not.toHaveBeenCalled();
      expect(intervals.updateActivityIntervals).not.toHaveBeenCalled();
    });
  });

  describe('addActivityComment', () => {
    it('posts the trimmed comment', async () => {
      vi.mocked(intervals.addActivityComment).mockResolvedValue({ id: 42 });

      const result = await tools.addActivityComment({ activity_id: 'i1', comment: '  Legs felt heavy  ' });

      expect(intervals.addActivityComment).toHaveBeenCalledWith('i1', 'Legs felt heavy');
      expect(result).toEqual({ activity_id: 'i1', comment_id: '42', intervals_icu_url: 'https://intervals.icu/activities/i1' });
    });

    it('refuses an empty comment', async () => {
      await expect(tools.addActivityComment({ activity_id: 'i1', comment: '   ' })).rejects.toThrow('The comment is empty.');
      expect(intervals.addActivityComment).not.toHaveBeenCalled();
    });
  });

  describe('logActivity', () => {
    it('creates a tagged manual activity with converted fields', async () => {
      vi.mocked(intervals.createManualActivity).mockResolvedValue({ id: 'i77', start_date_local: '2024-12-14T07:15:00' });

      const result = await tools.logActivity({
        sport: 'running',
        name: 'Watchless run',
        duration_minutes: 45,
        date: '2024-12-14',
        start_time: '7:15',
        distance: '8 km',
        rpe: 5,
        feel: 'good',
      });

      expect(intervals.createManualActivity).toHaveBeenCalledWith({
        start_date_local: '2024-12-14T07:15:00',
        type: 'Run',
        name: 'Watchless run',
        moving_time: 2700,
        distance: 8000,
        icu_rpe: 5,
        feel: 2,
        tags: ['domestique'],
      });
      expect(result).toEqual({
        activity_id: 'i77',
        start_time: '2024-12-14T07:15:00',
        name: 'Watchless run',
        sport: 'running',
        duration: '0:45:00',
        distance: '8.0 km',
        intervals_icu_url: 'https://intervals.icu/activities/i77',
      });
    });

    it('defaults to today at noon and only sends load when given', async () => {
      vi.mocked(intervals.createManualActivity).mockResolvedValue({ id: 'i78' });

      await tools.logActivity({ sport: 'strength', name: 'Gym', duration_minutes: 50, load: 40.4 });

      expect(intervals.createManualActivity).toHaveBeenCalledWith(expect.objectContaining({
        start_date_local: '2024-12-15T12:00:00',
        type: 'WeightTraining',
        icu_training_load: 40,
      }));
    });

    it('refuses future dates and bad durations', async () => {
      await expect(tools.logActivity({ sport: 'running', name: 'x', duration_minutes: 30, date: '2024-12-16' })).rejects.toThrow(/in the future/);
      await expect(tools.logActivity({ sport: 'running', name: 'x', duration_minutes: 0 })).rejects.toThrow(/greater than zero/);
      expect(intervals.createManualActivity).not.toHaveBeenCalled();
    });
  });
});
