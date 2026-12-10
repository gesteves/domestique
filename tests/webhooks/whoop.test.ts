import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import { createServer as createHttpServer, type Server } from 'http';
import { createHmac } from 'crypto';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import {
  createWhoopWebhookHandler,
  isFreshTimestamp,
  verifyWhoopSignature,
  type WhoopEventHandlers,
} from '../../src/webhooks/whoop.js';

const SECRET = 'test-whoop-client-secret';
const USER_ID = 10129;

function sign(body: string, timestamp: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(timestamp).update(body).digest('base64');
}

function payload(overrides: Record<string, unknown> = {}) {
  return { user_id: USER_ID, id: 'w-uuid-1', type: 'workout.updated', trace_id: 'trace-1', ...overrides };
}

async function listen(app: express.Express): Promise<{ server: Server; url: string }> {
  const server = createHttpServer(app);
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { server, url: `http://localhost:${port}/webhooks/whoop` };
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
  let server: Server;
  let url: string;
  let whoop: { getUserId: ReturnType<typeof vi.fn> };
  let handler: ReturnType<typeof vi.fn>;

  async function start(handlers?: WhoopEventHandlers) {
    const app = express();
    app.post(
      '/webhooks/whoop',
      express.raw({ type: '*/*' }),
      createWhoopWebhookHandler({
        whoop: whoop as any,
        clientSecret: SECRET,
        handlers: handlers ?? { 'workout.updated': [handler] },
      })
    );
    ({ server, url } = await listen(app));
  }

  function post(body: string, headers: Record<string, string> = {}) {
    const ts = String(Date.now());
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WHOOP-Signature': sign(body, ts),
        'X-WHOOP-Signature-Timestamp': ts,
        ...headers,
      },
      body,
    });
  }

  beforeEach(() => {
    redis.strings.clear();
    redis.ttls.clear();
    whoop = { getUserId: vi.fn().mockResolvedValue(USER_ID) };
    handler = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('runs the handlers for a signed event from the athlete and answers 200', async () => {
    await start();
    const response = await post(JSON.stringify(payload()));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledExactlyOnceWith(payload());
    expect(redis.ttls.get('whoop:webhook:trace-1')).toBe(300);
  });

  it('answers 401 for a bad signature, missing headers, or a stale timestamp', async () => {
    await start();
    const body = JSON.stringify(payload());

    expect((await post(body, { 'X-WHOOP-Signature': 'nope' })).status).toBe(401);
    const stale = String(Date.now() - 10 * 60_000);
    expect((await post(body, { 'X-WHOOP-Signature-Timestamp': stale, 'X-WHOOP-Signature': sign(body, stale) })).status).toBe(401);
    const bare = await fetch(url, { method: 'POST', body });
    expect(bare.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 400 for invalid JSON or a malformed payload', async () => {
    await start();
    expect((await post('{not json')).status).toBe(400);
    expect((await post(JSON.stringify(payload({ user_id: '10129' })))).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 403 for another Whoop user', async () => {
    await start();
    const response = await post(JSON.stringify(payload({ user_id: 999 })));
    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 500 when the user check fails, so Whoop retries', async () => {
    whoop.getUserId.mockRejectedValue(new Error('whoop down'));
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

  it('answers 500 and releases the trace ID when a handler fails', async () => {
    handler.mockRejectedValueOnce(new Error('redis down'));
    await start();
    expect((await post(JSON.stringify(payload()))).status).toBe(500);
    expect(redis.strings.has('whoop:webhook:trace-1')).toBe(false);

    expect((await post(JSON.stringify(payload()))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
