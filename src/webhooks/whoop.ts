import type { Request, Response } from 'express';
import { createHmac } from 'crypto';
import { secureCompare } from '../auth/middleware.js';
import type { WhoopClient } from '../clients/whoop.js';
import { getRedisClient } from '../utils/redis.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';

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
  whoop: WhoopClient;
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
 * Express handler for POST /webhooks/whoop. Mount it with `express.raw()`
 * ahead of `express.json()`: the HMAC covers the raw bytes.
 *
 * Responses: 401 bad signature or stale timestamp; 400 malformed payload;
 * 403 another Whoop user; 500 when the user check, Redis, or a handler
 * fails (Whoop retries); 200 otherwise, including events with no handler and
 * repeats of a trace ID already handled.
 */
export function createWhoopWebhookHandler(deps: WhoopWebhookDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const rawBody = req.body as unknown;
    if (!Buffer.isBuffer(rawBody)) {
      logError('WhoopWebhook', 'Handler invoked without a raw Buffer body — check route middleware');
      res.status(500).json({ error: 'Server configuration error' });
      return;
    }

    const signatureHeader = req.header('X-WHOOP-Signature') ?? '';
    const timestampHeader = req.header('X-WHOOP-Signature-Timestamp') ?? '';
    if (!signatureHeader || !timestampHeader) {
      res.status(401).json({ error: 'Missing Whoop signature headers' });
      return;
    }
    if (!isFreshTimestamp(timestampHeader)) {
      res.status(401).json({ error: 'Stale or invalid signature timestamp' });
      return;
    }
    if (!verifyWhoopSignature(rawBody, timestampHeader, signatureHeader, deps.clientSecret)) {
      res.status(401).json({ error: 'Invalid Whoop signature' });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      res.status(400).json({ error: 'Invalid JSON body' });
      return;
    }
    if (!isWhoopWebhookPayload(parsed)) {
      res.status(400).json({ error: 'Malformed Whoop webhook payload' });
      return;
    }
    const payload = parsed;

    let expectedUserId: number;
    try {
      expectedUserId = await deps.whoop.getUserId();
    } catch (error) {
      logWarn('WhoopWebhook', 'Failed to resolve the authenticated Whoop user_id', error);
      res.status(500).json({ error: 'Unable to verify user identity' });
      return;
    }
    if (payload.user_id !== expectedUserId) {
      logWarn(
        'WhoopWebhook',
        `Rejecting event for user_id=${payload.user_id} ` +
        `(expected ${expectedUserId}, type=${payload.type}, trace=${payload.trace_id})`
      );
      res.status(403).json({ error: 'user_id does not match configured athlete' });
      return;
    }

    const handlers = deps.handlers[payload.type as WhoopWebhookEventType] ?? [];
    if (handlers.length === 0) {
      logInfo('WhoopWebhook', `Ignoring ${payload.type} (id=${payload.id}, trace=${payload.trace_id})`);
      res.status(200).json({ ok: true, ignored: true });
      return;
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
          res.status(200).json({ ok: true, duplicate: true });
          return;
        }
      }
    } catch (error) {
      logWarn('WhoopWebhook', 'Redis unavailable for trace dedupe', error);
      res.status(500).json({ error: 'Temporarily unavailable' });
      return;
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
      res.status(500).json({ error: 'Processing failed' });
      return;
    }
    res.status(200).json({ ok: true });
  };
}
