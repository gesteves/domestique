import { secureCompare } from '../auth/middleware.js';
import { logInfo, logWarn } from '../utils/logger.js';

const SCOPE = 'IntervalsWebhook';

/** Largest body accepted. Events can carry whole activity objects, so this is roomier than Whoop's. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** One event of an Intervals.icu webhook delivery. */
export interface IntervalsWebhookEvent {
  athlete_id: string;
  type: string;
  timestamp?: string;
  activity?: { id?: string | number } & Record<string, unknown>;
  [key: string]: unknown;
}

export interface IntervalsWebhookDeps {
  /** The webhook secret from the app's Intervals.icu settings, sent in each body. */
  secret: string;
  /**
   * Handle one event. Runs before the response is sent, so it must be quick
   * (enqueue, don't process). A throw answers 500.
   */
  onEvent: (event: IntervalsWebhookEvent) => Promise<void>;
}

function isEvent(x: unknown): x is IntervalsWebhookEvent {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return (typeof o.athlete_id === 'string' || typeof o.athlete_id === 'number') && typeof o.type === 'string';
}

/**
 * Handler for POST /webhooks/intervals. Intervals.icu sends
 * `{ secret, events: [...] }`; the secret, set per app in Intervals.icu, is
 * the only proof the delivery came from Intervals.icu.
 */
export function createIntervalsWebhookHandler(deps: IntervalsWebhookDeps) {
  return async (req: Request): Promise<Response> => {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > MAX_BODY_BYTES) {
      return Response.json({ error: 'Payload too large' }, { status: 413 });
    }
    const raw = await req.arrayBuffer();
    if (raw.byteLength > MAX_BODY_BYTES) {
      return Response.json({ error: 'Payload too large' }, { status: 413 });
    }

    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const { secret, events } = (body ?? {}) as { secret?: unknown; events?: unknown };
    if (typeof secret !== 'string' || !secureCompare(secret, deps.secret)) {
      logWarn(SCOPE, 'Rejected a delivery with a missing or wrong secret');
      return Response.json({ error: 'Invalid secret' }, { status: 401 });
    }
    if (!Array.isArray(events)) {
      return Response.json({ error: 'Invalid payload' }, { status: 400 });
    }

    for (const event of events) {
      if (!isEvent(event)) {
        logWarn(SCOPE, 'Skipping a malformed event');
        continue;
      }
      logInfo(SCOPE, `${event.type} for athlete ${event.athlete_id}`);
      await deps.onEvent({ ...event, athlete_id: String(event.athlete_id) });
    }
    return Response.json({ ok: true });
  };
}
