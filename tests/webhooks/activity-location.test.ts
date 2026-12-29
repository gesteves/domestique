import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({ getRedisClient: vi.fn(async () => redis) }));

import { ApiError, IntervalsApiError, type ErrorCategory } from '../../src/errors/index.js';
import { ActivityLocationQueue, ACTIVITY_LOCATION_KEY_PREFIX, startPosition } from '../../src/webhooks/activity-location.js';

const track = (lats: Array<number | null>, lngs: Array<number | null>) => [
  { type: 'time', data: lats.map((_, i) => i) },
  { type: 'latlng', data: lats, data2: lngs },
];
const boise = {
  address_components: [
    { long_name: 'Boise', types: ['locality'] },
    { long_name: 'Idaho', types: ['administrative_area_level_1'] },
    { long_name: 'United States', types: ['country'] },
  ],
};
const failure = (category: ErrorCategory) => new ApiError('nope', category, false, { operation: 'test' }, 'intervals');

describe('startPosition', () => {
  it('is the first real fix, rounded', () => {
    expect(startPosition(track([null, 0, 43.61234, 43.7], [null, 0, -116.20288, -116.3]))).toEqual([43.612, -116.203]);
  });

  it('is null without GPS', () => {
    expect(startPosition([{ type: 'time', data: [0] }])).toBeNull();
    expect(startPosition(track([null], [null]))).toBeNull();
  });
});

describe('ActivityLocationQueue', () => {
  const intervals = {
    hasCustomField: vi.fn(),
    getOwnActivitySummary: vi.fn(),
    getActivityStreams: vi.fn(),
    updateActivity: vi.fn(),
  };
  const geocoding = { reverseGeocode: vi.fn() };
  const pending = () => redis.zsets.get(`${ACTIVITY_LOCATION_KEY_PREFIX}:pending`)?.size ?? 0;

  beforeEach(() => {
    redis.strings.clear();
    redis.zsets.clear();
    intervals.hasCustomField.mockReset().mockResolvedValue(true);
    intervals.getOwnActivitySummary.mockReset().mockResolvedValue({ id: 'i1', is_indoor: false });
    intervals.getActivityStreams.mockReset().mockResolvedValue(track([43.61234], [-116.20288]));
    intervals.updateActivity.mockReset().mockResolvedValue(undefined);
    geocoding.reverseGeocode.mockReset().mockResolvedValue(boise);
  });

  async function run(principal = 'user-1') {
    const queue = new ActivityLocationQueue({
      resolveIntervals: async (key) => (key === 'user-1' ? (intervals as never) : null),
      geocoding,
    });
    await queue.enqueue(principal, 'i1');
    await queue.sweep();
  }

  it('saves where an outdoor activity started', async () => {
    await run();
    expect(geocoding.reverseGeocode).toHaveBeenCalledWith(43.612, -116.203);
    expect(intervals.updateActivity.mock.calls).toEqual([['i1', { Location: 'Boise, Idaho' }]]);
    expect(pending()).toBe(0);
  });

  it('names the real road of a Rouvy ride', async () => {
    intervals.getOwnActivitySummary.mockResolvedValue({ is_indoor: true, is_virtual: true, virtual_app: 'Rouvy' });
    await run();
    expect(intervals.updateActivity).toHaveBeenCalledOnce();
  });

  it.each([
    ['on Zwift', { is_indoor: true, is_virtual: true, virtual_app: 'Zwift' }],
    ['in another virtual world', { is_indoor: true, is_virtual: true, virtual_app: 'MyWhoosh' }],
    ['with a location already', { is_indoor: false, location: 'Home' }],
    ['with no data (Strava)', { unavailable: true }],
    ["of another athlete", null],
  ])('leaves an activity %s alone', async (_name, activity) => {
    intervals.getOwnActivitySummary.mockResolvedValue(activity);
    await run();
    expect(geocoding.reverseGeocode).not.toHaveBeenCalled();
    expect(intervals.updateActivity).not.toHaveBeenCalled();
    expect(pending()).toBe(0);
  });

  it('does nothing for an athlete without the field, or who is gone', async () => {
    intervals.hasCustomField.mockResolvedValue(false);
    await run();
    await run('gone');
    expect(intervals.getOwnActivitySummary).not.toHaveBeenCalled();
    expect(pending()).toBe(0);
  });

  it('saves nothing without GPS or a name', async () => {
    intervals.getActivityStreams.mockResolvedValueOnce([]);
    await run();
    expect(geocoding.reverseGeocode).not.toHaveBeenCalled();
    geocoding.reverseGeocode.mockResolvedValue(null);
    await run();
    expect(intervals.updateActivity).not.toHaveBeenCalled();
    expect(pending()).toBe(0);
  });

  it('retries an outage, and drops what a retry cannot fix', async () => {
    geocoding.reverseGeocode.mockRejectedValueOnce(failure('service_unavailable'));
    await run();
    expect(pending()).toBe(1);

    redis.zsets.clear();
    for (const category of ['authorization', 'not_found'] as const) {
      intervals.updateActivity.mockRejectedValueOnce(failure(category));
      await run();
      expect(pending()).toBe(0);
    }
    intervals.updateActivity.mockRejectedValueOnce(IntervalsApiError.fromHttpStatus(422, { operation: 'update activity' }));
    await run();
    expect(pending()).toBe(0);
  });
});
