import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { IntervalsClient, type IntervalsSportSettings } from '../../src/clients/intervals.js';
import { ToolInputError } from '../../src/errors/index.js';
import { runWithUnitPreferences } from '../../src/utils/unit-context.js';
import type { UnitPreferences } from '../../src/types/index.js';

vi.mock('../../src/clients/intervals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/clients/intervals.js')>();
  const IntervalsClient = vi.fn();
  IntervalsClient.prototype.getRawSportSettingsForSport = vi.fn();
  IntervalsClient.prototype.getSportSettingsForSport = vi.fn();
  IntervalsClient.prototype.updateSportSettings = vi.fn();
  return { ...actual, IntervalsClient };
});

const cycling: IntervalsSportSettings = {
  id: 101,
  athlete_id: 'i12345',
  types: ['Ride', 'VirtualRide'],
  ftp: 281,
  indoor_ftp: 281,
  lthr: 172,
  max_hr: 190,
};
const running: IntervalsSportSettings = {
  id: 102,
  athlete_id: 'i12345',
  types: ['Run'],
  lthr: 175,
  max_hr: 195,
  threshold_pace: 1000 / 255,
  pace_units: 'MINS_KM',
};

describe('PlanningTools.updateSportsSettings', () => {
  let tools: PlanningTools;
  let intervals: IntervalsClient;

  beforeEach(() => {
    vi.clearAllMocks();
    intervals = new IntervalsClient({ accessToken: 'test', athleteId: 'i12345' });
    vi.mocked(intervals.getRawSportSettingsForSport).mockImplementation(async (sport) =>
      sport === 'cycling' ? cycling : sport === 'running' ? running : null
    );
    vi.mocked(intervals.getSportSettingsForSport).mockResolvedValue({ sport: 'cycling', types: cycling.types, settings: { types: cycling.types, ftp: '281 W' } });
    vi.mocked(intervals.updateSportSettings).mockImplementation(async (id, changes) => {
      const base = id === 101 ? cycling : running;
      return { raw: { ...base, ...changes }, settings: { types: base.types } };
    });
    tools = new PlanningTools(intervals, null);
  });

  it('changes FTP, keeps indoor FTP tracking it, and leaves HR zones alone', async () => {
    const result = await tools.updateSportsSettings({ sport: 'cycling', ftp: 290 });

    expect(intervals.updateSportSettings).toHaveBeenCalledWith(101, { ftp: 290, indoor_ftp: 290 }, false);
    expect(result.changed).toEqual([
      { field: 'ftp', before: '281 W', after: '290 W' },
      { field: 'indoor_ftp', before: '281 W', after: '290 W' },
    ]);
    expect(result.hr_zones_recalculated).toBe(false);
    expect(result.note).toMatch(/Past activities keep/);
  });

  it("doesn't move an indoor FTP that differed from FTP", async () => {
    vi.mocked(intervals.getRawSportSettingsForSport).mockResolvedValueOnce({ ...cycling, indoor_ftp: 270 });
    await tools.updateSportsSettings({ sport: 'cycling', ftp: 290 });
    expect(intervals.updateSportSettings).toHaveBeenCalledWith(101, { ftp: 290 }, false);
  });

  it('recalculates HR zones when LTHR or max HR changes', async () => {
    const result = await tools.updateSportsSettings({ sport: 'cycling', lthr: 175 });
    expect(intervals.updateSportSettings).toHaveBeenCalledWith(101, { lthr: 175 }, true);
    expect(result.changed).toEqual([{ field: 'lthr', before: '172 bpm', after: '175 bpm' }]);
    expect(result.hr_zones_recalculated).toBe(true);
  });

  it('rejects a max HR below LTHR, after merging with current values', async () => {
    await expect(tools.updateSportsSettings({ sport: 'cycling', max_hr: 170 })).rejects.toThrow(/can't be below LTHR \(172 bpm\)/);
    await expect(tools.updateSportsSettings({ sport: 'cycling', lthr: 160, max_hr: 170 })).resolves.toBeDefined();
  });

  it('changes nothing when the values are already set', async () => {
    const result = await tools.updateSportsSettings({ sport: 'cycling', ftp: 281, lthr: 172 });
    expect(intervals.updateSportSettings).not.toHaveBeenCalled();
    expect(result.changed).toEqual([]);
    expect(result.settings.ftp).toBe('281 W');
    expect(result.note).toMatch(/Nothing changed/);
  });

  it('parses threshold pace in any unit and reports it in the sport\'s units', async () => {
    const result = await tools.updateSportsSettings({ sport: 'running', threshold_pace: '6:45/mi' });
    const [, changes, recalc] = vi.mocked(intervals.updateSportSettings).mock.calls[0];
    expect(changes.threshold_pace).toBeCloseTo(1609.344 / 405);
    expect(recalc).toBe(false);
    expect(result.changed).toEqual([{ field: 'threshold_pace', before: '4:15/km', after: '4:12/km' }]);
  });

  it('treats the same pace in another unit as no change', async () => {
    const result = await tools.updateSportsSettings({ sport: 'running', threshold_pace: '4:15' });
    expect(intervals.updateSportSettings).not.toHaveBeenCalled();
    expect(result.changed).toEqual([]);
  });

  it('formats power and HR with the same units for imperial athletes', async () => {
    const imperial: UnitPreferences = { system: 'imperial', weight: 'lb', temperature: 'fahrenheit', wind: 'mph', precipitation: 'inches', height: 'feet' };
    const result = await runWithUnitPreferences(imperial, () => tools.updateSportsSettings({ sport: 'cycling', ftp: 285 }));
    expect(result.changed[0]).toEqual({ field: 'ftp', before: '281 W', after: '285 W' });
  });

  it('rejects bad input', async () => {
    await expect(tools.updateSportsSettings({ sport: 'cycling' })).rejects.toThrow(ToolInputError);
    await expect(tools.updateSportsSettings({ sport: 'swimming', lthr: 150 })).rejects.toThrow(/no swimming settings/);
    await expect(tools.updateSportsSettings({ sport: 'running', threshold_pace: 'brisk' })).rejects.toThrow(/Couldn't read threshold_pace "brisk"/);
    expect(intervals.updateSportSettings).not.toHaveBeenCalled();
  });
});
