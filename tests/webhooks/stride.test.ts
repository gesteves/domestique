import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHmac } from 'crypto';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import {
  createStrideWebhookHandler,
  EVENT_ID_TTL_SECONDS,
  strideWebhookChallenge,
  verifyStrideSignature,
  type StrideEventHandler,
} from '../../src/webhooks/stride.js';

const SECRET = 'whsec_test';
const NOW = Date.parse('2026-12-14T18:00:00Z');
const T = Math.floor(NOW / 1000);

const sign = (body: string, t = T, secret = SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

const event = (overrides: Record<string, unknown> = {}) => ({
  id: 'evt_1',
  type: 'activity.updated',
  athlete_id: 'usr_owner',
  object_id: 'act_1',
  object_type: 'activity',
  occurred_at: '2026-12-14T17:59:00Z',
  ...overrides,
});

function post(body: string, signature?: string) {
  return new Request('https://domestique.test/webhooks/stride', {
    method: 'POST',
    headers: signature ? { 'Stride-Signature': signature } : {},
    body,
  });
}

describe('verifyStrideSignature', () => {
  const body = Buffer.from(JSON.stringify(event()));

  it('accepts a fresh signature over the timestamp and the raw body', () => {
    expect(verifyStrideSignature(sign(body.toString()), body, SECRET, NOW)).toBe(true);
  });

  it('refuses another secret, another body, a stale timestamp or a malformed header', () => {
    expect(verifyStrideSignature(sign(body.toString(), T, 'other'), body, SECRET, NOW)).toBe(false);
    expect(verifyStrideSignature(sign('{}'), body, SECRET, NOW)).toBe(false);
    expect(verifyStrideSignature(sign(body.toString(), T - 301), body, SECRET, NOW)).toBe(false);
    expect(verifyStrideSignature('v1=abc', body, SECRET, NOW)).toBe(false);
    expect(verifyStrideSignature(`t=${T}`, body, SECRET, NOW)).toBe(false);
  });
});

describe('strideWebhookChallenge', () => {
  it('echoes the challenge of a subscription check', async () => {
    const res = strideWebhookChallenge(
      new Request('https://domestique.test/webhooks/stride?hub.mode=subscribe&hub.challenge=abc123&hub.verify_token=x')
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ 'hub.challenge': 'abc123' });
  });

  it('refuses anything else', () => {
    expect(strideWebhookChallenge(new Request('https://domestique.test/webhooks/stride')).status).toBe(400);
  });
});

describe('createStrideWebhookHandler', () => {
  let handler: ReturnType<typeof vi.fn<StrideEventHandler>>;
  let resolvePrincipalKey: ReturnType<typeof vi.fn<(id: string) => Promise<string | null>>>;

  beforeEach(() => {
    redis.strings.clear();
    redis.ttls.clear();
    handler = vi.fn<StrideEventHandler>(async () => undefined);
    resolvePrincipalKey = vi.fn(async (id: string) => (id === 'usr_owner' ? 'owner' : null));
  });

  const create = (secret: string | null = SECRET) =>
    createStrideWebhookHandler({ secret, resolvePrincipalKey, handlers: { 'activity.updated': [handler] }, now: () => NOW });

  it('hands a signed event to its handlers with the athlete it belongs to, once', async () => {
    const body = JSON.stringify(event());
    const webhook = create();

    const first = await webhook(post(body, sign(body)));
    const repeat = await webhook(post(body, sign(body)));

    expect(first.status).toBe(200);
    expect(await repeat.json()).toEqual({ ok: true, duplicate: true });
    expect(handler).toHaveBeenCalledExactlyOnceWith(event(), 'owner');
    expect(redis.ttls.get('stride:webhook:evt_1')).toBe(EVENT_ID_TTL_SECONDS);
  });

  it('is not there until the secret is set', async () => {
    const body = JSON.stringify(event());
    expect((await create(null)(post(body, sign(body)))).status).toBe(404);
  });

  it('refuses unsigned, badly signed and malformed deliveries', async () => {
    const body = JSON.stringify(event());
    const webhook = create();
    expect((await webhook(post(body))).status).toBe(401);
    expect((await webhook(post(body, sign(body, T, 'other')))).status).toBe(401);
    const bad = JSON.stringify({ id: 'evt_2' });
    expect((await webhook(post(bad, sign(bad)))).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it("acknowledges events for athletes nobody connected, and types it doesn't handle", async () => {
    const webhook = create();
    const stranger = JSON.stringify(event({ athlete_id: 'usr_someone' }));
    const metric = JSON.stringify(event({ id: 'evt_3', type: 'metric.created', object_type: 'metric' }));

    expect(await (await webhook(post(stranger, sign(stranger)))).json()).toEqual({ ok: true, ignored: true });
    expect(await (await webhook(post(metric, sign(metric)))).json()).toEqual({ ok: true, ignored: true });
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 500 when a handler fails, and lets Stride's retry through", async () => {
    handler.mockRejectedValueOnce(new Error('Redis down'));
    const body = JSON.stringify(event());
    const webhook = create();

    expect((await webhook(post(body, sign(body)))).status).toBe(500);
    expect((await webhook(post(body, sign(body)))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
