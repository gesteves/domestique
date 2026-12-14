import { createHmac } from 'crypto';
import { secureCompare } from '../auth/middleware.js';
import { readBodyWithLimit } from '../http/read-body.js';
import { getRedisClient } from '../utils/redis.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';

const SCOPE = 'StrideWebhook';

/** Largest body accepted; Stride's events are a few hundred bytes. */
export const MAX_BODY_BYTES = 64 * 1024;

/** How old a delivery's signing timestamp may be. */
export const MAX_TIMESTAMP_SKEW_SECONDS = 5 * 60;

/**
 * How long an event ID is remembered, to ignore repeats: Stride delivers at
 * least once and retries a failed event for up to three days.
 */
export const EVENT_ID_TTL_SECONDS = 4 * 24 * 60 * 60;

/** A Stride event: what happened and to whom. The detail comes from the API. */
export interface StrideWebhookEvent {
  id: string;
  type: string;
  athlete_id: string;
  object_id: string;
  object_type: string;
  occurred_at: string;
}

/**
 * Work for one event type. It runs before the response (Stride wants one
 * within 10 seconds), so it must only enqueue. A throw answers 500, so
 * Stride retries the event.
 */
export type StrideEventHandler = (event: StrideWebhookEvent, principalKey: string) => Promise<void>;

export interface StrideWebhookDeps {
  /** The subscription's signing secret, or null before one is set: deliveries are then refused. */
  secret: string | null;
  /** The principal key of the athlete who connected a Stride athlete, or null when nobody did. */
  resolvePrincipalKey: (strideAthleteId: string) => Promise<string | null>;
  handlers: Partial<Record<string, StrideEventHandler[]>>;
  /** Clock in ms, for tests. */
  now?: () => number;
}

function isStrideEvent(x: unknown): x is StrideWebhookEvent {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return ['id', 'type', 'athlete_id', 'object_id'].every((key) => typeof o[key] === 'string' && o[key] !== '');
}

/**
 * Check `Stride-Signature: t=<unix>,v1=<hex>`: HMAC-SHA256 of
 * `<t>.<raw body>` with the subscription secret, and a timestamp no older
 * than five minutes (it's signed, so an old delivery can't be replayed
 * under a fresh one).
 */
export function verifyStrideSignature(header: string, rawBody: Buffer, secret: string, nowMs: number = Date.now()): boolean {
  const parts = new Map<string, string>();
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) parts.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  const t = parts.get('t');
  const v1 = parts.get('v1');
  if (!t || !v1 || !/^\d+$/.test(t)) return false;
  if (Math.abs(nowMs / 1000 - Number(t)) > MAX_TIMESTAMP_SKEW_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
  return secureCompare(v1, expected);
}

/**
 * `GET /webhooks/stride`: the handshake Stride makes before subscribing
 * (and re-enabling) a URL. It answers with the challenge it was sent. It
 * needs no secret, since Stride only gives one once the handshake passes.
 */
export function strideWebhookChallenge(req: Request): Response {
  const params = new URL(req.url).searchParams;
  const challenge = params.get('hub.challenge');
  if (params.get('hub.mode') !== 'subscribe' || !challenge) {
    return Response.json({ error: 'Not a subscription check' }, { status: 400 });
  }
  logInfo(SCOPE, 'Answered the subscription check');
  return Response.json({ 'hub.challenge': challenge });
}

/**
 * `POST /webhooks/stride`. It reads the raw body itself, since the
 * signature covers the exact bytes.
 *
 * Responses: 404 without a secret; 401 bad or stale signature; 413
 * oversized; 400 malformed; 500 when the athlete lookup, Redis or a handler
 * fails (Stride retries); 200 otherwise, including events for a Stride
 * athlete nobody connected, event types with no handler, and repeats.
 */
export function createStrideWebhookHandler(deps: StrideWebhookDeps) {
  const now = deps.now ?? Date.now;
  return async (req: Request): Promise<Response> => {
    if (!deps.secret) return Response.json({ error: 'Not found' }, { status: 404 });
    const signature = req.headers.get('Stride-Signature') ?? '';
    if (!signature) return Response.json({ error: 'Missing Stride signature' }, { status: 401 });
    const rawBody = await readBodyWithLimit(req, MAX_BODY_BYTES);
    if (!rawBody) return Response.json({ error: 'Payload too large' }, { status: 413 });
    if (!verifyStrideSignature(signature, rawBody, deps.secret, now())) {
      return Response.json({ error: 'Invalid or stale Stride signature' }, { status: 401 });
    }

    let event: unknown;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    if (!isStrideEvent(event)) return Response.json({ error: 'Malformed Stride event' }, { status: 400 });

    let principalKey: string | null;
    try {
      principalKey = await deps.resolvePrincipalKey(event.athlete_id);
    } catch (error) {
      logWarn(SCOPE, `Couldn't look up Stride athlete ${event.athlete_id}`, error);
      return Response.json({ error: 'Unable to verify athlete' }, { status: 500 });
    }
    if (principalKey === null) {
      logInfo(SCOPE, `Ignoring ${event.type} for Stride athlete ${event.athlete_id}: nobody connected them`);
      return Response.json({ ok: true, ignored: true });
    }

    const handlers = deps.handlers[event.type] ?? [];
    if (handlers.length === 0) {
      logInfo(SCOPE, `Ignoring ${event.type} (${event.object_id})`);
      return Response.json({ ok: true, ignored: true });
    }

    const seenKey = `stride:webhook:${event.id}`;
    let redis: Awaited<ReturnType<typeof getRedisClient>>;
    try {
      redis = await getRedisClient();
      if (redis) {
        const fresh = await redis.set(seenKey, '1', { condition: 'NX', expiration: { type: 'EX', value: EVENT_ID_TTL_SECONDS } });
        if (fresh !== 'OK') {
          logInfo(SCOPE, `Repeated ${event.type} ${event.id}`);
          return Response.json({ ok: true, duplicate: true });
        }
      }
    } catch (error) {
      logWarn(SCOPE, 'Redis unavailable for event dedupe', error);
      return Response.json({ error: 'Temporarily unavailable' }, { status: 500 });
    }

    logInfo(SCOPE, `Received ${event.type} for ${principalKey} (${event.object_id})`);
    try {
      for (const handler of handlers) await handler(event, principalKey);
    } catch (error) {
      logError(SCOPE, `Handling ${event.type} ${event.id} failed`, error);
      // Let Stride's retry through the dedupe.
      await redis?.del(seenKey).catch(() => undefined);
      return Response.json({ error: 'Processing failed' }, { status: 500 });
    }
    return Response.json({ ok: true });
  };
}
