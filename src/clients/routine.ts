import { ApiError, type ErrorCategory, type ErrorContext } from '../errors/index.js';
import { logApiCall } from '../utils/logger.js';
import { httpRequestVoid } from './http.js';

const API_VERSION = '2023-06-01';
const BETA = 'experimental-cc-routine-2026-04-01';
const TIMEOUT_MS = 15_000;

/** Configuration for {@link RoutineClient}. */
export interface RoutineConfig {
  /** The routine's fire URL, from the Claude dashboard. */
  url: string;
  /** The routine's bearer token. */
  token: string;
}

/**
 * Error from the routine's fire endpoint. `statusCode` is unset for a
 * network failure or timeout.
 */
export class RoutineApiError extends ApiError {
  public override readonly name = 'RoutineApiError';

  constructor(message: string, category: ErrorCategory, isRetryable: boolean, context: ErrorContext, statusCode?: number) {
    super(message, category, isRetryable, context, 'routine', statusCode);
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, RoutineApiError);
    }
  }
}

/** Client errors a retry can fix: a timeout, a conflict, too early, or rate limiting. */
const RETRYABLE_CLIENT_STATUSES = new Set([408, 409, 425, 429]);

/**
 * True for a status no retry can fix: any other 4xx, such as a bad token
 * (401/403), a routine that's gone (404) or a request it refuses (400, 422).
 */
export function isPermanentFireStatus(status: number): boolean {
  return status >= 400 && status < 500 && !RETRYABLE_CLIENT_STATUSES.has(status);
}

/** True when the error means retrying the fire won't help. */
export function isPermanentFireError(error: unknown): error is RoutineApiError & { statusCode: number } {
  return error instanceof RoutineApiError &&
    error.statusCode !== undefined &&
    isPermanentFireStatus(error.statusCode);
}

/**
 * Starts a Claude Code routine: an athlete's task on the settings page. The
 * routine gets one message saying what happened (see `routine-messages.ts`)
 * and reads everything else itself, through Domestique.
 */
export class RoutineClient {
  constructor(private readonly config: RoutineConfig) {}

  /**
   * Fire one run of the routine.
   * @param text - The message the run starts with.
   * @param resource - What it's for, for error reports (e.g. `activity i123`).
   * @throws RoutineApiError on a non-2xx response, a network failure, or a timeout.
   */
  async fire(text: string, resource = 'routine'): Promise<void> {
    logApiCall('Routine', 'fire', 'POST');
    await httpRequestVoid({
      url: this.config.url,
      // The fire URL names the routine; keep it out of logs.
      logUrl: 'routine fire URL',
      method: 'POST',
      timeoutMs: TIMEOUT_MS,
      // The token goes in the header: never let a redirect carry it elsewhere.
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        'anthropic-version': API_VERSION,
        'anthropic-beta': BETA,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text }),
      context: { operation: 'fire routine', resource },
      toHttpError: (status, context, body) => {
        const permanent = isPermanentFireStatus(status);
        const category: ErrorCategory =
          status === 401 ? 'authentication' :
          status === 403 ? 'authorization' :
          status === 404 ? 'not_found' :
          status === 429 ? 'rate_limit' :
          permanent ? 'validation' :
          'service_unavailable';
        const detail = body ? `: ${body.slice(0, 500)}` : '';
        return new RoutineApiError(
          `Routine returned HTTP ${status}${detail}`,
          category,
          !permanent,
          context,
          status
        );
      },
      // Only our own timeout message is copied: fetch's messages can quote the URL.
      toNetworkError: (context, original) =>
        new RoutineApiError(
          `Routine request failed: ${original?.message.startsWith('request timed out') ? original.message : 'network error'}`,
          'network',
          true,
          context
        ),
    });
  }
}
