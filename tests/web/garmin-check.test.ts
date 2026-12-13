import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getActivities = vi.fn();
const verifyKey = vi.fn();
const clearCachedToken = vi.fn();
vi.mock('../../src/clients/garmin.js', () => ({
  GarminClient: vi.fn(function () {
    return { getActivities, verifyKey, clearCachedToken };
  }),
}));

import { GarminClient } from '../../src/clients/garmin.js';
import { GarminApiError } from '../../src/errors/index.js';
import { checkGarmin, forgetGarminToken, verifyGarminKey } from '../../src/web/garmin-check.js';

const rejected = () => GarminApiError.keyRejected({ operation: 'exchange personal API key' }, 401);

describe('checkGarmin', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T15:00:00Z'));
    getActivities.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the past two weeks with the athlete's key and returns the latest activity with its Training Effect", async () => {
    getActivities.mockResolvedValue([
      { id: '1', name: 'Older', start_time: '2026-12-11T22:42:00Z', activity_type: 'Cycling' },
      { id: '2', name: 'Zwift - TrainerRoad: Boarstone', start_time: '2026-12-12T22:39:48Z', activity_type: 'Cycling', training_effect: { aerobic: 4.6, label: 'Tempo' } },
    ]);

    expect(await checkGarmin('key', 'user-2')).toEqual({
      ok: true,
      latest: { name: 'Zwift - TrainerRoad: Boarstone', startTime: '2026-12-12T22:39:48Z', trainingEffect: { aerobic: 4.6, label: 'Tempo' } },
    });
    expect(GarminClient).toHaveBeenCalledWith({ apiKey: 'key', tokenScope: 'user-2' });
    expect(getActivities).toHaveBeenCalledWith('2026-11-29', '2026-12-13');
  });

  it('says the key works when there are no recent activities', async () => {
    getActivities.mockResolvedValue([]);
    expect(await checkGarmin('key', undefined)).toEqual({ ok: true, latest: null });
  });

  it('tells a rejected key apart from Garmin being unreachable', async () => {
    getActivities.mockRejectedValue(rejected());
    expect(await checkGarmin('key', undefined)).toEqual({ ok: false, problem: 'rejected' });

    getActivities.mockRejectedValue(GarminApiError.networkError({ operation: 'fetch activities' }));
    expect(await checkGarmin('key', undefined)).toEqual({ ok: false, problem: 'unreachable' });
  });
});

describe('verifyGarminKey', () => {
  beforeEach(() => {
    verifyKey.mockReset();
  });

  it('returns null for a key Garmin accepts, and the problem otherwise', async () => {
    verifyKey.mockResolvedValue(undefined);
    expect(await verifyGarminKey('good')).toBeNull();

    verifyKey.mockRejectedValue(rejected());
    expect(await verifyGarminKey('bad')).toBe('rejected');

    verifyKey.mockRejectedValue(new Error('timed out'));
    expect(await verifyGarminKey('slow')).toBe('unreachable');
  });
});

describe('forgetGarminToken', () => {
  it("clears the athlete's cached token", async () => {
    await forgetGarminToken('user-2');
    expect(GarminClient).toHaveBeenCalledWith({ apiKey: '', tokenScope: 'user-2' });
    expect(clearCachedToken).toHaveBeenCalled();
  });
});
