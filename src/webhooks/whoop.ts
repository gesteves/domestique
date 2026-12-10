import { createHmac } from 'crypto';
import { secureCompare } from '../auth/middleware.js';
import type { WhoopClient } from '../clients/whoop.js';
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
 */
export type WhoopEventHandler = (payload: WhoopWebhookPayload) => Promise<void>;

export type WhoopEventHandlers = Partial<Record<WhoopWebhookEventType, WhoopEventHandler[]>>;

export interface WhoopWebhookDeps {
  /** Only the user ID is needed: events for any other Whoop user are ignored. */
  whoop: Pick<WhoopClient, 'getUserId'>;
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

/** Read the raw body, or `null` when it is over {@link MAX_BODY_BYTES}. */
async function readRawBody(req: Request): Promise<Buffer | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return null;
  const raw = Buffer.from(await req.arrayBuffer());
  return raw.length > MAX_BODY_BYTES ? null : raw;
}

/**
 * Handler for POST /webhooks/whoop. It reads the raw body itself: the HMAC
 * covers the exact bytes Whoop sent.
 *
 * Responses: 401 bad signature or stale timestamp; 400 malformed payload;
 * 413 oversized body; 403 another Whoop user; 500 when the user check, Redis,
 * or a handler fails (Whoop retries); 200 otherwise, including events with no
 * handler and repeats of a trace ID already handled.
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
    const rawBody = await readRawBody(req);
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

    let expectedUserId: number;
    try {
      expectedUserId = await deps.whoop.getUserId();
    } catch (error) {
      logWarn('WhoopWebhook', 'Failed to resolve the authenticated Whoop user_id', error);
      return Response.json({ error: 'Unable to verify user identity' }, { status: 500 });
    }
    if (payload.user_id !== expectedUserId) {
      logWarn(
        'WhoopWebhook',
        `Rejecting event for user_id=${payload.user_id} ` +
        `(expected ${expectedUserId}, type=${payload.type}, trace=${payload.trace_id})`
      );
      return Response.json({ error: 'user_id does not match configured athlete' }, { status: 403 });
    }

    const handlers = deps.handlers[payload.type as WhoopWebhookEventType] ?? [];
    if (handlers.length === 0) {
      logInfo('WhoopWebhook', `Ignoring ${payload.type} (id=${payload.id}, trace=${payload.trace_id})`);
      return Response.json({ ok: true, ignored: true });
    }

    // A replay inside the signature window would run the handlers again. Key
    // on the trace ID, not the resource: Whoop sends a second workout.updated
    // when the score is ready, and that one must get through.
    const traceKey = `whoop:webhook:${payload.trace_id}`;
    let redis: Awaited<ReturnType<typeof getRedisClient>>;
    try {
      redis = await getRedisClient();
      if (redis) {
        const fresh = await redis.set(traceKey, '1', {
          condition: 'NX',
          expiration: { type: 'EX', value: Math.ceil(MAX_TIMESTAMP_SKEW_MS / 1000) },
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

    logInfo('WhoopWebhook', `Received ${payload.type} (id=${payload.id}, trace=${payload.trace_id})`);
    try {
      for (const handler of handlers) {
        await handler(payload);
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
