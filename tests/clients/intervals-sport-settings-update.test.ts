import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IntervalsClient, parseThresholdPace } from '../../src/clients/intervals.js';

const cycling = {
  id: 101,
  athlete_id: 'i12345',
  types: ['Ride', 'VirtualRide'],
  ftp: 281,
  lthr: 172,
  max_hr: 190,
  power_zones: [55, 75, 90, 105, 120, 150, 999],
  power_zone_names: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'],
};
const running = {
  id: 102,
  athlete_id: 'i12345',
  types: ['Run', 'VirtualRun'],
  lthr: 175,
  threshold_pace: 1000 / 255,
  pace_units: 'MINS_KM',
};

function respond(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

describe('IntervalsClient sport settings updates', () => {
  let client: IntervalsClient;
  const mockFetch = vi.fn();
  let ftp = 281;

  beforeEach(() => {
    ftp = 281;
    client = new IntervalsClient({ accessToken: 'test-api-key', athleteId: 'i12345' });
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        ftp = body.ftp ?? ftp;
        return respond({ ...cycling, ...body });
      }
      if (url.includes('/sport-settings')) return respond([{ ...cycling, ftp }, running]);
      return Promise.reject(new Error(`unexpected ${url}`));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  it('finds the raw entry for a sport, with its ID', async () => {
    expect((await client.getRawSportSettingsForSport('running'))?.id).toBe(102);
    expect(await client.getRawSportSettingsForSport('swimming')).toBeNull();
  });

  it('sends only the changes, with recalcHrZones in the query', async () => {
    const result = await client.updateSportSettings(101, { lthr: 175 }, true);

    const [url, init] = mockFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    const parsed = new URL(url as string);
    expect(parsed.pathname).toBe('/api/v1/athlete/i12345/sport-settings/101');
    expect(parsed.searchParams.get('recalcHrZones')).toBe('true');
    expect(JSON.parse(String(init.body))).toEqual({ lthr: 175 });
    expect(result.raw.lthr).toBe(175);
    expect(result.settings.lthr).toBe('175 bpm');
  });

  it('resets the cached settings after a write', async () => {
    expect((await client.getSportSettingsForSport('cycling'))?.settings.ftp).toBe('281 W');
    await client.updateSportSettings(101, { ftp: 290 }, false);
    expect((await client.getSportSettingsForSport('cycling'))?.settings.ftp).toBe('290 W');
    const reads = mockFetch.mock.calls.filter((c) => !c[1]?.method || c[1].method === 'GET');
    expect(reads).toHaveLength(2);
  });

  describe('parseThresholdPace', () => {
    it('reads each unit suffix', () => {
      expect(parseThresholdPace('4:15/km', undefined)).toBeCloseTo(1000 / 255);
      expect(parseThresholdPace('6:50 / mi', undefined)).toBeCloseTo(1609.344 / 410);
      expect(parseThresholdPace('1:45/100m', undefined)).toBeCloseTo(100 / 105);
      expect(parseThresholdPace('1:36/100yd', undefined)).toBeCloseTo(91.44 / 96);
      expect(parseThresholdPace('95s/100m', undefined)).toBeCloseTo(100 / 95);
    });

    it("reads a bare value in the sport's pace units", () => {
      expect(parseThresholdPace('4:15', 'MINS_KM')).toBeCloseTo(1000 / 255);
      expect(parseThresholdPace('1:45', 'SECS_100M')).toBeCloseTo(100 / 105);
      expect(parseThresholdPace('4:15', 'NONE')).toBeNull();
      expect(parseThresholdPace('4:15', undefined)).toBeNull();
    });

    it("rejects what isn't a pace", () => {
      expect(parseThresholdPace('fast', 'MINS_KM')).toBeNull();
      expect(parseThresholdPace('4:75/km', undefined)).toBeNull();
      expect(parseThresholdPace('0:00/km', undefined)).toBeNull();
      expect(parseThresholdPace('4:15/furlong', undefined)).toBeNull();
    });
  });
});
