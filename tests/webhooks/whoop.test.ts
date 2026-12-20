import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHmac } from 'crypto';
import { FakeRedis } from './fake-redis.js';
import { getRedisClient } from '../../src/utils/redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import {
  createWhoopWebhookHandler,
  isFreshTimestamp,
  MAX_BODY_BYTES,
  verifyWhoopSignature,
  type WhoopEventHandlers,
} from '../../src/webhooks/whoop.js';

const SECRET = 'test-whoop-client-secret';
const USER_ID = 10129;
const OTHER_USER_ID = 20258;

function sign(body: string, timestamp: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(timestamp).update(body).digest('base64');
}

function payload(overrides: Record<string, unknown> = {}) {
  return { user_id: USER_ID, id: 'w-uuid-1', type: 'workout.updated', trace_id: 'trace-1', ...overrides };
}

describe('verifyWhoopSignature', () => {
  const body = JSON.stringify(payload());
  const ts = '1752069600000';

  it('accepts a signature over timestamp + raw body', () => {
    expect(verifyWhoopSignature(Buffer.from(body), ts, sign(body, ts), SECRET)).toBe(true);
  });

  it('rejects a tampered body, another timestamp, another secret, or empty headers', () => {
    const signature = sign(body, ts);
    expect(verifyWhoopSignature(Buffer.from(body + ' '), ts, signature, SECRET)).toBe(false);
    expect(verifyWhoopSignature(Buffer.from(body), '1752069600001', signature, SECRET)).toBe(false);
    expect(verifyWhoopSignature(Buffer.from(body), ts, signature, 'other')).toBe(false);
    expect(verifyWhoopSignature(Buffer.from(body), '', signature, SECRET)).toBe(false);
    expect(verifyWhoopSignature(Buffer.from(body), ts, '', SECRET)).toBe(false);
  });
});

describe('isFreshTimestamp', () => {
  const now = 1_752_069_600_000;
  it('accepts up to five minutes of skew either way', () => {
    expect(isFreshTimestamp(String(now - 5 * 60_000), now)).toBe(true);
    expect(isFreshTimestamp(String(now + 5 * 60_000), now)).toBe(true);
  });
  it('rejects older, newer, or non-numeric timestamps', () => {
    expect(isFreshTimestamp(String(now - 5 * 60_000 - 1), now)).toBe(false);
    expect(isFreshTimestamp(String(now + 5 * 60_000 + 1), now)).toBe(false);
    expect(isFreshTimestamp('soon', now)).toBe(false);
  });
});

