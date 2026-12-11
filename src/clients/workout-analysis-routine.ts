import { ApiError, type ErrorCategory, type ErrorContext } from '../errors/index.js';
import { logApiCall } from '../utils/logger.js';
import { httpRequestVoid } from './http.js';

const API_VERSION = '2023-06-01';
const BETA = 'experimental-cc-routine-2026-04-01';
const TIMEOUT_MS = 15_000;

/** Configuration for {@link WorkoutAnalysisRoutineClient}. */
export interface WorkoutAnalysisRoutineConfig {
  /** The routine's fire URL, from the Claude dashboard. */
  url: string;
  /** The routine's bearer token. */
  token: string;
}

/**
 * Error from the routine's fire endpoint. `statusCode` is unset for a
 * network failure or timeout.
 */
export class WorkoutAnalysisApiError extends ApiError {
  public override readonly name = 'WorkoutAnalysisApiError';

  constructor(message: string, category: ErrorCategory, isRetryable: boolean, context: ErrorContext, statusCode?: number) {
    super(message, category, isRetryable, context, 'workout-analysis', statusCode);
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, WorkoutAnalysisApiError);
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
export function isPermanentFireError(error: unknown): error is WorkoutAnalysisApiError & { statusCode: number } {
  return error instanceof WorkoutAnalysisApiError &&
    error.statusCode !== undefined &&
    isPermanentFireStatus(error.statusCode);
}

/**
 * Starts the Claude Code routine that analyzes a completed workout. The
 * routine gets only the Intervals.icu activity ID and reads everything else
 * itself, through Domestique.
 */
export class WorkoutAnalysisRoutineClient {
  constructor(private readonly config: WorkoutAnalysisRoutineConfig) {}

  /**
   * Fire one run of the routine.
   * @param activityId - The Intervals.icu activity ID to analyze.
   * @throws WorkoutAnalysisApiError on a non-2xx response, a network failure, or a timeout.
   */
  async fire(activityId: string): Promise<void> {
    logApiCall('WorkoutAnalysis', 'fire', 'POST');
    await httpRequestVoid({
      url: this.config.url,
      // The fire URL names the routine; keep it out of logs.
      logUrl: 'workout analysis routine fire URL',
      method: 'POST',
      timeoutMs: TIMEOUT_MS,
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        'anthropic-version': API_VERSION,
        'anthropic-beta': BETA,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: `Analyze Intervals.icu activity ${activityId}.` }),
      context: { operation: 'fire workout analysis routine', resource: `activity ${activityId}` },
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
        return new WorkoutAnalysisApiError(
          `Workout analysis routine returned HTTP ${status}${detail}`,
          category,
          !permanent,
          context,
          status
        );
      },
      toNetworkError: (context, original) =>
        new WorkoutAnalysisApiError(
          `Workout analysis routine request failed: ${original?.message ?? 'network error'}`,
          'network',
          true,
          context
        ),
    });
  }
}
