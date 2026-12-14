import { secureCompare } from '../auth/middleware.js';
import { readBodyWithLimit } from '../http/read-body.js';
import { logInfo, logWarn } from '../utils/logger.js';

const SCOPE = 'IntervalsWebhook';

/** Largest body accepted. Events can carry whole activity objects, so this is roomier than Whoop's. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Longest event JSON written by `LOG_INTERVALS_WEBHOOKS`; the rest is cut. */
const MAX_LOGGED_EVENT_CHARS = 16 * 1024;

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

/** Whether `LOG_INTERVALS_WEBHOOKS=true` asks for each event's full JSON in the logs. */
export function isIntervalsWebhookLoggingEnabled(): boolean {
  return process.env.LOG_INTERVALS_WEBHOOKS === 'true';
}

/**
 * An Intervals.icu event's other top-level fields, for logs: scalars as
 * `key=value` (cut short), objects by their keys, arrays by their length.
 */
export function describeEventFields(event: Record<string, unknown>): string {
  const fields = Object.entries(event)
    .filter(([key]) => key !== 'athlete_id' && key !== 'type')
    .map(([key, value]) => {
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
        return `${key}=${String(value).slice(0, 200)}`;
      }
      if (Array.isArray(value)) return `${key}=(array of ${value.length})`;
      if (typeof value === 'object') return `${key}={${Object.keys(value).join(',')}}`;
      return `${key}=(${typeof value})`;
    });
  return fields.length > 0 ? fields.join(', ') : '(no other fields)';
}

/** An event as JSON for the logs, cut at `MAX_LOGGED_EVENT_CHARS`. */
function eventJson(event: Record<string, unknown>): string {
  const json = JSON.stringify(event);
  return json.length > MAX_LOGGED_EVENT_CHARS
    ? `${json.slice(0, MAX_LOGGED_EVENT_CHARS)}… (cut, ${json.length} characters in all)`
    : json;
}

function isEvent(x: unknown): x is IntervalsWebhookEvent {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return (typeof o.athlete_id === 'string' || typeof o.athlete_id === 'number') && typeof o.type === 'string';
}

/**
 * Handler for POST /webhooks/intervals. Intervals.icu sends
 * `{ secret, events: [...] }`; the secret, set per app in Intervals.icu, is
 * the only proof the delivery came from Intervals.icu. What each event type
 * carries is recorded in docs/intervals-icu-webhooks.md.
 */
export function createIntervalsWebhookHandler(deps: IntervalsWebhookDeps) {
  return async (req: Request): Promise<Response> => {
    const raw = await readBodyWithLimit(req, MAX_BODY_BYTES);
    if (!raw) {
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
      logInfo(SCOPE, `${event.type} for athlete ${event.athlete_id}: ${describeEventFields(event)}`);
      if (isIntervalsWebhookLoggingEnabled()) logInfo(SCOPE, `${event.type} payload: ${eventJson(event)}`);
      await deps.onEvent({ ...event, athlete_id: String(event.athlete_id) });
    }
    return Response.json({ ok: true });
  };
}
