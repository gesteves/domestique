import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IntervalsClient } from '../../src/clients/intervals.js';

const activity = (id: string, date: string, type = 'VirtualRide', extra: Record<string, unknown> = {}) => ({
  id,
  start_date_local: `${date}T08:00:00`,
  start_date: `${date}T15:00:00Z`,
  type,
  name: `Workout ${id}`,
  moving_time: 3600,
  ...extra,
});

const THRESHOLD = { minSeconds: 480, maxSeconds: 720, minIntensity: 90, maxIntensity: 105, minReps: 3 };

describe('IntervalsClient.searchActivities', () => {
  const mockFetch = vi.fn();
  let client: IntervalsClient;
  let results: unknown[];

  beforeEach(() => {
    client = new IntervalsClient({ accessToken: 'test-api-key', athleteId: 'i12345' });
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => (/search/.test(url) ? results : url.includes('sport-settings') ? [] : { athlete: { timezone: 'UTC' } }),
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  const searchUrl = () => new URL(mockFetch.mock.calls.map(([url]) => String(url)).find((url) => /search/.test(url))!);

  it('searches text, encoding tags, and returns the newest matches first', async () => {
    results = [activity('old', '2024-01-01'), activity('new', '2026-01-01')];

    const found = await client.searchActivities({ query: '#domestique' }, { limit: 10 });

    expect(searchUrl().pathname).toMatch(/\/athlete\/i12345\/activities\/search-full$/);
    expect(Object.fromEntries(searchUrl().searchParams)).toEqual({ q: '#domestique', limit: '200' });
    expect(found.workouts.map((w) => w.id)).toEqual(['new', 'old']);
    expect(found.totalMatches).toBe(2);
    expect(found.searchedBackTo).toBeUndefined();
  });

  it('searches intervals, sending max reps only when set', async () => {
    results = [];
    await client.searchActivities({ intervals: THRESHOLD }, { limit: 10 });
    expect(searchUrl().pathname).toMatch(/\/activities\/interval-search$/);
    expect(Object.fromEntries(searchUrl().searchParams)).toEqual({
      minSecs: '480', maxSecs: '720', minIntensity: '90', maxIntensity: '105', minReps: '3', limit: '100',
    });

    mockFetch.mockClear();
    await client.searchActivities({ intervals: { ...THRESHOLD, maxReps: 6 } }, { limit: 10 });
    expect(searchUrl().searchParams.get('maxReps')).toBe('6');
  });

  it('filters by sport, inclusive dates and race before applying the limit', async () => {
    results = [
      activity('run', '2026-03-05', 'Run', { race: true }),
      activity('after', '2026-03-04', 'Ride', { race: true }),
      activity('last-day', '2026-03-03', 'Ride', { race: true }),
      activity('training', '2026-03-02', 'Ride', { race: false }),
      activity('first-day', '2026-03-01', 'VirtualRide', { race: true }),
      activity('before', '2026-02-28', 'Ride', { race: true }),
    ];
    const filters = { sport: 'cycling', oldest: '2026-03-01', newest: '2026-03-03', racesOnly: true };

    const all = await client.searchActivities({ query: 'x' }, { ...filters, limit: 10 });
    expect(all.workouts.map((w) => w.id)).toEqual(['last-day', 'first-day']);

    const one = await client.searchActivities({ query: 'x' }, { ...filters, limit: 1 });
    expect(one.workouts.map((w) => w.id)).toEqual(['last-day']);
    expect(one.totalMatches).toBe(2);
  });

  it('leaves swims out of an interval search but not a text search', async () => {
    results = [activity('swim', '2026-03-02', 'Swim'), activity('ride', '2026-03-01')];

    const byInterval = await client.searchActivities({ intervals: THRESHOLD }, { limit: 10 });
    expect(byInterval.workouts.map((w) => w.id)).toEqual(['ride']);

    const byText = await client.searchActivities({ query: 'x' }, { limit: 10 });
    expect(byText.workouts.map((w) => w.id)).toEqual(['swim', 'ride']);
  });

  it('says how far back it reached when the result cap may hide older matches', async () => {
    // 100 results, from 2026-04-10 back to 2026-01-01, none of them runs.
    results = Array.from({ length: 100 }, (_, i) =>
      activity(`a${i}`, new Date(Date.UTC(2026, 3, 10 - i)).toISOString().slice(0, 10))
    );
    const search = { intervals: THRESHOLD };

    const capped = await client.searchActivities(search, { sport: 'running', limit: 10 });
    expect(capped).toEqual({ workouts: [], totalMatches: 0, searchedBackTo: '2026-01-01' });

    // The page reaches past the start of this range, so nothing in it is missing.
    const covered = await client.searchActivities(search, { oldest: '2026-02-01', limit: 10 });
    expect(covered.searchedBackTo).toBeUndefined();

    // The cap may fall in the middle of the first day.
    const edge = await client.searchActivities(search, { oldest: '2026-01-01', limit: 10 });
    expect(edge.searchedBackTo).toBe('2026-01-01');
  });
});
