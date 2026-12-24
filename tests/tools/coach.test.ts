import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { CoachAccessError } from '../../src/errors/index.js';
import { CoachTools, type CoachNote } from '../../src/tools/coach.js';
import { ToolRegistry } from '../../src/tools/index.js';

const ATHLETE = 'i1';
const COACH = 'i999';
const basic = (key: string) => `Basic ${Buffer.from(`API_KEY:${key}`).toString('base64')}`;
const ATHLETE_AUTH = basic('athlete-key');
const COACH_AUTH = basic('coach-key');

interface StoredEvent {
  id: number;
  created_by_id: string;
  category: string;
  name: string;
  description?: string;
  start_date_local: string;
  end_date_local: string;
  external_id?: string;
  for_week?: boolean;
  tags?: string[];
  color?: string;
  updated?: string;
}

/** An Intervals.icu that behaves as docs/intervals-icu-coach-account.md says. */
function fakeIntervals() {
  const state = {
    events: [] as StoredEvent[],
    messages: [] as Array<{ id: number; athlete_id: string; name: string; content: string; created: string; type: string; deleted: string | null }>,
    coachKeyOwner: COACH,
    activityOwner: ATHLETE,
    coachTick: null as number | null,
    /** Status setting the coach's tick gets. */
    refuseTick: 0,
    /** Status every request with the coach's key gets, except the ID lookup. */
    refuseCoach: 0,
    /** Status the coach's ID lookup gets. */
    refuseLookup: 0,
    requests: [] as Array<{ method: string; path: string; auth: string; query: URLSearchParams; body?: unknown }>,
  };
  let nextId = 100;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

  const fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/v1', '');
    const method = init.method ?? 'GET';
    const auth = new Headers(init.headers).get('Authorization')!;
    const author = auth === COACH_AUTH ? state.coachKeyOwner : ATHLETE;
    state.requests.push({ method, path, auth, query: url.searchParams, body: init.body ? JSON.parse(String(init.body)) : undefined });

    if (path === '/athlete/0') return state.refuseLookup ? reply({ error: 'no' }, state.refuseLookup) : reply({ id: author });
    if (auth === COACH_AUTH && state.refuseCoach) return reply({ error: 'no' }, state.refuseCoach);
    if (path === `/athlete/${ATHLETE}/profile`) return reply({ athlete: { timezone: 'UTC' } });
    if (path === `/athlete/${ATHLETE}/events` && method === 'GET') {
      const [oldest, newest] = [url.searchParams.get('oldest')!, url.searchParams.get('newest')!];
      return reply(state.events.filter((e) => e.start_date_local.slice(0, 10) >= oldest && e.start_date_local.slice(0, 10) <= newest));
    }
    if (path === `/athlete/${ATHLETE}/events/bulk`) {
      const [event] = JSON.parse(String(init.body)) as StoredEvent[];
      const day = event.start_date_local.slice(0, 10);
      const existing = state.events.find((e) => e.external_id === event.external_id && e.created_by_id === author);
      if (existing) Object.assign(existing, event, { updated: new Date().toISOString() });
      else state.events.push({ ...event, id: nextId++, created_by_id: author, end_date_local: `${nextDay(day)}T00:00:00`, updated: new Date().toISOString() });
      return reply([existing ?? state.events.at(-1)]);
    }
    const put = path.match(/\/events\/(\d+)$/);
    if (put && method === 'PUT') {
      const event = state.events.find((e) => e.id === Number(put[1]))!;
      Object.assign(event, JSON.parse(String(init.body)), { updated: new Date().toISOString() });
      return reply(event);
    }
    if (path.endsWith('/messages')) {
      if (method === 'GET') return reply(state.messages);
      const id = nextId++;
      state.messages.push({
        id, athlete_id: author, name: 'x', content: JSON.parse(String(init.body)).content, created: `2026-12-22T00:00:${String(id % 60).padStart(2, '0')}Z`, type: 'TEXT', deleted: null,
      });
      return reply({ id });
    }
    if (path.startsWith('/activity/')) {
      if (method === 'PUT') {
        if (state.refuseTick) return reply({ error: 'no' }, state.refuseTick);
        state.coachTick = JSON.parse(String(init.body)).coach_tick;
      }
      return reply({ icu_athlete_id: state.activityOwner, coach_tick: state.coachTick });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  return { state, fetch };
}

describe('CoachTools', () => {
  let state: ReturnType<typeof fakeIntervals>['state'];
  let tools: CoachTools;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
    const fake = fakeIntervals();
    state = fake.state;
    vi.stubGlobal('fetch', fake.fetch);
    tools = new CoachTools(
      new IntervalsClient({ athleteId: ATHLETE, apiKey: 'athlete-key' }),
      new IntervalsClient({ athleteId: ATHLETE, apiKey: 'coach-key' }),
      ATHLETE
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const writes = () => state.requests.filter((r) => r.method !== 'GET');
  const review = { type: 'review' as const, date: 'today', title: 'Week 2', body: 'Still true: legs are good.' };

  describe('postCoachComment', () => {
    it('posts with the coach key and reads with the athlete’s', async () => {
      expect(await tools.postCoachComment({ activity_id: 'i5', comment: ' Well paced. ' })).toEqual({
        status: 'posted',
        activity_id: 'i5',
        comment_id: '100',
        comment: 'Well paced.',
        intervals_icu_url: 'https://intervals.icu/activities/i5',
      });
      expect(writes().map((r) => r.auth)).toEqual([COACH_AUTH]);
      expect(state.requests.filter((r) => r.method === 'GET' && r.path !== '/athlete/0').every((r) => r.auth === ATHLETE_AUTH)).toBe(true);
    });

    it('returns the comment a previous run posted, unless told to post another', async () => {
      await tools.postCoachComment({ activity_id: 'i5', comment: 'First' });
      expect(await tools.postCoachComment({ activity_id: 'i5', comment: 'Second' })).toMatchObject({ status: 'already_existed', comment: 'First' });
      expect(state.messages).toHaveLength(1);

      expect(await tools.postCoachComment({ activity_id: 'i5', comment: 'Second', post_another: true })).toMatchObject({ status: 'posted' });
      expect(state.messages).toHaveLength(2);
    });

    it("doesn't take the athlete's comment for the coach's", async () => {
      state.messages.push({ id: 1, athlete_id: ATHLETE, name: 'A', content: 'Felt good', created: '2026-12-22T00:00:00Z', type: 'TEXT', deleted: null });
      expect((await tools.postCoachComment({ activity_id: 'i5', comment: 'Nice' })).status).toBe('posted');
    });

    it.each([['amazing', 5, '5 - Amazing'], ['good', 4, '4 - Good'], ['seen', 3, '3 - Seen'], ['poor', 2, '2 - Poor'], ['wtf', 1, '1 - WTF?']] as const)(
      'rates an activity %s with the coach key',
      async (rating, tick, label) => {
        expect(await tools.postCoachComment({ activity_id: 'i5', comment: 'Nice', rating })).toMatchObject({ status: 'posted', rating: label, rating_status: 'set' });
        expect(writes().at(-1)).toMatchObject({ method: 'PUT', path: '/activity/i5', auth: COACH_AUTH, body: { coach_tick: tick } });
      }
    );

    it('leaves the rating alone when none is passed', async () => {
      expect(await tools.postCoachComment({ activity_id: 'i5', comment: 'Nice' })).not.toHaveProperty('rating_status');
      expect(writes().map((r) => r.method)).toEqual(['POST']);
    });

    it('fills in a missing rating on a rerun, and replaces one only when told', async () => {
      await tools.postCoachComment({ activity_id: 'i5', comment: 'Nice' });
      const again = { activity_id: 'i5', comment: 'Nice' };
      expect(await tools.postCoachComment({ ...again, rating: 'good' })).toMatchObject({ status: 'already_existed', rating_status: 'set' });
      expect(await tools.postCoachComment({ ...again, rating: 'poor' })).toMatchObject({ rating: '4 - Good', rating_status: 'already_existed' });
      expect(state.coachTick).toBe(4);
      expect(await tools.postCoachComment({ ...again, rating: 'poor', replace_rating: true })).toMatchObject({ rating: '2 - Poor', rating_status: 'set' });
      expect(state.messages).toHaveLength(1);
    });

    it.each([403, 422])('keeps the comment when the rating gets a %i, and never rates as the athlete', async (status) => {
      state.refuseTick = status;
      const result = await tools.postCoachComment({ activity_id: 'i5', comment: 'Nice', rating: 'good' });
      expect(result).toMatchObject({ status: 'posted', rating_status: 'failed' });
      expect(result.rating).toBeUndefined();
      expect(state.messages).toHaveLength(1);
      expect(writes().every((r) => r.auth === COACH_AUTH)).toBe(true);
    });

    it("refuses another athlete's activity", async () => {
      state.activityOwner = 'i2';
      await expect(tools.postCoachComment({ activity_id: 'i5', comment: 'Nice' })).rejects.toThrow('belongs to another athlete');
      expect(writes()).toEqual([]);
    });
  });

  describe('createCoachNote', () => {
    it('creates a tagged, colored note as the coach, with its type in the external ID', async () => {
      expect(await tools.createCoachNote(review)).toEqual({
        status: 'created',
        id: '100',
        type: 'review',
        title: 'Week 2',
        date: '2026-12-22',
        end_date: undefined,
        body: review.body,
        last_updated: '2026-12-22T12:00:00.000Z',
        intervals_icu_url: 'https://intervals.icu/calendar/2026-12-22',
      });
      expect(state.events).toMatchObject([
        { created_by_id: COACH, category: 'NOTE', external_id: 'domestique-coach:i1:review:2026-12-22', tags: ['domestique'], color: 'blue' },
      ]);
      expect(writes()).toHaveLength(1);
      expect(writes()[0].auth).toBe(COACH_AUTH);
      expect(Object.fromEntries(writes()[0].query)).toEqual({ upsert: 'true', upsertOnUid: 'false', updatePlanApplied: 'false' });
    });

    it('moves a week note to its Monday and shows it all week', async () => {
      expect(await tools.createCoachNote({ ...review, type: 'week', date: '2026-12-24' })).toMatchObject({ date: '2026-12-21', end_date: '2026-12-27' });
      expect(state.events[0]).toMatchObject({ start_date_local: '2026-12-21T00:00:00', for_week: true });
    });

    it('returns an existing note with the athlete’s edits, and replaces it only when told', async () => {
      await tools.createCoachNote(review);
      state.events[0].description = 'Legs are tired, actually.';

      expect(await tools.createCoachNote(review)).toMatchObject({ status: 'already_existed', body: 'Legs are tired, actually.' });
      expect(writes()).toHaveLength(1);

      expect(await tools.createCoachNote({ ...review, body: 'New', replace: true })).toMatchObject({ status: 'replaced', body: 'New' });
      expect(state.events).toHaveLength(1);
      expect(state.events[0].description).toBe('New');
      expect(writes()[1]).toMatchObject({ method: 'PUT', auth: COACH_AUTH });
    });

    it('says when a note was last updated', async () => {
      await tools.createCoachNote(review);
      vi.setSystemTime(new Date('2026-12-24T09:30:00Z'));
      const again = { ...review, date: '2026-12-22' };
      expect(await tools.createCoachNote(again)).toMatchObject({ status: 'already_existed', last_updated: '2026-12-22T12:00:00.000Z' });
      expect(await tools.createCoachNote({ ...again, body: 'New', replace: true })).toMatchObject({ last_updated: '2026-12-24T09:30:00.000Z' });
      expect((await tools.getCoachNotes({})).notes[0].last_updated).toBe('2026-12-24T09:30:00.000Z');
    });

    it('finds a note the athlete moved, and leaves it where they put it', async () => {
      await tools.createCoachNote(review);
      state.events[0].start_date_local = '2026-11-01T00:00:00';
      state.events[0].end_date_local = '2026-11-02T00:00:00';

      expect(await tools.createCoachNote({ ...review, body: 'New', replace: true })).toMatchObject({ status: 'replaced', date: '2026-11-01' });
      expect(state.events).toHaveLength(1);
      expect(state.events[0].start_date_local).toBe('2026-11-01T00:00:00');
    });

    it('gives every kind of note the color', async () => {
      await tools.createCoachNote({ ...review, type: 'week' });
      await tools.createCoachNote({ ...review, type: 'block' });
      await tools.createCoachNote({ ...review, type: 'plan_change', key: 'swap-ride' });
      await tools.createCoachNote(review);
      expect(state.events.map((e) => e.color)).toEqual(['blue', 'blue', 'blue', 'blue']);
    });

    it('sends only the title and text when replacing, so a recolored note keeps its color', async () => {
      await tools.createCoachNote(review);
      state.events[0].color = 'red';

      await tools.createCoachNote({ ...review, title: 'Week 2, revised', body: 'New', replace: true });
      expect(writes()[1].body).toEqual({ name: 'Week 2, revised', description: 'New' });
      expect(state.events[0].color).toBe('red');
    });

    it('takes a title of up to 50 characters', () => {
      const schemas = new Map<string, z.ZodType>();
      new ToolRegistry({
        intervals: { athleteId: ATHLETE, apiKey: 'athlete-key' },
        whoop: null,
        trainerroad: null,
        coach: { apiKey: 'coach-key' },
      }).registerTools({
        registerTool: (name: string, config: { inputSchema: z.ZodType }) => schemas.set(name, config.inputSchema),
      } as unknown as Parameters<ToolRegistry['registerTools']>[0]);
      const schema = schemas.get('create_coach_note')!;

      expect(schema.safeParse({ ...review, title: 'x'.repeat(50) }).success).toBe(true);
      expect(schema.safeParse({ ...review, title: 'x'.repeat(51) }).success).toBe(false);
    });

    it("ignores someone else's note with the same external ID", async () => {
      await tools.createCoachNote(review);
      state.events[0].created_by_id = ATHLETE;
      expect((await tools.createCoachNote(review)).status).toBe('created');
    });

    it('keeps plan changes on one day apart by their key', async () => {
      const change = { ...review, type: 'plan_change' as const };
      await tools.createCoachNote({ ...change, key: 'swap-ride' });
      await tools.createCoachNote({ ...change, key: 'skip-swim' });
      expect(state.events.map((e) => e.external_id)).toEqual([
        'domestique-coach:i1:plan_change:2026-12-22:swap-ride',
        'domestique-coach:i1:plan_change:2026-12-22:skip-swim',
      ]);
      await expect(tools.createCoachNote(change)).rejects.toThrow('needs a key');
      await expect(tools.createCoachNote({ ...review, key: 'x' })).rejects.toThrow('Only plan_change');
    });
  });

  describe('season notes', () => {
    const season = { type: 'season' as const, date: '2026-11-01', title: 'Sub-5 70.3', body: 'The spring half builds to the 70.3.' };

    it('dates a note the day it was agreed, and gives a changed goal its own', async () => {
      expect(await tools.createCoachNote(season)).toMatchObject({ status: 'created', type: 'season', date: '2026-11-01', end_date: undefined });
      expect(await tools.createCoachNote({ ...season, date: 'today', title: 'Finish the 70.3' })).toMatchObject({ status: 'created' });
      expect(state.events.map((e) => [e.external_id, e.name])).toEqual([
        ['domestique-coach:i1:season:2026-11-01', 'Sub-5 70.3'],
        ['domestique-coach:i1:season:2026-12-22', 'Finish the 70.3'],
      ]);

      await tools.createCoachNote(review);
      const { notes, total_matches } = await tools.getCoachNotes({ type: 'season', limit: 1 });
      expect(notes).toMatchObject([{ type: 'season', title: 'Finish the 70.3' }]);
      expect(total_matches).toBe(2);
    });

    it("doesn't take a key", async () => {
      await expect(tools.createCoachNote({ ...season, key: 'x' })).rejects.toThrow('one season note per day');
    });
  });

  describe('getCoachNotes', () => {
    beforeEach(async () => {
      await tools.createCoachNote({ ...review, date: '2026-12-13', title: 'Week 1', body: 'Knee was sore.' });
      await tools.createCoachNote({ ...review, date: '2026-12-20' });
      await tools.createCoachNote({ ...review, type: 'week', date: '2026-12-21', title: 'Build' });
      state.events.push({ ...state.events[0], id: 1, created_by_id: ATHLETE, external_id: undefined, name: 'My own' });
    });

    it("returns only the coach's notes in full, newest first", async () => {
      const result = await tools.getCoachNotes({});
      expect(result.total_matches).toBe(3);
      expect(result.notes.map((n) => [n.title, n.type])).toEqual([['Build', 'week'], ['Week 2', 'review'], ['Week 1', 'review']]);
      expect(result.notes[2].body).toBe('Knee was sore.');
    });

    it('gets the latest review in one call', async () => {
      const result = await tools.getCoachNotes({ type: 'review', limit: 1 });
      expect(result.notes.map((n) => n.title)).toEqual(['Week 2']);
      expect(result.total_matches).toBe(2);
    });

    it('filters by text and by dates, finding a week note from midweek', async () => {
      expect((await tools.getCoachNotes({ query: 'KNEE' })).notes.map((n) => n.title)).toEqual(['Week 1']);
      expect((await tools.getCoachNotes({ start_date: '2026-12-23', end_date: '2026-12-23' })).notes.map((n) => n.title)).toEqual(['Build']);
      expect((await tools.getCoachNotes({ end_date: '2026-12-15' })).notes.map((n) => n.title)).toEqual(['Week 1']);
      await expect(tools.getCoachNotes({ start_date: '2026-12-20', end_date: '2026-12-01' })).rejects.toThrow('on or before');
    });

    it("lists a coach's note without one of our IDs, with no type", async () => {
      state.events[1].external_id = undefined;
      const { notes } = await tools.getCoachNotes({ query: 'Week 2' });
      expect(notes).toHaveLength(1);
      expect(notes[0].type).toBeUndefined();
    });
  });

  describe('updating a note from an earlier session', () => {
    const change = { type: 'plan_change' as const, date: '2026-12-15', key: 'swap-tuesday-ride', title: 'Easier Tuesday', body: 'Legs were heavy.' };
    /** Replace a note knowing only what a tool returned for it. */
    const replace = (note: CoachNote) =>
      tools.createCoachNote({ type: note.type!, key: note.key, date: note.original_date ?? note.date, title: 'Revised', body: 'New reason.', replace: true });

    it('replaces a plan change using only what get_coach_notes returned', async () => {
      await tools.createCoachNote(change);
      const { notes: [note] } = await tools.getCoachNotes({ type: 'plan_change' });
      expect(note).toMatchObject({ key: 'swap-tuesday-ride', date: '2026-12-15' });
      expect(note.original_date).toBeUndefined();

      expect(await replace(note)).toMatchObject({ status: 'replaced', id: note.id, key: 'swap-tuesday-ride' });
      expect(state.events).toHaveLength(1);
      expect(state.events[0]).toMatchObject({ name: 'Revised', description: 'New reason.' });
    });

    it.each([
      ['plan change', change],
      ['review', { ...review, date: '2026-12-15' }],
      ['week note', { ...review, type: 'week' as const, date: '2026-12-14' }],
    ])('replaces a %s the athlete moved, leaving it where they put it', async (_kind, input) => {
      const { date: written } = await tools.createCoachNote(input);
      state.events[0].start_date_local = '2026-12-21T00:00:00';
      state.events[0].end_date_local = '2026-12-22T00:00:00';

      const { notes: [note] } = await tools.getCoachNotes({});
      expect(note).toMatchObject({ date: '2026-12-21', original_date: written });

      expect(await replace(note)).toMatchObject({ status: 'replaced', id: note.id, date: '2026-12-21', original_date: written });
      expect(state.events).toHaveLength(1);
      expect(state.events[0]).toMatchObject({ description: 'New reason.', start_date_local: '2026-12-21T00:00:00' });
    });

    it('returns the key and original date from create_coach_note too', async () => {
      expect(await tools.createCoachNote(change)).toMatchObject({ status: 'created', key: 'swap-tuesday-ride', original_date: undefined });
      state.events[0].start_date_local = '2026-12-17T00:00:00';
      state.events[0].end_date_local = '2026-12-18T00:00:00';

      const existing = await tools.createCoachNote(change);
      expect(existing).toMatchObject({ status: 'already_existed', key: 'swap-tuesday-ride', date: '2026-12-17', original_date: '2026-12-15' });
      expect((await replace(existing)).status).toBe('replaced');
      expect(state.events).toHaveLength(1);
    });
  });

  describe('without access', () => {
    it.each([401, 403, 404])('fails on a %i, and never writes as the athlete', async (status) => {
      state.refuseCoach = status;
      await expect(tools.createCoachNote(review)).rejects.toThrow(CoachAccessError);
      await expect(tools.postCoachComment({ activity_id: 'i5', comment: 'Nice' })).rejects.toThrow('nothing was posted');
      expect(writes().every((r) => r.auth === COACH_AUTH)).toBe(true);
      expect(state.events).toEqual([]);
      expect(state.messages).toEqual([]);
    });

    it('gives an error, not an empty list, when the coach can’t be identified', async () => {
      state.refuseLookup = 401;
      await expect(tools.getCoachNotes({})).rejects.toThrow(CoachAccessError);
    });

    it("refuses a key that is the athlete's own", async () => {
      state.coachKeyOwner = ATHLETE;
      await expect(tools.postCoachComment({ activity_id: 'i5', comment: 'Nice' })).rejects.toThrow("belongs to the athlete's own account");
      await expect(tools.createCoachNote(review)).rejects.toThrow(CoachAccessError);
      expect(writes()).toEqual([]);
    });
  });
});
