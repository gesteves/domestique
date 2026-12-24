import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getUpcomingWorkouts = vi.fn();
vi.mock('../../src/clients/trainerroad.js', () => ({
  TrainerRoadClient: vi.fn(function () {
    return { getUpcomingWorkouts };
  }),
}));

import { TrainerRoadClient } from '../../src/clients/trainerroad.js';
import { TrainerRoadApiError } from '../../src/errors/index.js';
import { checkTrainerRoad } from '../../src/web/trainerroad-check.js';

const workout = (name: string, scheduled_for: string) => ({ id: name, name, scheduled_for, source: 'trainerroad' });

describe('checkTrainerRoad', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T15:00:00Z'));
    getUpcomingWorkouts.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the athlete's own feed and returns the next workout that hasn't started", async () => {
    getUpcomingWorkouts.mockResolvedValue([
      workout('Later', '2026-12-13T12:00:00Z'),
      workout('This morning', '2026-12-11T12:00:00Z'),
      workout('Tomorrow', '2026-12-12T00:00:00.000Z'),
    ]);

    expect(await checkTrainerRoad('https://www.trainerroad.com/feed', 'user-2', ['cycling'])).toEqual({
      ok: true,
      next: { name: 'Tomorrow', scheduledFor: '2026-12-12T00:00:00.000Z', allDay: true },
    });
    expect(TrainerRoadClient).toHaveBeenCalledWith({ calendarUrl: 'https://www.trainerroad.com/feed', cacheScope: 'user-2', sports: ['cycling'] });
    expect(getUpcomingWorkouts).toHaveBeenCalledWith(14);
  });

  it("keeps today's all-day workout", async () => {
    getUpcomingWorkouts.mockResolvedValue([workout('Today', '2026-12-11T00:00:00.000Z')]);
    expect(await checkTrainerRoad('u', undefined, null)).toMatchObject({ ok: true, next: { name: 'Today', allDay: true } });
  });

  it('says so when nothing is planned', async () => {
    getUpcomingWorkouts.mockResolvedValue([]);
    expect(await checkTrainerRoad('u', undefined, null)).toEqual({ ok: true, next: null });
  });

  it.each([
    ['rejected', "a link that's gone", TrainerRoadApiError.fromHttpStatus(404, { operation: 'fetch calendar' })],
    ['rejected', "something that isn't a calendar", TrainerRoadApiError.parseError({ operation: 'fetch calendar' })],
    ['unreachable', 'TrainerRoad being down', TrainerRoadApiError.fromHttpStatus(503, { operation: 'fetch calendar' })],
    ['unreachable', 'no connection', TrainerRoadApiError.networkError({ operation: 'fetch calendar' })],
    ['unreachable', 'a timeout', new Error('Timed out')],
  ])('reports %s for %s', async (problem, _what, error) => {
    getUpcomingWorkouts.mockRejectedValue(error);
    expect(await checkTrainerRoad('u', undefined, null)).toEqual({ ok: false, problem });
  });
});
