import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logInfo: vi.fn(), logWarn: vi.fn() }));

import { logInfo } from '../../src/utils/logger.js';
import {
  createIntervalsWebhookHandler,
  describeEventFields,
  MAX_BODY_BYTES,
} from '../../src/webhooks/intervals.js';

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost/webhooks/intervals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('createIntervalsWebhookHandler', () => {
  const setup = () => {
    const onEvent = vi.fn(async () => {});
    return { onEvent, handle: createIntervalsWebhookHandler({ secret: 'hook-secret', onEvent }) };
  };

  it('passes each event to the handler and answers 200', async () => {
    const { onEvent, handle } = setup();
    const res = await handle(
      post({
        secret: 'hook-secret',
        events: [
          { athlete_id: 'i1', type: 'ACTIVITY_UPLOADED', activity: { id: 'i100' } },
          { athlete_id: 2, type: 'APP_SCOPE_CHANGED' },
        ],
      })
    );
    expect(res.status).toBe(200);
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({ athlete_id: 'i1', type: 'ACTIVITY_UPLOADED' }));
    // Numeric athlete IDs arrive as strings.
    expect(onEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({ athlete_id: '2' }));
  });

  it.each([
    ['a wrong secret', { secret: 'nope', events: [] }],
    ['no secret', { events: [] }],
  ])('rejects %s with 401', async (_label, body) => {
    const { onEvent, handle } = setup();
    const res = await handle(post(body));
    expect(res.status).toBe(401);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('rejects a body that is not JSON', async () => {
    const { handle } = setup();
    expect((await handle(post('not json'))).status).toBe(400);
  });

  it('rejects a payload without an events list', async () => {
    const { handle } = setup();
    expect((await handle(post({ secret: 'hook-secret' }))).status).toBe(400);
  });

  it('skips malformed events', async () => {
    const { onEvent, handle } = setup();
    const res = await handle(post({ secret: 'hook-secret', events: [{ type: 'ACTIVITY_UPLOADED' }, null] }));
    expect(res.status).toBe(200);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('rejects an oversized body', async () => {
    const { handle } = setup();
    const res = await handle(post('x'.repeat(MAX_BODY_BYTES + 1)));
    expect(res.status).toBe(413);
  });

  it('propagates a handler failure so the delivery can be retried', async () => {
    const onEvent = vi.fn(async () => {
      throw new Error('redis down');
    });
    const handle = createIntervalsWebhookHandler({ secret: 'hook-secret', onEvent });
    await expect(
      handle(post({ secret: 'hook-secret', events: [{ athlete_id: 'i1', type: 'ACTIVITY_UPLOADED' }] }))
    ).rejects.toThrow('redis down');
  });

  describe('logging', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.mocked(logInfo).mockClear();
    });

    const fitness = {
      athlete_id: 'i1',
      type: 'FITNESS_UPDATED',
      timestamp: '2026-12-13T18:00:00Z',
      records: [{ id: '2026-12-13', ctl: 60 }],
      athlete: { id: 'i1', name: 'Test' },
    };

    it('logs each event with a summary of its fields', async () => {
      const { handle } = setup();
      await handle(post({ secret: 'hook-secret', events: [fitness] }));
      expect(logInfo).toHaveBeenCalledWith(
        'IntervalsWebhook',
        'FITNESS_UPDATED for athlete i1: timestamp=2026-12-13T18:00:00Z, records=(array of 1), athlete={id,name}'
      );
      expect(logInfo).toHaveBeenCalledTimes(1);
    });

    it("logs each event's full JSON when LOG_INTERVALS_WEBHOOKS is on", async () => {
      vi.stubEnv('LOG_INTERVALS_WEBHOOKS', 'true');
      const { handle } = setup();
      await handle(post({ secret: 'hook-secret', events: [fitness] }));
      expect(logInfo).toHaveBeenCalledWith('IntervalsWebhook', `FITNESS_UPDATED payload: ${JSON.stringify(fitness)}`);
    });

    it('cuts a very long payload', async () => {
      vi.stubEnv('LOG_INTERVALS_WEBHOOKS', 'true');
      const { handle } = setup();
      await handle(
        post({ secret: 'hook-secret', events: [{ athlete_id: 'i1', type: 'ACTIVITY_UPDATED', note: 'x'.repeat(20000) }] })
      );
      const line = vi.mocked(logInfo).mock.calls.map((c) => c[1]).find((m) => m.includes('payload'))!;
      expect(line).toMatch(/… \(cut, \d+ characters in all\)$/);
      expect(line.length).toBeLessThan(17 * 1024);
    });

    it('describes an event with no other fields', () => {
      expect(describeEventFields({ athlete_id: 'i1', type: 'APP_SCOPE_CHANGED' })).toBe('(no other fields)');
    });
  });
});