describe('createWhoopWebhookHandler', () => {
  let handle: (req: Request) => Promise<Response>;
  const url = 'http://localhost/webhooks/whoop';
  let resolvePrincipalKey: ReturnType<typeof vi.fn>;
  let handler: ReturnType<typeof vi.fn>;

  async function start(handlers?: WhoopEventHandlers) {
    handle = createWhoopWebhookHandler({
      resolvePrincipalKey: resolvePrincipalKey as any,
      clientSecret: SECRET,
      handlers: handlers ?? { 'workout.updated': [handler] },
    });
  }

  function post(body: string, headers: Record<string, string> = {}) {
    const ts = String(Date.now());
    return handle(new Request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WHOOP-Signature': sign(body, ts),
        'X-WHOOP-Signature-Timestamp': ts,
        ...headers,
      },
      body,
    }));
  }

  beforeEach(() => {
    redis.strings.clear();
    redis.ttls.clear();
    resolvePrincipalKey = vi.fn(async (id: number) => (id === USER_ID ? 'owner' : id === OTHER_USER_ID ? 'user-2' : null));
    handler = vi.fn().mockResolvedValue(undefined);
  });

  it('runs the handlers for a signed event from the owner and answers 200', async () => {
    await start();
    const response = await post(JSON.stringify(payload()));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledExactlyOnceWith(payload(), 'owner');
    expect(resolvePrincipalKey).toHaveBeenCalledWith(USER_ID);
    // The whole ±5-minute signature window, or a replay late in it would get through.
    expect(redis.ttls.get('whoop:webhook:workout.updated:trace-1')).toBe(600);
  });

  it('passes the principal of the athlete who linked the Whoop user', async () => {
    await start();
    const event = payload({ user_id: OTHER_USER_ID });
    expect((await post(JSON.stringify(event))).status).toBe(200);
    expect(handler).toHaveBeenCalledExactlyOnceWith(event, 'user-2');
  });

  it('answers 401 for a bad signature, missing headers, or a stale timestamp', async () => {
    await start();
    const body = JSON.stringify(payload());

    expect((await post(body, { 'X-WHOOP-Signature': 'nope' })).status).toBe(401);
    const stale = String(Date.now() - 10 * 60_000);
    expect((await post(body, { 'X-WHOOP-Signature-Timestamp': stale, 'X-WHOOP-Signature': sign(body, stale) })).status).toBe(401);
    const bare = await handle(new Request(url, { method: 'POST', body }));
    expect(bare.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 413 for a body over the size limit', async () => {
    await start();
    const body = JSON.stringify(payload({ padding: 'x'.repeat(MAX_BODY_BYTES) }));

    expect((await post(body)).status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 400 for invalid JSON or a malformed payload', async () => {
    await start();
    expect((await post('{not json')).status).toBe(400);
    expect((await post(JSON.stringify(payload({ user_id: '10129' })))).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 200 and does nothing for a Whoop user nobody linked', async () => {
    await start();
    const response = await post(JSON.stringify(payload({ user_id: 999 })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
    expect(handler).not.toHaveBeenCalled();
    expect(redis.strings.size).toBe(0);
  });

  it('answers 500 when the user lookup fails, so Whoop retries', async () => {
    resolvePrincipalKey.mockRejectedValue(new Error('whoop down'));
    await start();
    expect((await post(JSON.stringify(payload()))).status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 500 when Redis is down, so Whoop retries instead of the request hanging', async () => {
    vi.mocked(getRedisClient).mockRejectedValueOnce(new Error('Redis is unavailable'));
    await start();
    expect((await post(JSON.stringify(payload()))).status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 200 and does nothing for an event type with no handler', async () => {
    await start();
    const response = await post(JSON.stringify(payload({ type: 'sleep.updated' })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
    expect(handler).not.toHaveBeenCalled();
    expect(redis.strings.size).toBe(0);
  });

  it('answers 200 and does nothing when the trace ID was already handled', async () => {
    await start();
    await post(JSON.stringify(payload()));
    const response = await post(JSON.stringify(payload()));

    expect(await response.json()).toEqual({ ok: true, duplicate: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('lets a later update for the same workout through (new trace ID)', async () => {
    await start();
    await post(JSON.stringify(payload()));
    await post(JSON.stringify(payload({ trace_id: 'trace-2' })));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('handles sleep.updated and recovery.updated that share a trace ID', async () => {
    const recovery = vi.fn().mockResolvedValue(undefined);
    await start({ 'sleep.updated': [handler], 'recovery.updated': [recovery] });
    const sleepEvent = payload({ id: 'sleep-1', type: 'sleep.updated' });
    const recoveryEvent = payload({ id: 'sleep-1', type: 'recovery.updated' });

    expect(await (await post(JSON.stringify(sleepEvent))).json()).toEqual({ ok: true });
    expect(await (await post(JSON.stringify(recoveryEvent))).json()).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledExactlyOnceWith(sleepEvent, 'owner');
    expect(recovery).toHaveBeenCalledExactlyOnceWith(recoveryEvent, 'owner');

    expect(await (await post(JSON.stringify(recoveryEvent))).json()).toEqual({ ok: true, duplicate: true });
    expect(recovery).toHaveBeenCalledTimes(1);
  });

  it('answers 500 and releases the trace ID when a handler fails', async () => {
    handler.mockRejectedValueOnce(new Error('redis down'));
    await start();
    expect((await post(JSON.stringify(payload()))).status).toBe(500);
    expect(redis.strings.has('whoop:webhook:workout.updated:trace-1')).toBe(false);

    expect((await post(JSON.stringify(payload()))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
