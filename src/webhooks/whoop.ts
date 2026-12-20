import { createHmac } from 'crypto';
import { secureCompare } from '../auth/middleware.js';
import { readBodyWithLimit } from '../http/read-body.js';
import { getRedisClient } from '../utils/redis.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';

/** Largest webhook body accepted; Whoop's payloads are a few hundred bytes. */
export const MAX_BODY_BYTES = 64 * 1024;

/** Maximum clock skew tolerated between Whoop's signing timestamp and our clock. */
export const MAX_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;

/** Whoop v2 webhook event types. */
export type WhoopWebhookEventType =
  | 'recovery.updated'
  | 'recovery.deleted'
  | 'workout.updated'
  | 'workout.deleted'
  | 'sleep.updated'
  | 'sleep.deleted';

/** Whoop v2 webhook payload. `id` is the resource UUID (a sleep UUID for recovery events). */
export interface WhoopWebhookPayload {
  user_id: number;
  id: string;
  type: string;
  trace_id: string;
}

/**
 * Work for one event type. It runs before the response, so it must be quick
 * (Whoop wants a 2xx within about a second): enqueue, don't process. A throw
 * answers 500, so Whoop retries the event.
 * @param principalKey - The athlete the event belongs to: `owner`, or a signed-in user's ID.
 */
export type WhoopEventHandler = (payload: WhoopWebhookPayload, principalKey: string) => Promise<void>;

export type WhoopEventHandlers = Partial<Record<WhoopWebhookEventType, WhoopEventHandler[]>>;

export interface WhoopWebhookDeps {
  /**
   * The principal key of the athlete who linked a Whoop user, or null when
   * nobody did. Events for an unknown Whoop user are acknowledged and ignored.
   */
  resolvePrincipalKey: (whoopUserId: number) => Promise<string | null>;
  /** Whoop OAuth client secret, the HMAC signing key. */
  clientSecret: string;
  handlers: WhoopEventHandlers;
}

/** Runtime shape check; the HMAC proves origin, not field types. */
function isWhoopWebhookPayload(x: unknown): x is WhoopWebhookPayload {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.user_id === 'number' &&
    typeof o.id === 'string' &&
    typeof o.type === 'string' &&
    typeof o.trace_id === 'string'
  );
}

/**
 * Check the X-WHOOP-Signature header: base64(HMAC-SHA256(timestamp + rawBody, clientSecret)).
 * @see https://developer.whoop.com/docs/developing/webhooks/
 */
export function verifyWhoopSignature(
  rawBody: Buffer,
  timestampHeader: string,
  signatureHeader: string,
  clientSecret: string
): boolean {
  if (!timestampHeader || !signatureHeader || !clientSecret) return false;
  const expected = createHmac('sha256', clientSecret)
    .update(timestampHeader)
    .update(rawBody)
    .digest('base64');
  return secureCompare(signatureHeader, expected);
}

/** True when the millisecond timestamp header is a number within the allowed skew. */
export function isFreshTimestamp(timestampHeader: string, now: number = Date.now()): boolean {
  const timestamp = Number(timestampHeader);
  return Number.isFinite(timestamp) && Math.abs(now - timestamp) <= MAX_TIMESTAMP_SKEW_MS;
}

/**
 * Handler for POST /webhooks/whoop. It reads the raw body itself: the HMAC
 * covers the exact bytes Whoop sent.
 *
 * Responses: 401 bad signature or stale timestamp; 400 malformed payload;
 * 413 oversized body; 500 when the user lookup, Redis, or a handler fails
 * (Whoop retries); 200 otherwise, including events for a Whoop user nobody
 * linked, events with no handler, and repeats of an event type and trace ID
 * already handled.
 */
export function createWhoopWebhookHandler(deps: WhoopWebhookDeps) {
  return async (req: Request): Promise<Response> => {
    const signatureHeader = req.headers.get('X-WHOOP-Signature') ?? '';
    const timestampHeader = req.headers.get('X-WHOOP-Signature-Timestamp') ?? '';
    if (!signatureHeader || !timestampHeader) {
      return Response.json({ error: 'Missing Whoop signature headers' }, { status: 401 });
    }
    if (!isFreshTimestamp(timestampHeader)) {
      return Response.json({ error: 'Stale or invalid signature timestamp' }, { status: 401 });
    }
    const rawBody = await readBodyWithLimit(req, MAX_BODY_BYTES);
    if (!rawBody) {
      return Response.json({ error: 'Payload too large' }, { status: 413 });
    }
    if (!verifyWhoopSignature(rawBody, timestampHeader, signatureHeader, deps.clientSecret)) {
      return Response.json({ error: 'Invalid Whoop signature' }, { status: 401 });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    if (!isWhoopWebhookPayload(parsed)) {
      return Response.json({ error: 'Malformed Whoop webhook payload' }, { status: 400 });
    }
    const payload = parsed;

    let principalKey: string | null;
    try {
      principalKey = await deps.resolvePrincipalKey(payload.user_id);
    } catch (error) {
      logWarn('WhoopWebhook', `Failed to resolve Whoop user_id=${payload.user_id}`, error);
      return Response.json({ error: 'Unable to verify user identity' }, { status: 500 });
    }
    if (principalKey === null) {
      logInfo(
        'WhoopWebhook',
        `Ignoring ${payload.type} for unlinked Whoop user_id=${payload.user_id} (trace=${payload.trace_id})`
      );
      return Response.json({ ok: true, ignored: true });
    }

    const handlers = deps.handlers[payload.type as WhoopWebhookEventType] ?? [];
    if (handlers.length === 0) {
      logInfo('WhoopWebhook', `Ignoring ${payload.type} (id=${payload.id}, trace=${payload.trace_id})`);
      return Response.json({ ok: true, ignored: true });
    }

    // A replay inside the signature window would run the handlers again. Key
    // on the event type and trace ID, not the resource: Whoop sends a second
    // workout.updated when the score is ready, and that one must get through;
    // and it sends sleep.updated and recovery.updated with one trace ID.
    const traceKey = `whoop:webhook:${payload.type}:${payload.trace_id}`;
    let redis: Awaited<ReturnType<typeof getRedisClient>>;
    try {
      redis = await getRedisClient();
      if (redis) {
        // A signed delivery is accepted from 5 minutes behind to 5 minutes
        // ahead of our clock, so the trace ID must be remembered for the
        // whole 10-minute window, or a replay late in it gets through.
        const fresh = await redis.set(traceKey, '1', {
          condition: 'NX',
          expiration: { type: 'EX', value: Math.ceil((2 * MAX_TIMESTAMP_SKEW_MS) / 1000) },
        });
        if (fresh !== 'OK') {
          logInfo('WhoopWebhook', `Repeated ${payload.type} (id=${payload.id}, trace=${payload.trace_id})`);
          return Response.json({ ok: true, duplicate: true });
        }
      }
    } catch (error) {
      logWarn('WhoopWebhook', 'Redis unavailable for trace dedupe', error);
      return Response.json({ error: 'Temporarily unavailable' }, { status: 500 });
    }

    logInfo('WhoopWebhook', `Received ${payload.type} for ${principalKey} (id=${payload.id}, trace=${payload.trace_id})`);
    try {
      for (const handler of handlers) {
        await handler(payload, principalKey);
      }
    } catch (error) {
      logError('WhoopWebhook', `Handling ${payload.type} (id=${payload.id}) failed`, error);
      // Let Whoop's retry through the dedupe.
      await redis?.del(traceKey).catch(() => undefined);
      return Response.json({ error: 'Processing failed' }, { status: 500 });
    }
    return Response.json({ ok: true });
  };
}
