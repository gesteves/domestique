import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { PlanningTools } from '../../src/tools/planning.js';

type Profile = Record<string, unknown> & { id: number };

/** Sport settings as Intervals.icu keeps them: a PUT changes them, and a later GET shows it. */
let profiles: Profile[];
let puts: Array<{ url: URL; body: Record<string, number> }>;
let ignoreWrites: boolean;

describe('PlanningTools updateSportsSettings', () => {
  let tools: PlanningTools;

  beforeEach(() => {
    puts = [];
    ignoreWrites = false;
    profiles = [
      {
        id: 1, types: ['Ride', 'VirtualRide'], ftp: 280, indoor_ftp: 280, lthr: 165, max_hr: 185,
        power_zones: [55, 75, 999], power_zone_names: ['Recovery', 'Endurance', 'Tempo'],
      },
      { id: 2, types: ['Run'], lthr: 170, max_hr: 190, threshold_pace: 1000 / 255, pace_units: 'MINS_KM' },
      { id: 3, types: ['Swim'], threshold_pace: 1, pace_units: 'SECS_100M' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        puts.push({ url, body });
        const profile = profiles.find((p) => url.pathname.endsWith(`/sport-settings/${p.id}`))!;
        if (!ignoreWrites) Object.assign(profile, body);
        return Response.json(profile);
      }
      return Response.json(profiles);
    }));
    tools = new PlanningTools(new IntervalsClient({ accessToken: 'k', athleteId: 'i1' }), null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('changes FTP, and moves an indoor FTP that equals it', async () => {
    const result = await tools.updateSportsSettings({ sport: 'cycling', ftp: 290 });

    expect(puts).toHaveLength(1);
    expect(puts[0].url.pathname).toMatch(/\/athlete\/i1\/sport-settings\/1$/);
    expect(puts[0].url.searchParams.get('recalcHrZones')).toBe('false');
    expect(puts[0].body).toEqual({ ftp: 290, indoor_ftp: 290 });
    expect(result.changes).toEqual([
      { field: 'ftp', before: '280 W', after: '290 W' },
      { field: 'indoor_ftp', before: '280 W', after: '290 W' },
    ]);
    expect(result.hr_zones_recalculated).toBe(false);
    expect(result.settings.ftp).toBe('290 W');
    expect(result.settings.power_zones).toHaveLength(3);
  });

  it('leaves a separate indoor FTP alone', async () => {
    profiles[0].indoor_ftp = 270;
    const result = await tools.updateSportsSettings({ sport: 'cycling', ftp: 290 });
    expect(puts[0].body).toEqual({ ftp: 290 });
    expect(result.settings.indoor_ftp).toBe('270 W');
  });

  it('has no "before" for an indoor FTP that was not set', async () => {
    delete profiles[0].indoor_ftp;
    const result = await tools.updateSportsSettings({ sport: 'cycling', indoor_ftp: 270 });
    expect(result.changes).toEqual([{ field: 'indoor_ftp', before: undefined, after: '270 W' }]);
  });

  it('recalculates the HR zones for a new LTHR, and sends only what differs', async () => {
    const result = await tools.updateSportsSettings({ sport: 'running', lthr: 172, max_hr: 190 });
    expect(puts[0].url.searchParams.get('recalcHrZones')).toBe('true');
    expect(puts[0].body).toEqual({ lthr: 172 });
    expect(result.hr_zones_recalculated).toBe(true);
    expect(result.changes).toEqual([{ field: 'lthr', before: '170 bpm', after: '172 bpm' }]);
  });

  it('stores a threshold pace as a speed', async () => {
    const result = await tools.updateSportsSettings({ sport: 'running', threshold_pace: '4:10/km' });
    expect(puts[0].body.threshold_pace).toBeCloseTo(4, 5);
    expect(result.changes).toEqual([{ field: 'threshold_pace', before: '4:15/km', after: '4:10/km' }]);
  });

  it('writes nothing when Intervals.icu already has the values', async () => {
    profiles[1].threshold_pace = 3.922; // 4:15/km, rounded as the API stores it
    const result = await tools.updateSportsSettings({ sport: 'running', threshold_pace: '4:15/km', lthr: 170 });
    expect(puts).toEqual([]);
    expect(result.changes).toEqual([]);
    expect(result.settings.threshold_pace).toBe('4:15/km');
  });

  it('reports what Intervals.icu has afterward, not what was asked for', async () => {
    ignoreWrites = true;
    const result = await tools.updateSportsSettings({ sport: 'running', lthr: 172 });
    expect(result.changes).toEqual([{ field: 'lthr', before: '170 bpm', after: '170 bpm' }]);
  });

  it.each([
    ['nothing to change', { sport: 'cycling' }, /at least one/],
    ['an FTP for swimming', { sport: 'swimming', ftp: 250 }, /no FTP/],
    ['a pace for cycling', { sport: 'cycling', threshold_pace: '4:15/km' }, /no threshold pace/],
    ['a swim pace per km', { sport: 'swimming', threshold_pace: '1:35/km' }, /plausible/],
    ['an LTHR above the current max HR', { sport: 'cycling', lthr: 190 }, /below max HR/],
  ] as const)('refuses %s', async (_name, input, message) => {
    await expect(tools.updateSportsSettings(input)).rejects.toThrow(message);
    expect(puts).toEqual([]);
  });

  it('refuses a sport with no settings', async () => {
    profiles = profiles.filter((p) => p.id !== 3);
    await expect(tools.updateSportsSettings({ sport: 'swimming', threshold_pace: '1:35/100m' })).rejects.toThrow(/no swimming settings/);
  });
});
