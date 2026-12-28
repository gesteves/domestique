import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getViewData } from '../../src/utils/response-builder.js';
import { HistoricalTools } from '../../src/tools/historical.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { WhoopClient } from '../../src/clients/whoop.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';
import type {
  NormalizedWorkout,
  WhoopRecoveryTrendEntry,
  StrainActivity,
  WellnessTrends,
  TrainingLoadTrends,
  ActivityPowerCurve,
  ActivityPaceCurve,
  ActivityHRCurve,
} from '../../src/types/index.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/whoop.js');
vi.mock('../../src/clients/trainerroad.js');

describe('HistoricalTools', () => {
  let tools: HistoricalTools;
  let mockIntervalsClient: IntervalsClient;
  let mockWhoopClient: WhoopClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-12-15T12:00:00Z'));

    mockIntervalsClient = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
    mockWhoopClient = new WhoopClient({
      accessToken: 'test',
      refreshToken: 'test',
      clientId: 'test',
      clientSecret: 'test',
    });

    // Default timezone mock for all tests
    vi.mocked(mockIntervalsClient.getAthleteTimezone).mockResolvedValue('UTC');
    // Default annotations to empty so getActivityHistory doesn't choke on auto-mocks.
    vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([]);

    tools = new HistoricalTools(mockIntervalsClient, mockWhoopClient);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('searchActivities', () => {
    const intervals = { min_seconds: 480, max_seconds: 720, min_intensity: 90, max_intensity: 105 };

    beforeEach(() => {
      vi.mocked(mockIntervalsClient.searchActivities).mockResolvedValue({ workouts: [], totalMatches: 0 });
    });

    it('searches all history by text, with a default limit', async () => {
      await tools.searchActivities({ query: ' Hannan ' });
      expect(mockIntervalsClient.searchActivities).toHaveBeenCalledWith({ query: 'Hannan' }, expect.objectContaining({ limit: 10, oldest: undefined, newest: undefined }));
      expect(mockWhoopClient.getWorkouts).not.toHaveBeenCalled();
    });

    it('searches by interval with parsed dates and filters', async () => {
      await tools.searchActivities({ intervals: { ...intervals, min_reps: 4 }, sport: 'cycling', oldest: '30 days ago', newest: 'today', races_only: true, limit: 3 });
      expect(mockIntervalsClient.searchActivities).toHaveBeenCalledWith(
        { intervals: { minSeconds: 480, maxSeconds: 720, minIntensity: 90, maxIntensity: 105, minReps: 4, maxReps: undefined } },
        { sport: 'cycling', oldest: '2024-11-15', newest: '2024-12-15', racesOnly: true, limit: 3 }
      );
    });

    it('reports the total and how far back a capped search reached', async () => {
      vi.mocked(mockIntervalsClient.searchActivities).mockResolvedValue({ workouts: [], totalMatches: 12, searchedBackTo: '2024-03-01' });
      expect(await tools.searchActivities({ query: 'ride' })).toEqual({ workouts: [], total_matches: 12, searched_back_to: '2024-03-01' });
    });

    it.each([
      ['neither search', {}, /"query" or "intervals"/],
      ['a blank query', { query: '  ' }, /"query" or "intervals"/],
      ['both searches', { query: 'x', intervals }, /"query" or "intervals"/],
      ['swim intervals', { intervals, sport: 'swimming' as const }, /does not work for swims/],
      ['reversed seconds', { intervals: { ...intervals, min_seconds: 900 } }, /min_seconds/],
      ['reversed intensity', { intervals: { ...intervals, min_intensity: 110 } }, /min_intensity/],
      ['reversed reps', { intervals: { ...intervals, min_reps: 5, max_reps: 4 } }, /min_reps/],
      ['reversed dates', { query: 'x', oldest: '2024-12-01', newest: '2024-11-01' }, /is after/],
    ])('refuses %s', async (_name, params, message) => {
      await expect(tools.searchActivities(params)).rejects.toThrow(message);
      expect(mockIntervalsClient.searchActivities).not.toHaveBeenCalled();
    });
  });

  describe('getActivityHistory', () => {
    const mockWorkouts: NormalizedWorkout[] = [
      {
        id: '1',
        start_time: '2024-12-10T10:00:00+00:00',
        activity_type: 'Cycling',
        duration: '1:00:00',
        tss: 85,
        source: 'intervals.icu',
      },
      {
        id: '2',
        start_time: '2024-12-12T08:00:00+00:00',
        activity_type: 'Running',
        duration: '0:40:00',
        tss: 45,
        source: 'intervals.icu',
      },
    ];

    const mockWhoopActivities: StrainActivity[] = [
      {
        id: 'whoop-1',
        start_time: '2024-12-10T10:01:00Z',
        end_time: '2024-12-10T11:00:00Z',
        activity_type: 'Cycling',
        duration: '0:59:00',
        strain_score: 12.5,
        average_heart_rate: 145,
        max_heart_rate: 175,
        calories: '650 kcal',
      },
    ];

    it('returns workouts oldest to newest with a period object', async () => {
      // Intervals.icu lists newest first; mixed offsets must still sort by instant.
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
        { ...mockWorkouts[1], id: 'late', start_time: '2024-12-12T08:00:00-07:00' },
        { ...mockWorkouts[0], id: 'early', start_time: '2024-12-12T14:30:00+00:00' },
      ]);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      const result = await tools.getActivityHistory({ oldest: '2024-12-01', newest: '2024-12-14' });

      expect(result.workouts.map((w) => w.id)).toEqual(['early', 'late']);
      expect(result.period).toEqual({ start_date: '2024-12-01', end_date: '2024-12-14', days: 14 });
    });

    it('leaves detail out of the list unless asked for it', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
        {
          ...mockWorkouts[0],
          efficiency_factor: 1.4,
          w_prime: '18 kJ',
          strava_url: 'https://www.strava.com/activities/1',
          intervals_icu_url: 'https://intervals.icu/activities/1',
          hr_zones: [{ name: 'Recovery', low_hr: '0 bpm', high_hr: '138 bpm', time_in_zone: '1:00:14' }],
        },
      ]);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue(mockWhoopActivities);
      const range = { oldest: '2024-12-01', newest: '2024-12-14' };

      const [listed] = (await tools.getActivityHistory(range)).workouts;
      expect(listed).toMatchObject({ id: '1', tss: 85, efficiency_factor: 1.4, whoop: { strain_score: 12.5 } });
      expect(listed.whoop).toEqual({ strain_score: 12.5 });
      expect(listed.intervals_icu_url).toBeDefined();
      for (const field of ['hr_zones', 'w_prime', 'strava_url']) expect(listed).not.toHaveProperty(field);

      const [full] = (await tools.getActivityHistory({ ...range, include_details: true })).workouts;
      expect(full).toMatchObject({ w_prime: '18 kJ', whoop: { id: 'whoop-1' } });
      expect(full.hr_zones).toEqual([{ name: 'Recovery', time_in_zone: '1:00:14' }]);
    });

    it('keeps only zone names and times, even with details', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
        {
          ...mockWorkouts[0],
          power_zones: [
            { name: 'Endurance', low_pct: '55%', high_pct: '75%', low_power: '154 W', high_power: '210 W', time_in_zone: '0:53:57' },
          ],
          hr_zones: [{ name: 'Recovery', low_hr: '0 bpm', high_hr: '138 bpm', time_in_zone: '1:00:14' }],
        },
      ]);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      const result = await tools.getActivityHistory({ oldest: '2024-12-01', newest: '2024-12-14', include_details: true });

      expect(result.workouts[0].power_zones).toEqual([{ name: 'Endurance', time_in_zone: '0:53:57' }]);
      expect(result.workouts[0].hr_zones).toEqual([{ name: 'Recovery', time_in_zone: '1:00:14' }]);
    });

    it('should fetch workouts for ISO date range with Whoop matching', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue(mockWhoopActivities);

      const result = await tools.getActivityHistory({
        oldest: '2024-12-01',
        newest: '2024-12-14',
      });

      expect(result.workouts).toHaveLength(2);
      // First workout should have matched Whoop data
      expect(result.workouts[0].whoop).not.toBeNull();
      expect(result.workouts[0].whoop?.strain_score).toBe(12.5);
      // Second workout should not have matched Whoop data
      expect(result.workouts[1].whoop).toBeNull();
      expect(result.annotations).toEqual([]);
      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-12-01',
        '2024-12-14',
        undefined,
        { skipExpensiveCalls: true }
      );
      expect(mockIntervalsClient.getAnnotations).toHaveBeenCalledWith('2024-12-01', '2024-12-14');
    });

    it('should concatenate annotations from Intervals.icu and TrainerRoad when a TR client is configured', async () => {
      const mockTrainerRoadClient = new TrainerRoadClient({ calendarUrl: 'https://test.com' });
      vi.mocked(mockTrainerRoadClient.getAnnotations).mockResolvedValue([
        {
          id: 'tr-1',
          category: 'Note',
          name: 'Travel',
          start_date: '2024-12-05',
          end_date: '2024-12-08',
        },
      ]);
      vi.mocked(mockTrainerRoadClient.getTrainingPhaseStarts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([
        {
          id: 'icu-1',
          category: 'Sick',
          name: 'Cold',
          start_date: '2024-12-10',
        },
      ]);
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([]);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      const toolsWithTr = new HistoricalTools(
        mockIntervalsClient,
        mockWhoopClient,
        mockTrainerRoadClient
      );

      const result = await toolsWithTr.getActivityHistory({
        oldest: '2024-12-01',
        newest: '2024-12-14',
      });

      expect(result.annotations).toHaveLength(2);
      expect(result.annotations[0].id).toBe('tr-1');
      expect(result.annotations[1].id).toBe('icu-1');
      expect(mockTrainerRoadClient.getAnnotations).toHaveBeenCalledWith(
        '2024-12-01',
        '2024-12-14',
        'UTC'
      );
    });

    describe('include_comments', () => {
      const comment = (id: string, written_by: 'athlete' | 'coach') => ({
        id, author: 'A', written_by, created: '2024-12-10T12:00:00Z', type: 'TEXT', content: `Comment ${id}`,
      });
      const range = { oldest: '2024-12-01', newest: '2024-12-14' };

      beforeEach(() => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);
        vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);
      });

      it('is off by default', async () => {
        const result = await tools.getActivityHistory(range);
        expect(mockIntervalsClient.getActivityNotes).not.toHaveBeenCalled();
        expect(result.workouts[0]).not.toHaveProperty('notes');
      });

      it("adds each activity's comments with who wrote them", async () => {
        vi.mocked(mockIntervalsClient.getActivityNotes).mockImplementation(async (activity_id) => ({
          activity_id,
          notes: activity_id === '1' ? [comment('a', 'athlete'), comment('b', 'coach')] : [],
        }));

        const { workouts } = await tools.getActivityHistory({ ...range, include_comments: true });
        expect(workouts[0].notes).toMatchObject([
          { content: 'Comment a', written_by: 'athlete' },
          { content: 'Comment b', written_by: 'coach' },
        ]);
        expect(workouts[1]).not.toHaveProperty('notes');
        expect(workouts[1]).not.toHaveProperty('notes_unavailable');
      });

      it("says when an activity's comments couldn't be read, and keeps the rest", async () => {
        vi.mocked(mockIntervalsClient.getActivityNotes).mockImplementation(async (activity_id) => {
          if (activity_id === '1') throw new Error('rate limited');
          return { activity_id, notes: [comment('b', 'coach')] };
        });

        const { workouts } = await tools.getActivityHistory({ ...range, include_comments: true });
        expect(workouts[0]).toMatchObject({ id: '1', notes_unavailable: true });
        expect(workouts[1].notes).toHaveLength(1);
      });

      it('fetches a few at a time', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(
          Array.from({ length: 12 }, (_, i) => ({ ...mockWorkouts[0], id: String(i) }))
        );
        let running = 0;
        let most = 0;
        vi.mocked(mockIntervalsClient.getActivityNotes).mockImplementation(async (activity_id) => {
          most = Math.max(most, ++running);
          await Promise.resolve();
          running--;
          return { activity_id, notes: [] };
        });

        await tools.getActivityHistory({ ...range, include_comments: true });
        expect(mockIntervalsClient.getActivityNotes).toHaveBeenCalledTimes(12);
        expect(most).toBe(4);
      });

      it('takes at most 56 days, and longer without comments', async () => {
        vi.mocked(mockIntervalsClient.getActivityNotes).mockResolvedValue({ activity_id: '1', notes: [] });
        await tools.getActivityHistory({ oldest: '2024-10-20', newest: '2024-12-14', include_comments: true });
        await expect(
          tools.getActivityHistory({ oldest: '2024-10-19', newest: '2024-12-14', include_comments: true })
        ).rejects.toThrow('at most 56 per call');
        await tools.getActivityHistory({ oldest: '2024-10-19', newest: '2024-12-14' });
        expect(mockIntervalsClient.getActivities).toHaveBeenCalledTimes(2);
      });
    });

    it('should parse natural language start date', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      await tools.getActivityHistory({
        oldest: '30 days ago',
      });

      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-11-15',
        '2024-12-14',
        undefined,
        { skipExpensiveCalls: true }
      );
    });

    it('should default newest to yesterday', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      await tools.getActivityHistory({
        oldest: '2024-12-01',
      });

      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-12-01',
        '2024-12-14',
        undefined,
        { skipExpensiveCalls: true }
      );
    });

    it('should pass sport filter', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([mockWorkouts[0]]);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      await tools.getActivityHistory({
        oldest: '2024-12-01',
        sport: 'cycling',
      });

      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-12-01',
        '2024-12-14',
        'cycling',
        { skipExpensiveCalls: true }
      );
    });

    it('should return workouts without Whoop data when Whoop client is not configured', async () => {
      const toolsWithoutWhoop = new HistoricalTools(mockIntervalsClient, null);
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);

      const result = await toolsWithoutWhoop.getActivityHistory({
        oldest: '2024-12-01',
      });

      expect(result.workouts).toHaveLength(2);
      expect(result.workouts[0].whoop).toBeNull();
      expect(result.workouts[1].whoop).toBeNull();
    });

    it('should reject oldest set to today (ISO)', async () => {
      await expect(
        tools.getActivityHistory({ oldest: '2024-12-15', newest: '2024-12-15' })
      ).rejects.toThrow(/cannot be used for today's date \(2024-12-15\)/);
      expect(mockIntervalsClient.getActivities).not.toHaveBeenCalled();
    });

    it('should reject oldest set to today (natural language)', async () => {
      await expect(
        tools.getActivityHistory({ oldest: 'today', newest: '2024-12-14' })
      ).rejects.toThrow(/cannot be used for today's date/);
      expect(mockIntervalsClient.getActivities).not.toHaveBeenCalled();
    });

    it('should reject a range that spans today without starting or ending on it', async () => {
      await expect(
        tools.getActivityHistory({ oldest: '2024-12-10', newest: '2024-12-20' })
      ).rejects.toThrow("cannot be used for today's date");
    });

    it('should reject newest set to today (ISO)', async () => {
      await expect(
        tools.getActivityHistory({ oldest: '2024-12-01', newest: '2024-12-15' })
      ).rejects.toThrow(/cannot be used for today's date \(2024-12-15\)/);
      expect(mockIntervalsClient.getActivities).not.toHaveBeenCalled();
    });

    it('should reject newest set to today (natural language)', async () => {
      await expect(
        tools.getActivityHistory({ oldest: '2024-12-01', newest: 'today' })
      ).rejects.toThrow(/cannot be used for today's date/);
      expect(mockIntervalsClient.getActivities).not.toHaveBeenCalled();
    });

    it('should suggest get_todays_summary in the error message', async () => {
      await expect(
        tools.getActivityHistory({ oldest: '2024-12-01', newest: 'today' })
      ).rejects.toThrow(/get_todays_summary/);
    });

    it('should zero out workouts when type is "races" but still return annotations', async () => {
      const mockTrainerRoadClient = new TrainerRoadClient({ calendarUrl: 'https://test.com' });
      vi.mocked(mockTrainerRoadClient.getAnnotations).mockResolvedValue([]);
      vi.mocked(mockTrainerRoadClient.getTrainingPhaseStarts).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getAnnotations).mockResolvedValue([
        {
          id: 'icu-1',
          category: 'Sick',
          name: 'Cold',
          start_date: '2024-12-10',
        },
      ]);
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue(mockWhoopActivities);

      const toolsWithTr = new HistoricalTools(
        mockIntervalsClient,
        mockWhoopClient,
        mockTrainerRoadClient
      );

      const result = await toolsWithTr.getActivityHistory({
        oldest: '2024-12-01',
        newest: '2024-12-14',
        type: 'races',
      });

      expect(result.workouts).toEqual([]);
      expect(result.annotations).toHaveLength(1);
      expect(result.annotations[0].id).toBe('icu-1');
    });
  });

  describe('getRecoveryTrends', () => {
    const mockRecoveries: WhoopRecoveryTrendEntry[] = [
      {
        date: '2024-12-13',
        sleep: {
          sleep_summary: {
            total_in_bed_time: '8:00:00',
            total_awake_time: '0:30:00',
            total_no_data_time: '0:00:00',
            total_light_sleep_time: '3:30:00',
            total_slow_wave_sleep_time: '2:00:00',
            total_rem_sleep_time: '2:00:00',
            total_restorative_sleep: '4:00:00',
            sleep_cycle_count: 4,
            disturbance_count: 2,
          },
          sleep_needed: {
            total_sleep_needed: '7:30:00',
            baseline: '7:00:00',
            need_from_sleep_debt: '0:15:00',
            need_from_recent_strain: '0:15:00',
            need_from_recent_nap: '0:00:00',
          },
          sleep_performance: '85%',
          sleep_performance_level: 'Optimal',
          sleep_performance_level_description: 'Optimal sleep',
        },
        recovery: {
          recovery_score: '80%',
          hrv_rmssd: '60 ms',
          resting_heart_rate: '52 bpm',
          recovery_level: 'Sufficient',
          recovery_level_description: 'Sufficient recovery',
        },
      },
      {
        date: '2024-12-14',
        sleep: {
          sleep_summary: {
            total_in_bed_time: '7:00:00',
            total_awake_time: '0:30:00',
            total_no_data_time: '0:00:00',
            total_light_sleep_time: '3:00:00',
            total_slow_wave_sleep_time: '1:30:00',
            total_rem_sleep_time: '2:00:00',
            total_restorative_sleep: '3:30:00',
            sleep_cycle_count: 3,
            disturbance_count: 4,
          },
          sleep_needed: {
            total_sleep_needed: '7:30:00',
            baseline: '7:00:00',
            need_from_sleep_debt: '0:20:00',
            need_from_recent_strain: '0:10:00',
            need_from_recent_nap: '0:00:00',
          },
          sleep_performance: '75%',
          sleep_performance_level: 'Sufficient',
          sleep_performance_level_description: 'Sufficient sleep',
        },
        recovery: {
          recovery_score: '70%',
          hrv_rmssd: '55 ms',
          resting_heart_rate: '54 bpm',
          recovery_level: 'Adequate',
          recovery_level_description: 'Adequate recovery',
        },
      },
      {
        date: '2024-12-15',
        sleep: {
          sleep_summary: {
            total_in_bed_time: '8:30:00',
            total_awake_time: '0:30:00',
            total_no_data_time: '0:00:00',
            total_light_sleep_time: '4:00:00',
            total_slow_wave_sleep_time: '2:00:00',
            total_rem_sleep_time: '2:00:00',
            total_restorative_sleep: '4:00:00',
            sleep_cycle_count: 4,
            disturbance_count: 1,
          },
          sleep_needed: {
            total_sleep_needed: '7:30:00',
            baseline: '7:00:00',
            need_from_sleep_debt: '0:15:00',
            need_from_recent_strain: '0:15:00',
            need_from_recent_nap: '0:00:00',
          },
          sleep_performance: '95%',
          sleep_performance_level: 'Optimal',
          sleep_performance_level_description: 'Optimal sleep',
        },
        recovery: {
          recovery_score: '90%',
          hrv_rmssd: '70 ms',
          resting_heart_rate: '50 bpm',
          recovery_level: 'Sufficient',
          recovery_level_description: 'Sufficient recovery',
        },
      },
    ];

    it('should return recovery data with summary', async () => {
      vi.mocked(mockWhoopClient.getRecoveries).mockResolvedValue(mockRecoveries);

      const result = await tools.getRecoveryTrends({
        oldest: '2024-12-13',
        newest: '2024-12-15',
      });

      expect(result.period).toEqual({ start_date: '2024-12-13', end_date: '2024-12-15', days: 3 });
      expect(result.data!.map((d) => d.recovery.recovery_score)).toEqual(['80%', '70%', '90%']);
      // The level stays; Whoop's stock text about it doesn't repeat every day.
      expect(result.data![0].recovery.recovery_level).toBe('Sufficient');
      expect(JSON.stringify(result.data)).not.toContain('level_description');
      expect(result.summary.avg_recovery).toBe('80%'); // (80 + 70 + 90) / 3
      expect(result.summary.avg_hrv).toBe('62 ms'); // (60 + 55 + 70) / 3
      expect(result.summary.avg_time_in_bed).toBe('7:50:00'); // (8 + 7 + 8.5) / 3 hrs
      expect(result.summary.avg_sleep_duration).toBe('7:20:00'); // light + SWS + REM: (7.5 + 6.5 + 8) / 3 hrs
      expect(result.summary.min_recovery).toBe('70%');
      expect(result.summary.max_recovery).toBe('90%');
    });

    it('averages Monday-to-Sunday weeks with granularity week', async () => {
      // 2024-12-15 is a Sunday; move the last entry into the next week.
      const [a, b, c] = mockRecoveries;
      vi.mocked(mockWhoopClient.getRecoveries).mockResolvedValue([{ ...c, date: '2024-12-16' }, b, a]);

      const result = await tools.getRecoveryTrends({ oldest: '2024-12-13', newest: '2024-12-16', granularity: 'week' });

      expect(result.data).toBeUndefined();
      expect(result.summary.avg_recovery).toBe('80%');
      expect(result.weeks).toEqual([
        {
          week_start: '2024-12-09',
          end_date: '2024-12-14',
          days: 2,
          avg_recovery: '75%',
          min_recovery: '70%',
          max_recovery: '80%',
          avg_hrv: '58 ms',
          avg_resting_heart_rate: '53 bpm',
          avg_sleep_duration: '7:00:00',
          avg_time_in_bed: '7:30:00',
        },
        expect.objectContaining({ week_start: '2024-12-16', end_date: '2024-12-16', days: 1, avg_recovery: '90%' }),
      ]);
    });

    it('returns entries oldest to newest regardless of source order', async () => {
      vi.mocked(mockWhoopClient.getRecoveries).mockResolvedValue([...mockRecoveries].reverse());

      const result = await tools.getRecoveryTrends({ oldest: '2024-12-13', newest: '2024-12-15' });

      expect(result.data!.map((d) => d.date)).toEqual(['2024-12-13', '2024-12-14', '2024-12-15']);
    });

    it('should return empty summary when no Whoop client', async () => {
      const toolsWithoutWhoop = new HistoricalTools(mockIntervalsClient, null);

      const result = await toolsWithoutWhoop.getRecoveryTrends({
        oldest: '2024-12-13',
      });

      expect(result.data).toEqual([]);
      expect(result.summary.avg_recovery).toBeUndefined();
    });

    it('should handle empty recovery data', async () => {
      vi.mocked(mockWhoopClient.getRecoveries).mockResolvedValue([]);

      const result = await tools.getRecoveryTrends({
        oldest: '2024-12-13',
      });

      expect(result.data).toEqual([]);
      expect(result.summary.avg_recovery).toBeUndefined();
      expect(result.summary.min_recovery).toBeUndefined();
      expect(result.summary.max_recovery).toBeUndefined();
    });
  });

  describe('getWellnessTrends', () => {
    const mockWellnessTrendsFull: WellnessTrends = {
      period: { start_date: '2024-12-08', end_date: '2024-12-15', days: 8 },
      data: [
        {
          date: '2024-12-08',
          weight: '74.5 kg',
          resting_hr: '52 bpm',
          hrv: '38.5 ms',
          sleep_duration: '7h 30m',
          sleep_score: 85,
          sleep_quality: 1,
          soreness: '2 - Avg',
          fatigue: '2 - Avg',
          readiness: 70,
          sources: { hrv: 'garmin', resting_hr: 'garmin', sleep_duration: 'whoop' },
        },
        {
          date: '2024-12-10',
          weight: '74.3 kg',
          resting_hr: '50 bpm',
          hrv: '42.1 ms',
          sleep_duration: '8h 15m',
          sleep_score: 92,
          sleep_quality: 1,
          soreness: '1 - Low',
          fatigue: '1 - Low',
          readiness: 85,
          sources: { hrv: 'garmin', resting_hr: 'garmin', sleep_duration: 'whoop' },
        },
      ],
    };

    it('adds a summary of HRV, resting HR and sleep over the period', async () => {
      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(mockWellnessTrendsFull);
      vi.mocked(mockIntervalsClient.getTotals).mockResolvedValue({
        totals: { wellness: { hrv: { count: 2, avg: 40.3, stddev: 1.8 }, restingHR: { count: 0 } } },
      });

      const result = await tools.getWellnessTrends({ oldest: '2024-12-08', newest: '2024-12-15' });

      expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(
        expect.objectContaining({ oldest: '2024-12-08', newest: '2024-12-15', groupBy: 'all' })
      );
      expect(result.summary).toEqual({
        start_date: '2024-12-08',
        end_date: '2024-12-15',
        hrv: { average: '40 ms', stddev: '2 ms', days: 2 },
      });
      expect(result.data).toEqual(mockWellnessTrendsFull.data);
    });

    it('leaves the summary out when it cannot be fetched', async () => {
      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(mockWellnessTrendsFull);
      vi.mocked(mockIntervalsClient.getTotals).mockRejectedValue(new Error('boom'));

      const result = await tools.getWellnessTrends({ oldest: '2024-12-08', newest: '2024-12-15' });

      expect(result).toEqual(mockWellnessTrendsFull);
    });

    it('passes wellness trends through unchanged whether or not Whoop is connected', async () => {
      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(mockWellnessTrendsFull);

      const withWhoop = await tools.getWellnessTrends({
        oldest: '2024-12-08',
        newest: '2024-12-15',
      });
      expect(withWhoop).toEqual(mockWellnessTrendsFull);
      // Whoop-overlapping fields (HRV, RHR, sleep, etc.) and the per-field
      // sources map are preserved so the LLM can compare them against whoop.*.
      expect(withWhoop.data[0].hrv).toBe('38.5 ms');
      expect(withWhoop.data[0].resting_hr).toBe('52 bpm');
      expect(withWhoop.data[0].sources?.hrv).toBe('garmin');
      expect(withWhoop.data[0].sources?.sleep_duration).toBe('whoop');

      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(mockWellnessTrendsFull);
      const toolsWithoutWhoop = new HistoricalTools(mockIntervalsClient, null);
      const withoutWhoop = await toolsWithoutWhoop.getWellnessTrends({
        oldest: '2024-12-08',
        newest: '2024-12-15',
      });
      expect(withoutWhoop).toEqual(mockWellnessTrendsFull);

      expect(mockIntervalsClient.getWellnessTrends).toHaveBeenCalledWith('2024-12-08', '2024-12-15');
    });

    it('parses natural language start date', async () => {
      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(mockWellnessTrendsFull);

      await tools.getWellnessTrends({
        oldest: '7 days ago',
      });

      expect(mockIntervalsClient.getWellnessTrends).toHaveBeenCalledWith('2024-12-08', '2024-12-15');
    });

    it('defaults newest to today', async () => {
      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(mockWellnessTrendsFull);

      await tools.getWellnessTrends({
        oldest: '2024-12-08',
      });

      expect(mockIntervalsClient.getWellnessTrends).toHaveBeenCalledWith('2024-12-08', '2024-12-15');
    });

    it('handles empty wellness data', async () => {
      const emptyTrends: WellnessTrends = {
        period: { start_date: '2024-12-08', end_date: '2024-12-15', days: 8 },
        data: [],
      };
      vi.mocked(mockIntervalsClient.getWellnessTrends).mockResolvedValue(emptyTrends);

      const result = await tools.getWellnessTrends({
        oldest: '2024-12-08',
      });

      expect(result.data).toEqual([]);
      expect(result.period.days).toBe(8);
    });
  });

  describe('getTrainingLoadTrends', () => {
    const mockTrainingLoadTrends: TrainingLoadTrends = {
      period: { start_date: '2024-11-03', end_date: '2024-12-14', days: 42 },
      sport: 'all',
      data: [
        { date: '2024-12-01', ctl: 50, atl: 45, tsb: 5, ramp_rate: 3, ctl_load: 40, atl_load: 60 },
        { date: '2024-12-15', ctl: 55, atl: 50, tsb: 5, ramp_rate: 4, ctl_load: 45, atl_load: 65 },
      ],
      summary: {
        current_ctl: 55,
        current_atl: 50,
        current_tsb: 5,
        ctl_trend: 'increasing',
        avg_ramp_rate: 3.5,
        peak_ctl: 55,
        peak_ctl_date: '2024-12-15',
        acwr: 0.91,
        acwr_status: 'optimal',
      },
    };

    it('should fetch training load trends for an oldest-only range (defaults newest to today)', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue(mockTrainingLoadTrends);

      const result = await tools.getTrainingLoadTrends({ oldest: '2024-12-01' });

      expect(result).toEqual(mockTrainingLoadTrends);
      expect(mockIntervalsClient.getTrainingLoadTrends).toHaveBeenCalledWith(
        '2024-12-01',
        expect.any(String)
      );
    });

    it('should fetch training load trends for an explicit oldest/newest range', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue(mockTrainingLoadTrends);

      const result = await tools.getTrainingLoadTrends({ oldest: '2024-09-01', newest: '2024-12-01' });

      expect(result).toEqual(mockTrainingLoadTrends);
      expect(mockIntervalsClient.getTrainingLoadTrends).toHaveBeenCalledWith('2024-09-01', '2024-12-01');
    });

    it('should propagate errors from client', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockRejectedValue(new Error('API error'));

      await expect(tools.getTrainingLoadTrends({ oldest: '2024-12-01' })).rejects.toThrow('API error');
    });

    it('projects days after today from planned workouts', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue(mockTrainingLoadTrends);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([
        { id: 'e1', scheduled_for: '2024-12-16T09:00:00Z', name: 'Threshold', sport: 'Running', expected_tss: 100, source: 'intervals.icu' },
        { id: 'e2', scheduled_for: '2024-12-17T09:00:00Z', name: 'Easy', source: 'intervals.icu' },
      ]);

      const result = await tools.getTrainingLoadTrends({ oldest: '2024-12-01', newest: '2024-12-17' });

      expect(mockIntervalsClient.getTrainingLoadTrends).toHaveBeenCalledWith('2024-12-01', '2024-12-15');
      expect(mockIntervalsClient.getPlannedEvents).toHaveBeenCalledWith('2024-12-16', '2024-12-17');
      expect(result.period.end_date).toBe('2024-12-17');
      const projected = result.data!.filter((d) => d.projected);
      expect(projected.map((d) => d.date)).toEqual(['2024-12-16', '2024-12-17']);
      // CTL moves toward the day's load with τ = 42; ATL with τ = 7
      const kCtl = 1 - Math.exp(-1 / 42);
      const kAtl = 1 - Math.exp(-1 / 7);
      const ctl1 = 55 + (100 - 55) * kCtl;
      const atl1 = 50 + (100 - 50) * kAtl;
      expect(projected[0]).toMatchObject({ planned_load: 100, ctl: Math.round(ctl1 * 10) / 10, atl: Math.round(atl1 * 10) / 10 });
      const ctl2 = ctl1 * (1 - kCtl);
      const atl2 = atl1 * (1 - kAtl);
      expect(result.projection).toEqual({
        start_date: '2024-12-16',
        end_date: '2024-12-17',
        planned_workouts: 2,
        planned_load: 100,
        workouts_without_load: 1,
        planned_load_ends: [{ sport: 'running', date: '2024-12-16' }],
        end_ctl: Math.round(ctl2 * 10) / 10,
        end_atl: Math.round(atl2 * 10) / 10,
        end_tsb: Math.round((ctl2 - atl2) * 10) / 10,
      });
      expect(result.summary).toEqual(mockTrainingLoadTrends.summary);
    });

    it('says when the projection is missing a calendar', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue(mockTrainingLoadTrends);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockRejectedValue(new Error('ICU down'));

      const result = await tools.getTrainingLoadTrends({ oldest: '2024-12-01', newest: '2024-12-17' });

      expect(result.projection).toMatchObject({ planned_workouts: 0, unavailable_sources: ['intervals.icu'] });
    });

    it('seeds a future-only range from today and leaves today out of the rows', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue({
        ...mockTrainingLoadTrends,
        data: [{ date: '2024-12-15', ctl: 55, atl: 50, tsb: 5 }],
      });
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([]);

      const result = await tools.getTrainingLoadTrends({ oldest: '2024-12-17', newest: '2024-12-18' });

      expect(mockIntervalsClient.getTrainingLoadTrends).toHaveBeenCalledWith('2024-12-15', '2024-12-15');
      expect(result.data!.map((d) => d.date)).toEqual(['2024-12-17', '2024-12-18']);
    });

    it('rolls daily rows up into weeks', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue({
        ...mockTrainingLoadTrends,
        data: [
          { date: '2024-12-01', ctl: 50, atl: 45, tsb: 5, ctl_load: 40 }, // Sunday
          { date: '2024-12-02', ctl: 51, atl: 47, tsb: 4, ctl_load: 60 }, // Monday
          { date: '2024-12-08', ctl: 53, atl: 44, tsb: 9, ctl_load: 0 },  // Sunday
        ],
      });

      const result = await tools.getTrainingLoadTrends({ oldest: '2024-12-01', newest: '2024-12-08', granularity: 'week' });

      expect(result.data).toBeUndefined();
      expect(result.weeks).toEqual([
        { week_start: '2024-11-25', end_date: '2024-12-01', ctl: 50, atl: 45, tsb: 5, ctl_change: 0, load: 40 },
        { week_start: '2024-12-02', end_date: '2024-12-08', ctl: 53, atl: 44, tsb: 9, ctl_change: 3, load: 60 },
      ]);
      // The chart view still gets the daily rows, out of the model's sight.
      expect(getViewData(result)).toEqual({
        daily: [
          { date: '2024-12-01', ctl: 50, atl: 45, tsb: 5 },
          { date: '2024-12-02', ctl: 51, atl: 47, tsb: 4 },
          { date: '2024-12-08', ctl: 53, atl: 44, tsb: 9 },
        ].map((d) => ({ ...d, ramp_rate: undefined, planned_load: undefined, projected: undefined })),
      });
    });

    it('gives daily eFTP only on the first day and when it changes', async () => {
      const [day] = mockTrainingLoadTrends.data!;
      const ride = (eftp: string) => [{ sport: 'cycling', eftp }];
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue({
        ...mockTrainingLoadTrends,
        data: ['250 W', '250 W', '255 W', '255 W'].map((w, i) => ({ ...day, date: `2024-12-0${i + 1}`, eftp: ride(w) })),
      });
      const { data } = await tools.getTrainingLoadTrends({ oldest: '2024-12-01', newest: '2024-12-04' });
      expect(data!.map((d) => d.eftp)).toEqual([ride('250 W'), undefined, ride('255 W'), undefined]);
    });

    it('sends no view data for daily rows, which the view draws as they are', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue(mockTrainingLoadTrends);
      const result = await tools.getTrainingLoadTrends({ oldest: '2024-12-01', newest: '2024-12-08' });
      expect(getViewData(result)).toBeUndefined();
    });
  });

  describe('getPeriodReview', () => {
    it("names the date parameter, not oldest, when it can't be read", async () => {
      await expect(tools.getPeriodReview({ period: 'week', date: 'the blue moon' })).rejects.toMatchObject({ parameterName: 'date' });
    });

    const totalsFor = (activities: number, seconds: number, km: number, load: number) => ({
      totals: {
        activities,
        activity: {
          moving_time: { count: activities, total: seconds },
          distance: { count: activities, total: km * 1000 },
          icu_training_load: { count: activities, total: load },
        },
      },
    });

    beforeEach(() => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
        { id: 'i1', start_time: '2024-12-09T06:30:00+00:00', activity_type: 'Cycling', name: 'Pettit', tss: 45, source: 'intervals.icu' },
      ]);
      vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ oldest }) => {
        if (oldest === '2024-12-09') return totalsFor(5, 5 * 3600, 150, 300);
        if (oldest === '2024-12-02') return totalsFor(4, 4 * 3600, 100, 250);
        return totalsFor(3, 3 * 3600, 90, 200);
      });
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockResolvedValue({
        period: { start_date: '2024-12-09', end_date: '2024-12-15', days: 7 },
        sport: 'all',
        summary: {
          current_ctl: 52, current_atl: 60, current_tsb: -8, ctl_trend: 'increasing',
          avg_ramp_rate: 2, peak_ctl: 52, peak_ctl_date: '2024-12-15', acwr: 1.15, acwr_status: 'optimal',
        },
        data: [
          { date: '2024-12-08', ctl: 49, atl: 48, tsb: 1 },
          { date: '2024-12-09', ctl: 50, atl: 50, tsb: 0 },
          { date: '2024-12-15', ctl: 52, atl: 60, tsb: -8 },
        ],
      });
      vi.mocked(mockIntervalsClient.getRaces).mockResolvedValue([]);
      vi.mocked(mockIntervalsClient.getPlannedEvents).mockResolvedValue([
        { id: 'e1', scheduled_for: '2024-12-09T06:00:00Z', name: 'Pettit', sport: 'Cycling', source: 'intervals.icu', expected_tss: 45 },
        { id: 'e2', scheduled_for: '2024-12-10T06:00:00Z', name: 'Easy run', sport: 'Running', source: 'intervals.icu' },
      ]);
    });

    it('includes a triathlon that already happened', async () => {
      const race = { scheduled_for: '2024-11-10T00:00:00+00:00', name: 'Past Tri', sport: 'Triathlon' };
      const trainerroad = {
        getAnnotations: vi.fn().mockResolvedValue([]),
        getTrainingPhaseStarts: vi.fn().mockResolvedValue([]),
        getCurrentTrainingPhase: vi.fn().mockResolvedValue(null),
        getRaces: vi.fn().mockResolvedValue([race]),
      } as unknown as ConstructorParameters<typeof HistoricalTools>[2];
      const withTrainerRoad = new HistoricalTools(mockIntervalsClient, null, trainerroad);

      const result = await withTrainerRoad.getPeriodReview({ period: 'month', date: '2024-11-15' });

      expect(trainerroad!.getRaces).toHaveBeenCalledWith('2024-11-01', '2024-11-30', 'UTC');
      expect(result.races).toEqual([race]);
    });

    it('reviews the current week with comparisons, fitness and daily pairing', async () => {
      const result = await tools.getPeriodReview({ period: 'week' });

      expect(result.period).toMatchObject({ start_date: '2024-12-09', end_date: '2024-12-15' });
      expect(result.kind).toBe('week');
      expect(result.in_progress).toBeUndefined(); // today (Sunday) is the last day
      expect(result.compared_to?.previous_period).toMatchObject({
        start_date: '2024-12-02',
        end_date: '2024-12-08',
        activities: 4,
        load: 250,
        change: { activities: 1, duration: '+1:00:00', load: 50 },
      });
      expect(result.compared_to?.same_period_last_year).toMatchObject({
        start_date: '2023-12-11',
        end_date: '2023-12-17',
        change: { activities: 2, load: 100 },
      });
      expect(result.compared_to?.previous_period?.change.distance).toMatch(/^\+50(\.0)? km$/);
      expect(result.fitness).toEqual({
        start_ctl: 49, end_ctl: 52, ctl_change: 3, end_atl: 60, end_tsb: -8, peak_ctl: 52, peak_ctl_date: '2024-12-15',
      });
      expect(mockIntervalsClient.getTrainingLoadTrends).toHaveBeenCalledWith('2024-12-08', '2024-12-15');
      expect(result.days).toHaveLength(7);
      expect(result.days![0].planned[0]).toMatchObject({ name: 'Pettit', status: 'completed', activity_id: 'i1' });
      expect(result.days![1].planned[0]).toMatchObject({ name: 'Easy run', status: 'missed' });
      expect(result.weeks).toBeUndefined();
    });

    it('reviews the last March, not the next one, and explicit future dates as given', async () => {
      expect((await tools.getPeriodReview({ period: 'month', date: 'March' })).period.start_date).toBe('2024-03-01');
      expect((await tools.getPeriodReview({ period: 'month', date: '2025-03-01' })).period.start_date).toBe('2025-03-01');
      expect((await tools.getPeriodReview({ period: 'week', date: 'next week' })).period.start_date).toBe('2024-12-16');
    });

    it("doesn't call plans missed when the completed workouts couldn't be read", async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockRejectedValue(new Error('ICU down'));

      const result = await tools.getPeriodReview({ period: 'week' });

      expect(result.days![1].planned[0]).toMatchObject({ name: 'Easy run', status: 'unknown' });
      expect(result.data_status).toMatchObject({ completed_workouts: 'fetch_failed' });
    });

    it('says which sections and calendars failed', async () => {
      vi.mocked(mockIntervalsClient.getTrainingLoadTrends).mockRejectedValue(new Error('ICU down'));
      vi.mocked(mockIntervalsClient.getTotals).mockRejectedValue(new Error('ICU down'));
      vi.mocked(mockIntervalsClient.getRaces).mockRejectedValue(new Error('ICU down'));

      const result = await tools.getPeriodReview({ period: 'month' });

      expect(result.data_status).toMatchObject({ fitness: 'fetch_failed', compared_to: 'fetch_failed' });
      expect(result.unavailable_sources).toEqual(['intervals.icu']);
    });

    it('leaves the failure fields out when everything loads', async () => {
      const result = await tools.getPeriodReview({ period: 'week' });

      expect(result).not.toHaveProperty('data_status');
      expect(result).not.toHaveProperty('unavailable_sources');
    });

    it('compares an in-progress month with the same number of days of the others', async () => {
      const result = await tools.getPeriodReview({ period: 'month' });

      expect(result.in_progress).toBe(true);
      expect(result.period).toMatchObject({ start_date: '2024-12-01', end_date: '2024-12-31' });
      expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(expect.objectContaining({ oldest: '2024-11-01', newest: '2024-11-15' }));
      expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(expect.objectContaining({ oldest: '2023-12-01', newest: '2023-12-15' }));
      expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(expect.objectContaining({ oldest: '2024-12-01', newest: '2024-12-15', groupBy: 'week' }));
      expect(result.days).toBeUndefined();
      expect(mockIntervalsClient.getPlannedEvents).not.toHaveBeenCalled();
    });
  });

  describe('getWorkoutDetails', () => {
    const mockWorkoutDetails: NormalizedWorkout = {
      id: 'i12345',
      start_time: '2024-12-10T10:00:00+00:00',
      activity_type: 'Cycling',
      name: 'Morning Ride',
      duration: '1:00:00',
      distance: '30.5 km',
      tss: 85,
      source: 'intervals.icu',
      intervals_icu_url: 'https://intervals.icu/activities/i12345',
      // Power model estimates
      pm_cp: 250,
      pm_w_prime: 15000,
      pm_pmax: 900,
      pm_ftp: 270,
      pm_ftp_secs: 1200,
      pm_ftp_watts: 285,
      // Rolling fitness
      rolling_ftp: 275,
      rolling_ftp_delta: 5,
      // Interval summary
      interval_summary: ['2x 5m 300w', '3x 10m 250w'],
      // Load breakdown
      power_load: 85,
      hr_load: 80,
      // Z2 metrics
      power_hr_z2: 1.35,
      power_hr_z2_time: '0:30:00',
      cadence_z2: 90,
      // Compliance
      compliance: 95,
    };

    it('should fetch workout details for activity with matched Whoop data', async () => {
      vi.mocked(mockIntervalsClient.getActivity).mockResolvedValue(mockWorkoutDetails);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([
        {
          id: 'whoop-1',
          start_time: '2024-12-10T10:01:00Z',
          end_time: '2024-12-10T11:00:00Z',
          activity_type: 'Cycling',
          duration: '0:59:00',
          strain_score: 12.5,
          average_heart_rate: 145,
          max_heart_rate: 175,
          calories: '650 kcal',
        },
      ]);

      const result = await tools.getWorkoutDetails('i12345');

      expect(result.id).toBe('i12345');
      expect(result.pm_cp).toBe(250);
      expect(result.pm_w_prime).toBe(15000);
      expect(result.rolling_ftp).toBe(275);
      expect(result.interval_summary).toEqual(['2x 5m 300w', '3x 10m 250w']);
      expect(result.power_hr_z2).toBe(1.35);
      expect(result.compliance).toBe(95);
      expect(result.whoop?.strain_score).toBe(12.5);
      expect(mockIntervalsClient.getActivity).toHaveBeenCalledWith('i12345');
      expect(mockWhoopClient.getWorkouts).toHaveBeenCalledWith('2024-12-10', '2024-12-10');
    });

    it("adds Garmin's Training Effect and per-activity detail when Garmin is connected", async () => {
      vi.mocked(mockIntervalsClient.getActivity).mockResolvedValue(mockWorkoutDetails);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);
      const garmin = {
        getActivities: vi.fn().mockResolvedValue([
          { id: '99', start_time: '2024-12-10T10:00:30Z', activity_type: 'Cycling', training_effect: { aerobic: 3.6, label: 'Tempo' } },
        ]),
        getActivityDetail: vi.fn().mockResolvedValue({ stamina: { start: '93%', end: '70%', min: '68%' } }),
      };
      const withGarmin = new HistoricalTools(mockIntervalsClient, mockWhoopClient, null, garmin as never);

      const result = await withGarmin.getWorkoutDetails('i12345');

      expect(garmin.getActivities).toHaveBeenCalledWith('2024-12-10', '2024-12-10');
      expect(garmin.getActivityDetail).toHaveBeenCalledWith('99');
      expect(result.garmin).toEqual({
        activity_id: '99',
        training_effect: { aerobic: 3.6, label: 'Tempo' },
        stamina: { start: '93%', end: '70%', min: '68%' },
        url: 'https://connect.garmin.com/modern/activity/99',
      });
    });

    it('should return workout details without optional fields', async () => {
      const minimalWorkout: NormalizedWorkout = {
        id: 'i12346',
        start_time: '2024-12-11T08:00:00+00:00',
        activity_type: 'Running',
        duration: '0:45:00',
        source: 'intervals.icu',
      };
      vi.mocked(mockIntervalsClient.getActivity).mockResolvedValue(minimalWorkout);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);

      const result = await tools.getWorkoutDetails('i12346');

      expect(result.id).toBe('i12346');
      expect(result.pm_cp).toBeUndefined();
      expect(result.interval_summary).toBeUndefined();
      expect(result.compliance).toBeUndefined();
      expect(result.whoop).toBeNull();
    });

    it('should return null whoop when Whoop is not configured', async () => {
      const toolsNoWhoop = new HistoricalTools(mockIntervalsClient, null);
      vi.mocked(mockIntervalsClient.getActivity).mockResolvedValue(mockWorkoutDetails);

      const result = await toolsNoWhoop.getWorkoutDetails('i12345');

      expect(result.whoop).toBeNull();
      expect(mockWhoopClient.getWorkouts).not.toHaveBeenCalled();
    });

    it('should propagate errors from client', async () => {
      vi.mocked(mockIntervalsClient.getActivity).mockRejectedValue(new Error('Activity not found'));

      await expect(tools.getWorkoutDetails('invalid-id')).rejects.toThrow('Activity not found');
    });
  });

  describe('getPowerCurve', () => {
    const mockPowerCurveActivities: ActivityPowerCurve[] = [
      {
        activity_id: 'i12345',
        date: '2024-12-10',
        weight_kg: 75,
        curve: [
          { duration_seconds: 5, duration_label: '5s', watts: 900, watts_per_kg: 12 },
          { duration_seconds: 30, duration_label: '30s', watts: 600, watts_per_kg: 8 },
          { duration_seconds: 60, duration_label: '1min', watts: 450, watts_per_kg: 6 },
          { duration_seconds: 300, duration_label: '5min', watts: 350, watts_per_kg: 4.67 },
          { duration_seconds: 1200, duration_label: '20min', watts: 300, watts_per_kg: 4 },
          { duration_seconds: 3600, duration_label: '60min', watts: 270, watts_per_kg: 3.6 },
          { duration_seconds: 7200, duration_label: '2hr', watts: 240, watts_per_kg: 3.2 },
        ],
      },
    ];

    it('should fetch power curve with summary', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: mockPowerCurveActivities,
      });

      const result = await tools.getPowerCurve({
        oldest: '2024-12-01',
        newest: '2024-12-15',
      });

      expect(result.period).toEqual({ start_date: '2024-12-01', end_date: '2024-12-15', days: 15 });
      expect(result.sport).toBe('cycling');
      expect(result.activity_count).toBe(1);
      expect(result.summary.best_5s).toBeDefined();
      expect(result.summary.best_5s?.power).toBe('900 W');
      expect(result.summary.best_20min?.power).toBe('300 W');
      expect(result.summary.estimated_ftp).toBe('285 W'); // 300 * 0.95
    });

    it('adds the model fit for the range', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: mockPowerCurveActivities,
      });
      vi.mocked(mockIntervalsClient.getAthleteCurve).mockResolvedValue({
        start_date: '2024-12-01',
        end_date: '2024-12-15',
        power_models: [
          { type: 'MORTON_3P', criticalPower: 281, wPrime: 18450, pMax: 1010, ftp: 270 },
          { type: 'ECP' }, // nothing fitted: left out
        ],
        pace_models: [],
      });

      const result = await tools.getPowerCurve({ oldest: '2024-12-01', newest: '2024-12-15' });

      expect(mockIntervalsClient.getAthleteCurve).toHaveBeenCalledWith('power', 'r.2024-12-01.2024-12-15', 'Ride', { gap: undefined, points: true });
      expect(result.models).toEqual([
        { model: 'Morton (3-parameter)', critical_power: '281 W', w_prime: '18 kJ', pmax: '1010 W', ftp: '270 W' },
      ]);
    });

    it('omits the model fit when it cannot be fetched', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({ durations: [300], activities: [] });
      vi.mocked(mockIntervalsClient.getAthleteCurve).mockRejectedValue(new Error('boom'));

      const result = await tools.getPowerCurve({ oldest: '2024-12-01' });

      expect(result.models).toBeUndefined();
    });

    it('covers the current season, clamped to today', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({ durations: [300], activities: [] });
      vi.mocked(mockIntervalsClient.getAthleteCurve).mockResolvedValue({
        start_date: '2024-11-04',
        end_date: '2025-11-02',
        power_models: [{ type: 'MS_2P', criticalPower: 275 }],
        pace_models: [],
      });

      const result = await tools.getPowerCurve({ season: 'current' });

      expect(mockIntervalsClient.getAthleteCurve).toHaveBeenCalledTimes(1);
      expect(mockIntervalsClient.getAthleteCurve).toHaveBeenCalledWith('power', 's0', 'Ride', { gap: undefined, points: true });
      expect(mockIntervalsClient.getPowerCurves).toHaveBeenCalledWith('2024-11-04', '2024-12-15', 'Ride', expect.any(Array));
      expect(result.season).toBe('current');
      expect(result.period.start_date).toBe('2024-11-04');
      expect(result.models?.[0].critical_power).toBe('275 W');
    });

    it('explains when there is no such season', async () => {
      vi.mocked(mockIntervalsClient.getAthleteCurve).mockResolvedValue(null);
      await expect(tools.getPowerCurve({ season: 'previous' })).rejects.toThrow('no previous season');
    });

    it('requires oldest or season', async () => {
      await expect(tools.getPowerCurve({})).rejects.toThrow('oldest');
    });

    it('should parse natural language dates', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: mockPowerCurveActivities,
      });

      await tools.getPowerCurve({
        oldest: '90 days ago',
      });

      expect(mockIntervalsClient.getPowerCurves).toHaveBeenCalledWith(
        '2024-09-16',
        '2024-12-15',
        'Ride',
        [5, 30, 60, 300, 1200, 3600, 7200]
      );
    });

    it('returns the best at each custom duration, and keeps the standard summary', async () => {
      const durations = [5, 10, 30, 60, 120, 300, 1200, 3600, 7200];
      const at = (secs: number, watts: number) => ({ duration_seconds: secs, duration_label: '', watts, watts_per_kg: watts / 75 });
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({
        durations,
        activities: [
          { activity_id: 'i1', date: '2024-12-02', weight_kg: 75, curve: durations.map((d) => at(d, d === 120 ? 420 : d === 1200 ? 300 : 500)) },
          { activity_id: 'i2', date: '2024-12-09', weight_kg: 75, curve: durations.map((d) => at(d, d === 120 ? 450 : 0)) },
        ],
      });

      const result = await tools.getPowerCurve({ oldest: '2024-12-01', durations: [120, 10, 9999] });

      // The defaults are fetched too, merged in order.
      expect(mockIntervalsClient.getPowerCurves).toHaveBeenCalledWith('2024-12-01', '2024-12-15', 'Ride', [5, 10, 30, 60, 120, 300, 1200, 3600, 7200, 9999]);
      expect(result.bests).toEqual([
        { duration: '2min', power: '450 W', power_to_weight: '6.0 W/kg', activity_id: 'i2', date: '2024-12-09' },
        { duration: '10s', power: '500 W', power_to_weight: '6.7 W/kg', activity_id: 'i1', date: '2024-12-02' },
        // Asked for, but not in what came back: listed with no power.
        { duration: '2hr 46min' },
      ]);
      expect(result.summary.estimated_ftp).toBe('285 W');
    });

    it('leaves bests out when no custom durations were asked for', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({ durations: [5, 30, 60, 300, 1200, 3600, 7200], activities: mockPowerCurveActivities });
      const result = await tools.getPowerCurve({ oldest: '2024-12-01' });
      expect(result).not.toHaveProperty('bests');
    });

    it('refuses half a comparison period instead of skipping the comparison', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({ durations: [5], activities: [] });
      await expect(tools.getPowerCurve({ oldest: '2024-12-01', compare_to_oldest: '2024-11-01' })).rejects.toThrow(
        'Pass both compare_to_oldest and compare_to_newest'
      );
    });

    it('should include comparison when compare_to params provided', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves)
        .mockResolvedValueOnce({
          durations: [5, 30, 60, 300, 1200, 3600, 7200],
          activities: mockPowerCurveActivities,
        })
        .mockResolvedValueOnce({
          durations: [5, 30, 60, 300, 1200, 3600, 7200],
          activities: [
            {
              ...mockPowerCurveActivities[0],
              curve: mockPowerCurveActivities[0].curve.map((p) => ({
                ...p,
                watts: p.watts - 20,
                watts_per_kg: p.watts_per_kg - 0.2,
              })),
            },
          ],
        });

      const result = await tools.getPowerCurve({
        oldest: '2024-12-01',
        newest: '2024-12-15',
        compare_to_oldest: '2024-11-01',
        compare_to_newest: '2024-11-15',
      });

      expect(result.comparison).toBeDefined();
      expect(result.comparison?.previous_period).toEqual({ start_date: '2024-11-01', end_date: '2024-11-15', days: 15 });
      expect(result.comparison?.changes.length).toBeGreaterThan(0);
      expect(result.comparison?.changes[0].improved).toBe(true);
    });

    it('should handle empty activities', async () => {
      vi.mocked(mockIntervalsClient.getPowerCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: [],
      });

      const result = await tools.getPowerCurve({
        oldest: '2024-12-01',
      });

      expect(result.activity_count).toBe(0);
      expect(result.summary.best_5s).toBeNull();
      expect(result.summary.estimated_ftp).toBeNull();
    });
  });

  describe('getPaceCurve', () => {
    const mockRunningPaceActivities: ActivityPaceCurve[] = [
      {
        activity_id: 'i12346',
        date: '2024-12-10',
        weight_kg: 75,
        curve: [
          { distance_meters: 400, distance_label: '400m', time_seconds: 90, pace: '3:45/km' },
          { distance_meters: 1000, distance_label: '1km', time_seconds: 240, pace: '4:00/km' },
          { distance_meters: 1609, distance_label: 'mile', time_seconds: 400, pace: '4:08/km' },
          { distance_meters: 5000, distance_label: '5km', time_seconds: 1200, pace: '4:00/km' },
        ],
      },
    ];

    it('should fetch running pace curve with summary', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({
        distances: [400, 1000, 1609, 5000],
        gap_adjusted: false,
        activities: mockRunningPaceActivities,
      });

      const result = await tools.getPaceCurve({
        oldest: '2024-12-01',
        sport: 'running',
      });

      expect(result.period.start_date).toBe('2024-12-01');
      expect(result.sport).toBe('running');
      expect(result.gap_adjusted).toBe(false);
      expect(result.summary.best_400m).toBeDefined();
      expect(result.summary.best_400m?.time).toBe('0:01:30');
      expect(result.summary.best_1km?.pace).toBe('4:00/km');
    });

    it('adds the critical-speed model as a pace', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({ distances: [5000], gap_adjusted: true, activities: [] });
      vi.mocked(mockIntervalsClient.getAthleteCurve).mockResolvedValue({
        power_models: [],
        pace_models: [{ type: 'CS', criticalSpeed: 4, dPrime: 180.4, r2: 0.9912 }],
      });

      const result = await tools.getPaceCurve({ oldest: '2024-12-01', newest: '2024-12-15', sport: 'running', gap: true });

      expect(mockIntervalsClient.getAthleteCurve).toHaveBeenCalledWith('pace', 'r.2024-12-01.2024-12-15', 'Run', { gap: true, points: true });
      // 4 m/s = 250 s/km
      expect(result.models).toEqual([{ model: 'Critical speed', critical_pace: '4:10/km', d_prime: '180 m', fit_r2: 0.991 }]);
    });

    it('should fetch swimming pace curve', async () => {
      const mockSwimmingActivities: ActivityPaceCurve[] = [
        {
          activity_id: 'i12347',
          date: '2024-12-10',
          weight_kg: 75,
          curve: [
            { distance_meters: 100, distance_label: '100m', time_seconds: 90, pace: '1:30/100m' },
            { distance_meters: 200, distance_label: '200m', time_seconds: 200, pace: '1:40/100m' },
          ],
        },
      ];

      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({
        distances: [100, 200],
        gap_adjusted: false,
        activities: mockSwimmingActivities,
      });

      const result = await tools.getPaceCurve({
        oldest: '2024-12-01',
        sport: 'swimming',
      });

      expect(result.sport).toBe('swimming');
      expect(result.summary.best_100m).toBeDefined();
      expect(result.summary.best_100m?.time).toBe('0:01:30');
      // Running-specific fields should not be in swimming response
      expect(result.summary.best_1km).toBeUndefined();
      expect(result.summary.best_5km).toBeUndefined();
      // 400 m / 800 m are swim distances too; null here because the curve lacks them.
      expect(result.summary.best_400m).toBeNull();
      expect(result.summary.best_800m).toBeNull();
    });

    it('matches the closest distance, not the first one near it', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({
        distances: [1600, 1609],
        gap_adjusted: false,
        activities: [{
          activity_id: 'i1', date: '2024-12-10', weight_kg: 75,
          curve: [
            { distance_meters: 1600, distance_label: '1600m', time_seconds: 400, pace: '4:10/km' },
            { distance_meters: 1609, distance_label: '1 mile', time_seconds: 403, pace: '4:10/km' },
          ],
        }],
      });

      const result = await tools.getPaceCurve({ oldest: '2024-12-01', sport: 'running', distances: [1600, 1609] });

      expect(result.summary.best_mile?.time).toBe('0:06:43');
      expect(result.bests?.map((b) => b.time)).toEqual(['0:06:40', '0:06:43']);
    });

    it('rejects a comparison range that ends before it starts', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({ distances: [], gap_adjusted: false, activities: [] });

      await expect(
        tools.getPaceCurve({ oldest: '2024-12-01', sport: 'running', compare_to_oldest: '2024-11-30', compare_to_newest: '2024-11-01' })
      ).rejects.toMatchObject({ parameterName: 'compare_to_oldest' });
    });

    it('reports swim 400 m and 800 m bests from the default distances', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({
        distances: [400, 800],
        gap_adjusted: false,
        activities: [
          {
            activity_id: 'i1',
            date: '2024-12-10',
            weight_kg: 75,
            curve: [
              { distance_meters: 400, distance_label: '400m', time_seconds: 380, pace: '1:35/100m' },
              { distance_meters: 800, distance_label: '800m', time_seconds: 790, pace: '1:39/100m' },
            ],
          },
        ],
      });

      const result = await tools.getPaceCurve({ oldest: '2024-12-01', sport: 'swimming' });

      expect(result.summary.best_400m?.time).toBe('0:06:20');
      expect(result.summary.best_800m?.time).toBe('0:13:10');
    });

    it('should use GAP when specified for running', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves).mockResolvedValue({
        distances: [400, 1000],
        gap_adjusted: true,
        activities: mockRunningPaceActivities,
      });

      const result = await tools.getPaceCurve({
        oldest: '2024-12-01',
        sport: 'running',
        gap: true,
      });

      expect(result.gap_adjusted).toBe(true);
      expect(mockIntervalsClient.getPaceCurves).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'Run',
        expect.any(Array),
        true
      );
    });

    it('should include comparison when compare_to params provided', async () => {
      vi.mocked(mockIntervalsClient.getPaceCurves)
        .mockResolvedValueOnce({
          distances: [400, 1000],
          gap_adjusted: false,
          activities: mockRunningPaceActivities,
        })
        .mockResolvedValueOnce({
          distances: [400, 1000],
          gap_adjusted: false,
          activities: [
            {
              ...mockRunningPaceActivities[0],
              curve: mockRunningPaceActivities[0].curve.map((p) => ({
                ...p,
                time_seconds: p.time_seconds + 10, // Slower previous period
              })),
            },
          ],
        });

      const result = await tools.getPaceCurve({
        oldest: '2024-12-01',
        sport: 'running',
        compare_to_oldest: '2024-11-01',
        compare_to_newest: '2024-11-15',
      });

      expect(result.comparison).toBeDefined();
      expect(result.comparison?.changes[0].improved).toBe(true); // Faster now
      // Unit-in-value strings, current 90 s vs previous 100 s
      expect(result.comparison?.changes[0]).toMatchObject({
        current_time: '0:01:30',
        previous_time: '0:01:40',
        change_time: '-0:00:10',
      });
    });
  });

  describe('getHRCurve', () => {
    const mockHRActivities: ActivityHRCurve[] = [
      {
        activity_id: 'i12348',
        date: '2024-12-10',
        curve: [
          { duration_seconds: 5, duration_label: '5s', bpm: 190 },
          { duration_seconds: 30, duration_label: '30s', bpm: 185 },
          { duration_seconds: 60, duration_label: '1min', bpm: 180 },
          { duration_seconds: 300, duration_label: '5min', bpm: 170 },
          { duration_seconds: 1200, duration_label: '20min', bpm: 165 },
          { duration_seconds: 3600, duration_label: '60min', bpm: 155 },
          { duration_seconds: 7200, duration_label: '2hr', bpm: 145 },
        ],
      },
    ];

    it('should fetch HR curve with summary', async () => {
      vi.mocked(mockIntervalsClient.getHRCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: mockHRActivities,
      });

      const result = await tools.getHRCurve({
        oldest: '2024-12-01',
      });

      expect(result.period.start_date).toBe('2024-12-01');
      expect(result.sport).toBeNull(); // No sport filter
      expect(result.summary.max_5s?.hr).toBe('190 bpm');
      expect(result.summary.max_20min?.hr).toBe('165 bpm');
    });

    it("doesn't chart the ride curve for a season across all sports", async () => {
      vi.mocked(mockIntervalsClient.getHRCurves).mockResolvedValue({ durations: [5, 30, 60, 300, 1200, 3600, 7200], activities: mockHRActivities });
      // The season's dates are read from the ride curve, which has points.
      vi.mocked(mockIntervalsClient.getAthleteCurve).mockResolvedValue({
        start_date: '2024-11-01',
        end_date: '2024-12-15',
        power_models: [],
        pace_models: [],
        points: { x: [5, 60], y: [190, 180], activity_ids: ['i1', 'i1'] },
      } as never);

      const result = await tools.getHRCurve({ season: 'current' });

      expect(mockIntervalsClient.getHRCurves).toHaveBeenCalledWith('2024-11-01', '2024-12-15', undefined, expect.any(Array));
      expect(getViewData(result)).toBeUndefined();
    });

    it('should filter by sport', async () => {
      vi.mocked(mockIntervalsClient.getHRCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: mockHRActivities,
      });

      const result = await tools.getHRCurve({
        oldest: '2024-12-01',
        sport: 'cycling',
      });

      expect(result.sport).toBe('cycling');
      expect(mockIntervalsClient.getHRCurves).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'Ride',
        expect.any(Array)
      );
    });

    it('should include comparison when compare_to params provided', async () => {
      vi.mocked(mockIntervalsClient.getHRCurves)
        .mockResolvedValueOnce({
          durations: [5, 30, 60, 300, 1200, 3600, 7200],
          activities: mockHRActivities,
        })
        .mockResolvedValueOnce({
          durations: [5, 30, 60, 300, 1200, 3600, 7200],
          activities: [
            {
              ...mockHRActivities[0],
              curve: mockHRActivities[0].curve.map((p) => ({
                ...p,
                bpm: p.bpm - 5,
              })),
            },
          ],
        });

      const result = await tools.getHRCurve({
        oldest: '2024-12-01',
        compare_to_oldest: '2024-11-01',
        compare_to_newest: '2024-11-15',
      });

      expect(result.comparison).toBeDefined();
      expect(result.comparison?.changes[0].change_hr).toBe('5 bpm'); // 190 - 185
    });

    it('should handle empty activities', async () => {
      vi.mocked(mockIntervalsClient.getHRCurves).mockResolvedValue({
        durations: [5, 30, 60, 300, 1200, 3600, 7200],
        activities: [],
      });

      const result = await tools.getHRCurve({
        oldest: '2024-12-01',
      });

      expect(result.activity_count).toBe(0);
      expect(result.summary.max_5s).toBeNull();
    });
  });

  describe('error handling across methods', () => {
    it('should handle Whoop errors gracefully in getActivityHistory', async () => {
      const mockWorkouts: NormalizedWorkout[] = [
        {
          id: '1',
          start_time: '2024-12-10T10:00:00+00:00',
          activity_type: 'Cycling',
          duration: '1:00:00',
          source: 'intervals.icu',
        },
      ];

      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockWorkouts);
      vi.mocked(mockWhoopClient.getWorkouts).mockRejectedValue(new Error('Whoop API down'));

      // Should not throw, just return workouts without Whoop data
      const result = await tools.getActivityHistory({
        oldest: '2024-12-01',
      });

      expect(result.workouts).toHaveLength(1);
      expect(result.workouts[0].whoop).toBeNull();
    });
  });

  describe('getWorkoutDetailsResponse', () => {
    const workout: NormalizedWorkout = {
      id: 'i1',
      start_time: '2024-12-10T10:00:00+00:00',
      activity_type: 'Cycling',
      source: 'intervals.icu',
    };

    beforeEach(() => {
      vi.mocked(mockIntervalsClient.getActivity).mockResolvedValue(workout);
      vi.mocked(mockWhoopClient.getWorkouts).mockResolvedValue([]);
    });

    it('returns only the workout by default', async () => {
      const result = await tools.getWorkoutDetailsResponse({ activity_id: 'i1' });

      expect(result.workout.id).toBe('i1');
      expect(result.segment).toBeUndefined();
      expect(result.power_hr).toBeUndefined();
      expect(mockIntervalsClient.getActivitySegment).not.toHaveBeenCalled();
      expect(mockIntervalsClient.getActivityPowerVsHR).not.toHaveBeenCalled();
    });

    it("gives the time now in the athlete's timezone", async () => {
      vi.mocked(mockIntervalsClient.getAthleteTimezone).mockResolvedValue('America/Denver');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-14T02:00:00Z'));
      try {
        const result = await tools.getWorkoutDetailsResponse({ activity_id: 'i1' });
        expect(result.current_time).toBe('2026-12-13T19:00:00-07:00');
      } finally {
        vi.useRealTimers();
      }
    });

    it('adds a segment and power vs HR when asked', async () => {
      vi.mocked(mockIntervalsClient.getActivitySegment).mockResolvedValue({
        start_time: '1:40:00', end_time: '2:00:00', duration: '0:20:00', average_power: '250 W',
      } as never);
      vi.mocked(mockIntervalsClient.getActivityPowerVsHR).mockResolvedValue({ power_hr: 1.5, decoupling: '4.0%' });

      const result = await tools.getWorkoutDetailsResponse({ activity_id: 'i1', last_minutes: 20, include_power_hr: true });

      expect(mockIntervalsClient.getActivitySegment).toHaveBeenCalledWith('i1', expect.objectContaining({ last_minutes: 20 }));
      expect(mockIntervalsClient.getActivityPowerVsHR).toHaveBeenCalledWith('i1', 'Cycling');
      expect(result.segment?.average_power).toBe('250 W');
      expect(result.power_hr).toEqual({ power_hr: 1.5, decoupling: '4.0%' });
    });
  });

  describe('getActivityStreams', () => {
    const time = Array.from({ length: 1201 }, (_, i) => i); // 20 minutes at 1 Hz
    const watts = time.map((t) => (t < 600 ? 200 : 300));
    const heartrate = time.map((t) => (t === 5 ? null : 140));

    beforeEach(() => {
      vi.mocked(mockIntervalsClient.getActivityStreamMetadata).mockResolvedValue({
        type: 'Ride',
        name: 'Tempo',
        stream_types: ['time', 'watts', 'heartrate', 'latlng'],
      });
      vi.mocked(mockIntervalsClient.getActivityStreams).mockResolvedValue([
        { type: 'time', data: time },
        { type: 'watts', data: watts },
        { type: 'heartrate', data: heartrate },
      ]);
    });

    it('averages a window into the requested number of points', async () => {
      const result = await tools.getActivityStreams({
        activity_id: 'i1',
        channels: ['power', 'heart_rate', 'altitude'],
        from_minute: 5,
        to_minute: 15,
        points: 2,
      });

      expect(mockIntervalsClient.getActivityStreams).toHaveBeenCalledWith('i1', ['watts', 'heartrate']);
      expect(result.activity_type).toBe('Cycling');
      expect(result.window).toEqual({ start: '0:05:00', end: '0:15:00', duration: '0:10:00' });
      expect(result.points).toBe(2);
      expect(result.channels.map((c) => c.name)).toEqual(['elapsed_time', 'power', 'heart_rate']);
      // 601 samples in two buckets: [300..599] and [600..900]
      expect(result.channels[0].values).toEqual([300, 600]);
      expect(result.channels[1].values).toEqual([200, 300]);
      expect(result.available_channels).toEqual(['power', 'heart_rate', 'position']);
      expect(result.unavailable_channels).toEqual(['altitude']);
    });

    it('returns every sample for short windows with every_second', async () => {
      const result = await tools.getActivityStreams({ activity_id: 'i1', channels: ['heart_rate'], to_minute: 0.2, every_second: true });

      expect(result.points).toBe(13);
      // The dropout at 5 s stays as a null in place
      expect(result.channels[1].values[5]).toBeNull();
      expect(result.channels[1].values[6]).toBe(140);
    });

    it('refuses every_second on long windows', async () => {
      await expect(tools.getActivityStreams({ activity_id: 'i1', every_second: true })).rejects.toThrow('10 minutes');
    });

    it('refuses Strava imports', async () => {
      vi.mocked(mockIntervalsClient.getActivityStreamMetadata).mockResolvedValue({
        unavailable_reason: 'STRAVA activities are not available via the API',
      });
      await expect(tools.getActivityStreams({ activity_id: 'i1' })).rejects.toThrow('STRAVA');
    });

    it('defaults to the standard channels the activity recorded', async () => {
      const result = await tools.getActivityStreams({ activity_id: 'i1' });

      expect(mockIntervalsClient.getActivityStreams).toHaveBeenCalledWith('i1', ['watts', 'heartrate']);
      expect(result.unavailable_channels).toBeUndefined();
      expect(result.points).toBe(300);
    });
  });

  describe('getActivityTotals', () => {
    const mockActivities: NormalizedWorkout[] = [
      {
        id: '1',
        start_time: '2024-12-10T10:00:00+00:00',
        activity_type: 'Cycling',
        duration: '2:00:00',
        distance: '60.5 km',
        elevation_gain: '800 m',
        tss: 120,
        calories: '1200 kcal',
        work: '1500 kJ',
        coasting_time: '0:15:00',
        source: 'intervals.icu',
        hr_zones: [
          { name: 'Recovery', low_hr: '0 bpm', high_hr: '120 bpm', time_in_zone: '0:30:00' },
          { name: 'Endurance', low_hr: '120 bpm', high_hr: '145 bpm', time_in_zone: '1:00:00' },
          { name: 'Tempo', low_hr: '145 bpm', high_hr: '160 bpm', time_in_zone: '0:30:00' },
        ],
        power_zones: [
          { name: 'Recovery', low_pct: '0%', high_pct: '55%', low_power: '0 W', high_power: '140 W', time_in_zone: '0:20:00' },
          { name: 'Endurance', low_pct: '55%', high_pct: '75%', low_power: '140 W', high_power: '190 W', time_in_zone: '1:10:00' },
          { name: 'Tempo', low_pct: '75%', high_pct: '90%', low_power: '190 W', high_power: '230 W', time_in_zone: '0:30:00' },
        ],
      },
      {
        id: '2',
        start_time: '2024-12-12T08:00:00+00:00',
        activity_type: 'Running',
        duration: '0:45:00',
        distance: '8.5 km',
        elevation_gain: '100 m',
        tss: 60,
        calories: '500 kcal',
        work: '0 kJ',
        source: 'intervals.icu',
        hr_zones: [
          { name: 'Recovery', low_hr: '0 bpm', high_hr: '130 bpm', time_in_zone: '0:10:00' },
          { name: 'Endurance', low_hr: '130 bpm', high_hr: '155 bpm', time_in_zone: '0:35:00' },
        ],
        pace_zones: [
          { name: 'Recovery', low_pct: '0%', high_pct: '75%', slow_pace: '6:00/km', fast_pace: '5:20/km', time_in_zone: '0:15:00' },
          { name: 'Endurance', low_pct: '75%', high_pct: '90%', slow_pace: '5:20/km', fast_pace: '4:40/km', time_in_zone: '0:30:00' },
        ],
      },
      {
        id: '3',
        start_time: '2024-12-13T09:00:00+00:00',
        activity_type: 'Cycling',
        duration: '1:30:00',
        distance: '45.0 km',
        elevation_gain: '600 m',
        tss: 90,
        calories: '900 kcal',
        work: '1100 kJ',
        coasting_time: '0:10:00',
        source: 'intervals.icu',
        hr_zones: [
          { name: 'Recovery', low_hr: '0 bpm', high_hr: '120 bpm', time_in_zone: '0:20:00' },
          { name: 'Endurance', low_hr: '120 bpm', high_hr: '145 bpm', time_in_zone: '0:50:00' },
          { name: 'Tempo', low_hr: '145 bpm', high_hr: '160 bpm', time_in_zone: '0:20:00' },
        ],
        power_zones: [
          { name: 'Recovery', low_pct: '0%', high_pct: '55%', low_power: '0 W', high_power: '140 W', time_in_zone: '0:15:00' },
          { name: 'Endurance', low_pct: '55%', high_pct: '75%', low_power: '140 W', high_power: '190 W', time_in_zone: '0:55:00' },
          { name: 'Tempo', low_pct: '75%', high_pct: '90%', low_power: '190 W', high_power: '230 W', time_in_zone: '0:20:00' },
        ],
      },
    ];

    it('should aggregate activity totals for a date range', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
      });

      expect(result.period.start_date).toBe('2024-12-01');
      expect(result.period.end_date).toBe('2024-12-15');
      expect(result.period.days).toBe(15);
      expect(result.period.active_days).toBe(3); // 3 unique dates

      // Check totals
      expect(result.totals.activities).toBe(3);
      expect(result.totals.duration).toBe('4:15:00'); // 2:00 + 0:45 + 1:30
      expect(result.totals.distance).toBe('114.0 km'); // 60.5 + 8.5 + 45 = 114
      expect(result.totals.climbing).toBe('1500 m'); // 800 + 100 + 600
      expect(result.totals.load).toBe(270); // 120 + 60 + 90
      expect(result.totals.calories).toBe('2600 kcal'); // 1200 + 500 + 900
      // Mock activities use the new `work: "X kJ"` field shape
      expect(result.totals.work).toBe('2600 kJ');
      expect(result.totals.coasting).toBe('0:25:00'); // 0:15 + 0:10

      // Zones are per-sport, not aggregated at the top level
      expect((result.totals as any).zones).toBeUndefined();

      // Check by_sport breakdown
      expect(result.by_sport.cycling).toBeDefined();
      expect(result.by_sport.running).toBeDefined();
      expect(result.by_sport.cycling.activities).toBe(2);
      expect(result.by_sport.running.activities).toBe(1);

      // Verify skipExpensiveCalls was passed
      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-12-01',
        '2024-12-15',
        undefined,
        { skipExpensiveCalls: true }
      );
    });

    describe('with Intervals.icu totals', () => {
      const stravaRun: NormalizedWorkout = {
        id: 's1',
        start_time: '2024-12-14T07:00:00+00:00',
        activity_type: 'Running',
        name: 'Strava run',
        source: 'strava',
        unavailable: true,
        unavailable_reason: 'STRAVA activities are not available via the API',
      };

      const row = (activities: number, fields: Record<string, number>) => ({
        totals: {
          activities,
          activity: Object.fromEntries(
            Object.entries(fields).map(([k, total]) => [k, { count: activities, total }])
          ),
        },
      });

      it('uses Intervals.icu totals so Strava imports are counted', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([...mockActivities, stravaRun]);
        vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ type }) => {
          if (type === 'Run') {
            // 0:45 run + 1:00 Strava run; 8.5 km + 10 km
            return row(2, { moving_time: 6300, distance: 18500, icu_training_load: 110, calories: 1100, total_elevation_gain: 150 });
          }
          if (type === 'Ride') {
            return row(2, { moving_time: 12600, distance: 105500, icu_training_load: 210, calories: 2100, total_elevation_gain: 1400, icu_joules: 2600000, coasting_time: 1500 });
          }
          return row(4, { moving_time: 18900, distance: 124000, icu_training_load: 320, calories: 3200, total_elevation_gain: 1550, icu_joules: 2600000, coasting_time: 1500 });
        });

        const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15' });

        expect(result.totals.activities).toBe(4);
        expect(result.totals.duration).toBe('5:15:00');
        expect(result.totals.distance).toBe('124.0 km');
        expect(result.totals.load).toBe(320);
        expect(result.totals.activities_without_zones).toBe(1);

        expect(result.by_sport.running.activities).toBe(2);
        expect(result.by_sport.running.duration).toBe('1:45:00');
        expect(result.by_sport.running.distance).toBe('18.5 km');
        expect(result.by_sport.running.load).toBe(110);
        expect(result.by_sport.running.activities_without_zones).toBe(1);
        // Zones still come from the activities with detail
        expect(result.by_sport.running.zones.pace?.map((z) => z.time)).toEqual(['0:15:00', '0:30:00']);

        expect(result.by_sport.cycling.activities_without_zones).toBeUndefined();
        expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(
          expect.objectContaining({ oldest: '2024-12-01', newest: '2024-12-15', groupBy: 'all', type: undefined })
        );
      });

      it('falls back to the activity list when the totals cover different activities', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);
        // A sport-settings group wider than Domestique's sport: 3 activities, not 2
        vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ type }) =>
          type === 'Ride' ? row(3, { moving_time: 99999 }) : row(type ? 1 : 4, { moving_time: 99999 })
        );

        const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15' });

        // Ride totals rejected: the per-activity sum is kept
        expect(result.by_sport.cycling.duration).toBe('3:30:00');
        // Run totals match (1 activity) and are used
        expect(result.by_sport.running.duration).toBe('27:46:39');
        // Overall count (4) doesn't match the list (3): sum of the sports
        expect(result.totals.duration).toBe('31:16:39');
      });

      it('falls back to the activity list when the totals call fails', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);
        vi.mocked(mockIntervalsClient.getTotals).mockRejectedValue(new Error('boom'));

        const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15' });

        expect(result.totals.duration).toBe('4:15:00');
        expect(result.by_sport.cycling.duration).toBe('3:30:00');
      });

      it('adds wellness averages for the range', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);
        vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ wellnessFields }) =>
          wellnessFields?.length
            ? {
                totals: {
                  wellness: {
                    sleepSecs: { count: 14, avg: 26220 },
                    hrv: { count: 14, avg: 39.44 },
                    restingHR: { count: 14, avg: 49.3 },
                    weight: { count: 0 },
                  },
                },
              }
            : { totals: undefined }
        );

        const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15' });

        expect(result.wellness).toEqual({
          average_sleep: '7:17:00',
          average_hrv: '39 ms',
          average_resting_hr: '49 bpm',
        });
        expect(result.rows).toBeUndefined();
      });

      it('returns a row per week with group_by', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);
        vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ groupBy }) =>
          groupBy === 'week'
            ? {
                rows: [
                  { date: '2024-12-09', activities: 3, activity: { moving_time: { total: 15300 }, distance: { total: 114000 }, icu_training_load: { total: 270 } }, wellness: { hrv: { count: 7, avg: 41 } } },
                  { date: '2024-12-02', activities: 0, activity: {}, wellness: {} },
                ],
                totals: { wellness: { hrv: { count: 14, avg: 40 } } },
              }
            : { totals: undefined }
        );

        const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15', group_by: 'week' });

        expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(
          expect.objectContaining({ groupBy: 'week', wellnessFields: expect.arrayContaining(['hrv']) })
        );
        expect(result.rows).toEqual([
          { start_date: '2024-12-02', activities: 0, duration: '0:00:00', distance: '0.0 km', load: 0 },
          { start_date: '2024-12-09', activities: 3, duration: '4:15:00', distance: '114.0 km', load: 270, wellness: { average_hrv: '41 ms' } },
        ]);
        expect(result.wellness).toEqual({ average_hrv: '40 ms' });
      });

      it('sums rows over the selected sports', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);
        vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ groupBy, type }) =>
          groupBy === 'month' && type
            ? { rows: [{ date: '2024-12-01', activities: type === 'Ride' ? 2 : 1, activity: { moving_time: { total: type === 'Ride' ? 12600 : 2700 } } }] }
            : { totals: undefined, rows: [] }
        );

        const result = await tools.getActivityTotals({
          oldest: '2024-12-01',
          newest: '2024-12-15',
          sports: ['cycling', 'running'],
          group_by: 'month',
        });

        expect(result.rows).toEqual([
          { start_date: '2024-12-01', activities: 3, duration: '4:15:00', distance: '0.0 km', load: 0 },
        ]);
      });

      it('counts sports that share a settings group once per row', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
          { id: 'a', start_time: '2024-12-03T10:00:00+00:00', activity_type: 'Hiking', duration: '1:00:00', source: 'intervals.icu' },
          { id: 'b', start_time: '2024-12-10T10:00:00+00:00', activity_type: 'Skiing', duration: '2:00:00', source: 'intervals.icu' },
        ]);
        // Both types widen to one group, so each call returns both activities.
        vi.mocked(mockIntervalsClient.getTotals).mockImplementation(async ({ groupBy }) =>
          groupBy === 'week'
            ? { rows: ['2024-12-02', '2024-12-09'].map((date, i) => ({ date, activities: 1, activity: { moving_time: { total: 3600 * (i + 1) } } })) }
            : { totals: undefined }
        );

        const result = await tools.getActivityTotals({
          oldest: '2024-12-02', newest: '2024-12-15', sports: ['hiking', 'skiing'], group_by: 'week',
        });

        expect(result.rows).toMatchObject([
          { start_date: '2024-12-02', activities: 1, duration: '1:00:00' },
          { start_date: '2024-12-09', activities: 1, duration: '2:00:00' },
        ]);
      });

      it('sums per-sport totals when a sports filter is given', async () => {
        vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);
        vi.mocked(mockIntervalsClient.getTotals).mockResolvedValue(
          row(2, { moving_time: 12600, distance: 105500, icu_training_load: 210 })
        );

        const result = await tools.getActivityTotals({
          oldest: '2024-12-01',
          newest: '2024-12-15',
          sports: ['cycling'],
        });

        // The Ride totals, plus the wellness averages for the range
        expect(mockIntervalsClient.getTotals).toHaveBeenCalledTimes(2);
        expect(mockIntervalsClient.getTotals).toHaveBeenCalledWith(expect.objectContaining({ type: 'Ride' }));
        expect(result.totals.duration).toBe('3:30:00');
        expect(result.totals.distance).toBe('105.5 km');
        expect(result.totals.load).toBe(210);
      });
    });

    it('orders zones by their position in the zone list, not by name', async () => {
      // Names that a name-matching sort would scramble: HR "Aerobic" sorts
      // after "Anaerobic"; pace "Zone 5a" matches nothing.
      const hrNames = ['Recovery', 'Aerobic', 'Tempo', 'SubThreshold', 'SuperThreshold', 'Aerobic Capacity', 'Anaerobic'];
      const paceNames = ['Zone 1', 'Zone 2', 'Zone 3', 'Zone 4', 'Zone 5a', 'Zone 5b', 'Zone 5c'];
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
        {
          id: 'r1',
          start_time: '2024-12-10T10:00:00+00:00',
          activity_type: 'Running',
          duration: '0:07:00',
          source: 'intervals.icu',
          hr_zones: hrNames.map((name) => ({ name, low_hr: '0 bpm', time_in_zone: '0:01:00' })),
          pace_zones: paceNames.map((name) => ({ name, low_pct: '0%', time_in_zone: '0:01:00' })),
        },
      ]);

      const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15' });

      expect(result.by_sport.running.zones.heart_rate?.map((z) => z.name)).toEqual(hrNames);
      expect(result.by_sport.running.zones.pace?.map((z) => z.name)).toEqual(paceNames);
    });

    it('totals Sweet Spot time separately from power zones', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([
        { ...mockActivities[0], sweet_spot_time: '0:40:00' },
        { ...mockActivities[2], sweet_spot_time: '0:20:00' },
      ]);

      const result = await tools.getActivityTotals({ oldest: '2024-12-01', newest: '2024-12-15' });

      expect(result.by_sport.cycling.sweet_spot_time).toBe('1:00:00');
      expect(result.by_sport.cycling.zones.power?.map((z) => z.name)).toEqual(['Recovery', 'Endurance', 'Tempo']);
    });

    it('should filter by sports', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
        sports: ['cycling'],
      });

      expect(result.totals.activities).toBe(2); // Only cycling activities
      expect(result.by_sport.cycling).toBeDefined();
      expect(result.by_sport.running).toBeUndefined();
    });

    it('should parse natural language dates', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([]);

      await tools.getActivityTotals({
        oldest: '30 days ago',
      });

      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-11-15',
        '2024-12-15',
        undefined,
        { skipExpensiveCalls: true }
      );
    });

    it('should default newest to today', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([]);

      await tools.getActivityTotals({
        oldest: '2024-12-01',
      });

      expect(mockIntervalsClient.getActivities).toHaveBeenCalledWith(
        '2024-12-01',
        '2024-12-15',
        undefined,
        { skipExpensiveCalls: true }
      );
    });

    it('should handle empty activities', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue([]);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
      });

      expect(result.totals.activities).toBe(0);
      expect(result.totals.duration).toBe('0:00:00');
      expect(result.totals.distance).toBe('0.0 km');
      expect(result.totals.load).toBe(0);
      expect(result.period.active_days).toBe(0);
      expect(Object.keys(result.by_sport)).toHaveLength(0);
    });

    it('should calculate zone percentages correctly', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
      });

      // Check cycling power zones
      const cyclingPowerZones = result.by_sport.cycling.zones.power;
      expect(cyclingPowerZones).toBeDefined();
      expect(cyclingPowerZones!.length).toBe(3);

      // Total power zone time: (20+15) + (70+55) + (30+20) = 35 + 125 + 50 = 210 min = 3:30:00
      // Recovery: 35/210 = 16.7%
      // Endurance: 125/210 = 59.5%
      // Tempo: 50/210 = 23.8%
      const recoveryZone = cyclingPowerZones!.find((z) => z.name === 'Recovery');
      expect(recoveryZone).toBeDefined();
      expect(recoveryZone!.time).toBe('0:35:00');
      expect(recoveryZone!.percentage).toBe('16.7%');

      // Check running pace zones
      const runningPaceZones = result.by_sport.running.zones.pace;
      expect(runningPaceZones).toBeDefined();
      expect(runningPaceZones!.length).toBe(2);
    });

    it('should include coasting only for cycling', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
      });

      // Cycling should have coasting
      expect(result.by_sport.cycling.coasting).toBe('0:25:00');

      // Running should not have coasting
      expect(result.by_sport.running.coasting).toBeUndefined();
    });

    it('should format swimming distance in meters', async () => {
      const swimmingActivities: NormalizedWorkout[] = [
        {
          id: '4',
          start_time: '2024-12-14T07:00:00+00:00',
          activity_type: 'Swimming',
          duration: '0:30:00',
          distance: '1500 m',
          elevation_gain: '0 m',
          tss: 40,
          calories: '300 kcal',
          source: 'intervals.icu',
        },
      ];

      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(swimmingActivities);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
      });

      // Swimming distance should be in meters
      expect(result.by_sport.swimming.distance).toBe('1500 m');
    });

    it('should aggregate multiple sports correctly', async () => {
      vi.mocked(mockIntervalsClient.getActivities).mockResolvedValue(mockActivities);

      const result = await tools.getActivityTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
        sports: ['cycling', 'running'],
      });

      expect(result.totals.activities).toBe(3);
      expect(Object.keys(result.by_sport)).toHaveLength(2);

      // Cycling totals
      expect(result.by_sport.cycling.activities).toBe(2);
      expect(result.by_sport.cycling.duration).toBe('3:30:00'); // 2:00 + 1:30
      expect(result.by_sport.cycling.distance).toBe('105.5 km'); // 60.5 + 45 = 105.5

      // Running totals
      expect(result.by_sport.running.activities).toBe(1);
      expect(result.by_sport.running.duration).toBe('0:45:00');
      expect(result.by_sport.running.distance).toBe('8.5 km'); // 8.5
    });
  });
});
