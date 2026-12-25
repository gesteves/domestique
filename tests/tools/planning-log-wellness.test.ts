import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { IntervalsClient } from '../../src/clients/intervals.js';

vi.mock('../../src/clients/intervals.js');

describe('PlanningTools logWellness', () => {
  let tools: PlanningTools;
  let intervals: IntervalsClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-07T12:00:00Z'));
    intervals = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
    vi.mocked(intervals.getAthleteTimezone).mockResolvedValue('America/Denver');
    vi.mocked(intervals.getAthleteTimezoneStrict).mockResolvedValue('America/Denver');
    vi.mocked(intervals.updateWellness).mockResolvedValue({ id: '2026-05-07' } as never);
    vi.mocked(intervals.getWellnessRecord).mockResolvedValue({ id: '2026-05-07' });
    tools = new PlanningTools(intervals, null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('maps subjective scales and the heat score without reading the record', async () => {
    const result = await tools.logWellness({ soreness: 'high', mood: 'great', motivation: 'low', sleep_quality: 'poor', heat_adaptation_score: 75 });

    expect(intervals.getWellnessRecord).not.toHaveBeenCalled();
    expect(intervals.updateWellness).toHaveBeenCalledWith('2026-05-07', {
      soreness: 3,
      mood: 1,
      motivation: 4,
      sleepQuality: 4,
      CoreHeatAdaptationScore: 75,
    });
    expect(result).toEqual({
      date: '2026-05-07',
      updated_fields: ['soreness', 'mood', 'motivation', 'sleep_quality', 'heat_adaptation_score'],
      heat_adaptation_score: '75%',
    });
  });

  it("doesn't write when the athlete's timezone can't be read", async () => {
    vi.mocked(intervals.getAthleteTimezoneStrict).mockRejectedValue(new Error('profile unavailable'));

    await expect(tools.logWellness({ soreness: 'high' })).rejects.toThrow('profile unavailable');
    expect(intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('replaces existing comments and returns the previous text', async () => {
    vi.mocked(intervals.getWellnessRecord).mockResolvedValue({ comments: 'Slept badly' });

    const result = await tools.logWellness({ comments: 'Slept badly, left calf tight' });

    expect(intervals.updateWellness).toHaveBeenCalledWith('2026-05-07', { comments: 'Slept badly, left calf tight' });
    expect(result).toEqual({ date: '2026-05-07', updated_fields: ['comments'], previous_comments: 'Slept badly' });
  });

  it('clears comments with an empty string', async () => {
    vi.mocked(intervals.getWellnessRecord).mockResolvedValue({ comments: 'Slept badly' });

    const result = await tools.logWellness({ comments: '' });

    expect(intervals.updateWellness).toHaveBeenCalledWith('2026-05-07', { comments: '' });
    expect(result.previous_comments).toBe('Slept badly');
  });

  it('omits previous comments when there were none or they are unchanged', async () => {
    expect(await tools.logWellness({ comments: 'Left calf tight' })).not.toHaveProperty('previous_comments');

    vi.mocked(intervals.getWellnessRecord).mockResolvedValue({ comments: 'Left calf tight' });
    expect(await tools.logWellness({ comments: 'Left calf tight' })).not.toHaveProperty('previous_comments');
  });

  it("doesn't write comments when the existing ones can't be read", async () => {
    vi.mocked(intervals.getWellnessRecord).mockRejectedValue(new Error('unavailable'));

    await expect(tools.logWellness({ comments: 'Left calf tight' })).rejects.toThrow('unavailable');
    expect(intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('fills device-type values only when empty, reporting the rest as skipped', async () => {
    vi.mocked(intervals.getWellnessRecord).mockResolvedValue({ sleepSecs: 27000, weight: null, systolic: null, diastolic: null });

    const result = await tools.logWellness({ sleep_minutes: 420, weight: '166 lb', blood_pressure: '118/76', carbs: 300 });

    expect(intervals.updateWellness).toHaveBeenCalledWith('2026-05-07', {
      weight: 75.3,
      systolic: 118,
      diastolic: 76,
      carbohydrates: 300,
    });
    expect(result.updated_fields).toEqual(['weight', 'carbs', 'blood_pressure']);
    expect(result.skipped_fields).toEqual([
      { field: 'sleep_minutes', reason: 'already recorded for this date (possibly by a device); left unchanged' },
    ]);
  });

  it('returns skipped fields without writing when nothing else is left', async () => {
    vi.mocked(intervals.getWellnessRecord).mockResolvedValue({ sleepSecs: 27000 });

    const result = await tools.logWellness({ sleep_minutes: 420 });

    expect(intervals.updateWellness).not.toHaveBeenCalled();
    expect(result.updated_fields).toEqual([]);
    expect(result.skipped_fields).toHaveLength(1);
  });

  it('writes custom wellness fields by display name', async () => {
    vi.mocked(intervals.getWellnessCustomFields).mockResolvedValue([{ code: 'Caffeine', name: 'Caffeine', units: 'mg' }]);

    await tools.logWellness({ custom_fields: { caffeine: 200 } });
    expect(intervals.updateWellness).toHaveBeenCalledWith('2026-05-07', { Caffeine: 200 });

    await expect(tools.logWellness({ custom_fields: { Alcohol: 1 } })).rejects.toThrow('No custom wellness field named "Alcohol". Available: Caffeine');
  });

  it('accepts dates up to 7 days back and refuses future or older ones', async () => {
    await tools.logWellness({ date: '2026-04-30', fatigue: 'low' });
    expect(intervals.updateWellness).toHaveBeenCalledWith('2026-04-30', { fatigue: 1 });

    await expect(tools.logWellness({ date: '2026-05-08', fatigue: 'low' })).rejects.toThrow(/future/);
    await expect(tools.logWellness({ date: '2026-04-29', fatigue: 'low' })).rejects.toThrow(/7 days before/);
  });

  it('refuses an empty request', async () => {
    await expect(tools.logWellness({})).rejects.toThrow('Nothing to log');
  });
});
