import { describe, it, expect, afterEach, vi } from 'vitest';
import { addMissingWhoopFields, missingWhoopFields } from '../../src/web/whoop-fields.js';
import { WHOOP_FIELDS } from '../../src/webhooks/whoop-fields.js';

const directory = { intervalsAccessToken: vi.fn(async () => 'tok') };

/** Intervals.icu with these custom fields; POSTs to /custom-item answer `createStatus`. */
function stubIntervals(existing: Array<{ type: string; code: string }>, createStatus = 200) {
  const created: Array<Record<string, any>> = [];
  const fetchStub = vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/custom-item') && init?.method === 'POST') {
      if (createStatus !== 200) return new Response('nope', { status: createStatus });
      created.push(JSON.parse(String(init.body)));
      return Response.json({ id: created.length });
    }
    return Response.json(existing.map((f) => ({ type: f.type, name: f.code, content: { code: f.code } })));
  });
  vi.stubGlobal('fetch', fetchStub);
  return { created, fetchStub };
}

describe('Whoop fields', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('defines exactly the fields the Whoop sync writes', () => {
    expect(WHOOP_FIELDS.map((f) => [f.kind, f.code])).toEqual([
      ['wellness', 'WhoopStrain'],
      ['wellness', 'WhoopSleepPerformance'],
      ['wellness', 'WhoopRecovery'],
      ['activity', 'WhoopWorkoutStrain'],
    ]);
    for (const f of WHOOP_FIELDS) expect(f.content.code).toBe(f.code);
  });

  it('lists the fields the athlete is missing, matching kind as well as code', async () => {
    // A wellness field named like the activity one doesn't count for it.
    stubIntervals([
      { type: 'INPUT_FIELD', code: 'WhoopStrain' },
      { type: 'INPUT_FIELD', code: 'WhoopWorkoutStrain' },
    ]);
    const missing = await missingWhoopFields(directory, 'i2');
    expect(missing?.map((f) => f.code)).toEqual(['WhoopSleepPerformance', 'WhoopRecovery', 'WhoopWorkoutStrain']);
  });

  it("returns null when the fields can't be read", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    expect(await missingWhoopFields(directory, 'i2')).toBeNull();
    expect(await missingWhoopFields({ intervalsAccessToken: async () => null }, 'i2')).toBeNull();
  });

  it('creates only the missing fields, as private fields of the right type', async () => {
    const { created } = stubIntervals([{ type: 'INPUT_FIELD', code: 'WhoopStrain' }]);
    const result = await addMissingWhoopFields(directory, 'i2');

    expect(result).toEqual({ status: 'added', added: ['WhoopSleepPerformance', 'WhoopRecovery', 'WhoopWorkoutStrain'] });
    expect(created.map((c) => [c.type, c.content.code, c.visibility])).toEqual([
      ['INPUT_FIELD', 'WhoopSleepPerformance', 'PRIVATE'],
      ['INPUT_FIELD', 'WhoopRecovery', 'PRIVATE'],
      ['ACTIVITY_FIELD', 'WhoopWorkoutStrain', 'PRIVATE'],
    ]);
    expect(created[0]).toMatchObject({ name: 'Whoop Sleep Performance', content: { type: 'numeric', min: 0, max: 100 } });
  });

  it.each([401, 403])('asks for permission when Intervals.icu answers %i', async (status) => {
    stubIntervals([], status);
    expect(await addMissingWhoopFields(directory, 'i2')).toEqual({ status: 'needs_permission', added: [] });
  });

  it('stops at the first other failure, reporting what was added', async () => {
    const { fetchStub } = stubIntervals([]);
    let posts = 0;
    const base = fetchStub.getMockImplementation()!;
    fetchStub.mockImplementation(async (url, init) => {
      if (init?.method === 'POST' && ++posts === 2) return new Response('bad', { status: 400 });
      return base(url, init);
    });
    expect(await addMissingWhoopFields(directory, 'i2')).toEqual({ status: 'error', added: ['WhoopStrain'] });
  });
});
