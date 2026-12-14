import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { StrideClient } from '../../src/clients/stride.js';
import { StrideApiError } from '../../src/errors/index.js';
import { checkStride } from '../../src/web/stride-check.js';

const getAthlete = vi.fn();
const listActivities = vi.fn();
const client = { getAthlete, listActivities } as unknown as StrideClient;

describe('checkStride', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 8 PM in Denver on Dec 13 is already Dec 14 in UTC.
    vi.setSystemTime(new Date('2026-12-14T03:00:00Z'));
    getAthlete.mockReset().mockResolvedValue({ id: 'usr_1', timezone: 'America/Denver', has_subscription: true });
    listActivities.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the next planned session from the athlete's today, read as wall-clock time", async () => {
    listActivities.mockResolvedValue([
      { id: 'act_done', name: 'Done', planned_at: '2026-12-13T06:00:00Z', started_at: '2026-12-13T06:05:00Z' },
      { id: 'act_2', name: 'Threshold', planned_at: '2026-12-16T06:30:00Z' },
      { id: 'act_1', name: 'Easy spin', planned_at: '2026-12-13T18:00:00Z' },
    ]);

    expect(await checkStride(client)).toEqual({ ok: true, next: { name: 'Easy spin', plannedFor: '2026-12-13T18:00:00Z' } });
    expect(listActivities).toHaveBeenCalledWith('2026-12-13', '2026-12-27');
  });

  it('says when nothing is planned', async () => {
    listActivities.mockResolvedValue([]);
    expect(await checkStride(client)).toEqual({ ok: true, next: null });
  });

  it('reports a lapsed subscription', async () => {
    getAthlete.mockResolvedValue({ id: 'usr_1', has_subscription: false });
    expect(await checkStride(client)).toEqual({ ok: false, problem: 'subscription' });

    getAthlete.mockRejectedValue(StrideApiError.fromHttpStatus(402, { operation: 'x' }, 'subscription_required'));
    expect(await checkStride(client)).toEqual({ ok: false, problem: 'subscription' });
  });

  it('asks to reconnect when access was revoked', async () => {
    getAthlete.mockRejectedValue(StrideApiError.reconnectError('Stride refused the refresh token'));
    expect(await checkStride(client)).toEqual({ ok: false, problem: 'reconnect' });
  });

  it("says Stride couldn't be reached otherwise", async () => {
    getAthlete.mockRejectedValue(StrideApiError.fromHttpStatus(503, { operation: 'x' }));
    expect(await checkStride(client)).toEqual({ ok: false, problem: 'unreachable' });
  });
});
