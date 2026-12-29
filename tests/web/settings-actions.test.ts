import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SavedRoutine } from '../../src/users/routines.js';

// Next's request-bound helpers: redirect throws, as it does in an action.
vi.mock('next/navigation.js', () => ({
  redirect: vi.fn((to: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT ${to}`), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  }),
}));
vi.mock('next/cache.js', () => ({ revalidatePath: vi.fn() }));

const session = vi.hoisted(() => ({
  viewer: null as null | { userId: string; name: string; principal: { key: string; athleteId: string; isOwner: boolean } },
  web: null as null | Record<string, unknown>,
}));
vi.mock('../../src/web/session.js', () => ({
  webServices: () => session.web,
  currentViewer: async () => session.viewer,
}));

const garmin = vi.hoisted(() => ({ checkGarmin: vi.fn(), forgetGarminToken: vi.fn() }));
vi.mock('../../src/web/garmin-check.js', () => garmin);

const trainerroad = vi.hoisted(() => ({ isCalendarFeed: vi.fn() }));
vi.mock('../../src/web/trainerroad-check.js', () => trainerroad);

const customFields = vi.hoisted(() => ({ addMissingFields: vi.fn() }));
vi.mock('../../src/web/custom-fields.js', () => customFields);

import { addLocationField, addWhoopFields, disconnectApp, disconnectWhoop, removeGarminApiKey, runRoutine, saveGarminApiKey, saveRoutine, saveTrainerRoadSettings, setRoutinePaused } from '../../src/web/settings-actions.js';

const URL_ = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';

const saved: SavedRoutine = {
  id: 'r1',
  name: 'Workout analysis',
  trigger: 'activity_uploaded',
  sports: ['Ride'],
  waitForWhoop: false,
  paused: false,
  url: URL_,
  token: '',
  needsSetup: false,
  tokenUnreadable: true,
};

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) data.append(name, v);
  }
  return data;
}

const routines = { get: vi.fn(), update: vi.fn(), create: vi.fn(), setPaused: vi.fn() };
const settings = { setGarminApiKey: vi.fn(), setTrainerRoadSports: vi.fn(), setTrainerRoadCalendarUrl: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  session.web = { routines, settings, invalidate: vi.fn() };
  garmin.checkGarmin.mockResolvedValue({ ok: true, latest: null });
  session.viewer = { userId: 'u1', name: 'Ana', principal: { key: 'u1', athleteId: 'i1', isOwner: false } };
});

describe('settings actions', () => {
  it('sends someone signed out to sign in, without touching anything', async () => {
    session.viewer = null;
    await expect(setRoutinePaused(form({ routineId: 'r1', paused: 'true' }))).rejects.toThrow('NEXT_REDIRECT /login');
    expect(routines.setPaused).not.toHaveBeenCalled();
  });

  it("asks for the token again when editing a task whose saved token can't be read", async () => {
    routines.get.mockResolvedValue(saved);
    const result = await saveRoutine(
      { saved: false, error: null },
      form({ routineId: 'r1', name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], url: URL_, token: '' })
    );
    expect(result).toEqual({ saved: false, error: "Domestique can't read the saved token. Paste it again.", field: 'token' });
    expect(routines.update).not.toHaveBeenCalled();
  });

  it('asks for the token when finishing a task Claude added', async () => {
    routines.get.mockResolvedValue({ ...saved, url: null, needsSetup: true, tokenUnreadable: false });
    const result = await saveRoutine(
      { saved: false, error: null },
      form({ routineId: 'r1', name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], url: URL_, token: '' })
    );
    expect(result).toEqual({ saved: false, error: 'Paste the token.', field: 'token' });
    expect(routines.update).not.toHaveBeenCalled();
  });

  it("won't run a task Claude added until it has its URL and token", async () => {
    routines.get.mockResolvedValue({ ...saved, url: null, needsSetup: true, tokenUnreadable: false });
    const result = await runRoutine({ error: null, needsPermission: false, started: null }, form({ routineId: 'r1', activityId: '' }));
    expect(result.error).toBe("This task doesn't have its trigger URL and token yet. Add them under Edit.");
  });

  it("won't run a task whose saved token can't be read", async () => {
    routines.get.mockResolvedValue(saved);
    const result = await runRoutine({ error: null, needsPermission: false, started: null }, form({ routineId: 'r1', activityId: '' }));
    expect(result.error).toBe("Domestique can't read this task's saved token. Paste a new token under Edit.");
    expect(result.started).toBeNull();
  });
});

describe('TrainerRoad settings', () => {
  const initial = { saved: false, error: null };
  const LINK = 'https://www.trainerroad.com/app/calendar/ical/new';

  it("saves the sports, keeping the saved link when the field is blank, and rebuilds the athlete's tools", async () => {
    expect(await saveTrainerRoadSettings(initial, form({ calendarUrl: ' ', sports: ['cycling', 'bogus'] }))).toEqual({ saved: true, error: null });
    expect(settings.setTrainerRoadSports).toHaveBeenCalledWith('u1', ['cycling']);
    expect(settings.setTrainerRoadCalendarUrl).not.toHaveBeenCalled();
    expect(session.web!.invalidate).toHaveBeenCalledWith('u1');
  });

  it('saves a new link along with the sports; all of them is no choice', async () => {
    trainerroad.isCalendarFeed.mockResolvedValue(true);
    await saveTrainerRoadSettings(initial, form({ calendarUrl: LINK, sports: ['swimming', 'running', 'cycling'] }));
    expect(settings.setTrainerRoadCalendarUrl).toHaveBeenCalledWith('u1', LINK);
    expect(settings.setTrainerRoadSports).toHaveBeenCalledWith('u1', null);
  });

  it.each([
    ['no sports', { calendarUrl: LINK }, /Pick at least one/],
    ['a link from elsewhere', { calendarUrl: 'https://example.com/ical', sports: ['cycling'] }, /isn't a TrainerRoad calendar link/],
    ["a link that isn't a calendar", { calendarUrl: LINK, sports: ['cycling'] }, /didn't return a calendar/],
  ])('saves nothing with %s', async (_what, fields, error) => {
    trainerroad.isCalendarFeed.mockResolvedValue(false);
    expect((await saveTrainerRoadSettings(initial, form(fields as Record<string, string | string[]>))).error).toMatch(error);
    expect(settings.setTrainerRoadSports).not.toHaveBeenCalled();
    expect(settings.setTrainerRoadCalendarUrl).not.toHaveBeenCalled();
  });
});

describe('disconnecting', () => {
  it("disconnects only the signed-in athlete's Whoop and apps", async () => {
    const whoopConnect = { disconnect: vi.fn() };
    const apps = { disconnect: vi.fn() };
    session.web = { whoopConnect, apps, invalidate: vi.fn() };

    await disconnectWhoop();
    await disconnectApp(form({ clientId: 'claude' }));
    await disconnectApp(form({}));

    expect(whoopConnect.disconnect).toHaveBeenCalledExactlyOnceWith(session.viewer!.principal);
    expect(apps.disconnect).toHaveBeenCalledExactlyOnceWith('u1', 'claude');
  });
});

describe('admin actions', () => {
  it('lets only the owner invite, and says what is wrong with an ID', async () => {
    const { inviteAthlete } = await import('../../src/web/admin-actions.js');
    const directory = { addInvite: vi.fn() };
    session.web = { directory };
    const empty = { error: null, invited: null };
    await expect(inviteAthlete(empty, form({ athleteId: 'i2' }))).rejects.toThrow('Only the owner');
    expect(directory.addInvite).not.toHaveBeenCalled();

    session.viewer!.principal.isOwner = true;
    directory.addInvite.mockResolvedValueOnce('invalid');
    expect(await inviteAthlete(empty, form({ athleteId: 'x' }))).toMatchObject({ field: 'athleteId', invited: null });
    directory.addInvite.mockResolvedValueOnce('owner');
    expect(await inviteAthlete(empty, form({ athleteId: 'i1' }))).toMatchObject({ field: 'athleteId', invited: null });
  });

  it("drops a withdrawn athlete's cached tools", async () => {
    const { withdrawInvite } = await import('../../src/web/admin-actions.js');
    const invited = new Set(['i2']);
    const directory = {
      principalForAthlete: vi.fn(async (id: string) => (invited.has(id) ? { key: 'user-2', athleteId: id, isOwner: false } : null)),
      removeInvite: vi.fn(async (id: string) => void invited.delete(id)),
    };
    const invalidate = vi.fn();
    session.web = { directory, invalidate };
    session.viewer = { userId: 'owner', name: 'Owner', principal: { key: 'owner', athleteId: 'i1', isOwner: true } };

    await withdrawInvite(form({ athleteId: 'i2' }));

    expect(directory.removeInvite).toHaveBeenCalledWith('i2');
    expect(invalidate).toHaveBeenCalledWith('user-2');
  });

  it("refuses to delete an athlete's data for anyone but the owner, or while they're invited", async () => {
    const { deleteAthleteData } = await import('../../src/web/admin-actions.js');
    const directory = {
      isOwnerAthlete: () => false,
      isInvited: vi.fn(async () => true),
      userIdForAthlete: vi.fn(async () => 'user-2'),
      deleteUser: vi.fn(),
    };
    session.web = { directory, invalidate: vi.fn(), routines: { list: async () => [] }, whoopConnect: null };

    session.viewer = { userId: 'u2', name: 'Athlete', principal: { key: 'u2', athleteId: 'i2', isOwner: false } };
    await expect(deleteAthleteData(form({ athleteId: 'i3' }))).rejects.toThrow('Only the owner');

    session.viewer = { userId: 'owner', name: 'Owner', principal: { key: 'owner', athleteId: 'i1', isOwner: true } };
    await expect(deleteAthleteData(form({ athleteId: 'i2' }))).rejects.toThrow('Remove their invite');
    expect(directory.deleteUser).not.toHaveBeenCalled();
  });
});

describe('Garmin key', () => {
  const INITIAL = { saved: false, error: null };

  it('asks for a key when the field is blank', async () => {
    expect(await saveGarminApiKey(INITIAL, form({ apiKey: '   ' }))).toEqual({ saved: false, error: 'Paste your Garmin API key.', field: 'apiKey' });
    expect(settings.setGarminApiKey).not.toHaveBeenCalled();
  });

  it('saves a trimmed key, drops the old cached token, and rebuilds the tools', async () => {
    expect(await saveGarminApiKey(INITIAL, form({ apiKey: '  good-key  ' }))).toEqual({ saved: true, error: null });

    expect(settings.setGarminApiKey).toHaveBeenCalledWith('u1', 'good-key');
    expect(garmin.forgetGarminToken).toHaveBeenCalledWith('u1');
    expect(session.web!.invalidate).toHaveBeenCalledWith('u1');
  });

  it("doesn't save a key Garmin refuses", async () => {
    garmin.checkGarmin.mockResolvedValue({ ok: false, problem: 'rejected' });
    expect(await saveGarminApiKey(INITIAL, form({ apiKey: 'bad-key' }))).toMatchObject({
      saved: false,
      error: expect.stringContaining("Garmin didn't accept this key"),
      field: 'apiKey',
    });
    expect(settings.setGarminApiKey).not.toHaveBeenCalled();
  });

  it("saves a key that couldn't be checked, since Garmin may only be down", async () => {
    garmin.checkGarmin.mockResolvedValue({ ok: false, problem: 'unreachable' });
    expect(await saveGarminApiKey(INITIAL, form({ apiKey: 'good-key' }))).toEqual({ saved: true, error: null });
    expect(settings.setGarminApiKey).toHaveBeenCalledWith('u1', 'good-key');
  });

  it('removes the key and its cached token', async () => {
    await removeGarminApiKey();
    expect(settings.setGarminApiKey).toHaveBeenCalledWith('u1', null);
    expect(garmin.forgetGarminToken).toHaveBeenCalledWith('u1');
    expect(session.web!.invalidate).toHaveBeenCalledWith('u1');
  });
});

describe('adding custom fields', () => {
  const START = { error: null, needsPermission: false };

  it.each([
    ['location', addLocationField, ['Location'], '/settings?intervals=field_added'],
    ['Whoop', addWhoopFields, ['WhoopStrain', 'WhoopSleepPerformance', 'WhoopRecovery', 'WhoopWorkoutStrain'], '/settings?whoop=fields_added'],
  ])('creates the %s fields, rebuilds the tools and says so', async (_name, action, codes, to) => {
    customFields.addMissingFields.mockResolvedValue({ status: 'added', added: codes });
    await expect(action(START, new FormData())).rejects.toThrow(`NEXT_REDIRECT ${to}`);
    expect(customFields.addMissingFields.mock.calls[0][2].map((f: { code: string }) => f.code)).toEqual(codes);
    expect(session.web?.invalidate).toHaveBeenCalledWith('u1');
  });

  it('offers to reconnect when Intervals.icu refuses', async () => {
    customFields.addMissingFields.mockResolvedValue({ status: 'needs_permission', added: [] });
    expect(await addLocationField(START, new FormData())).toMatchObject({ needsPermission: true });
    customFields.addMissingFields.mockResolvedValue({ status: 'error', added: [] });
    expect(await addLocationField(START, new FormData())).toMatchObject({ needsPermission: false, error: expect.stringContaining('Try again') });
  });
});
