import { StrideApiError, type ErrorContext } from '../errors/index.js';
import type { StrideConfig } from '../types/index.js';
import { logApiCall, logApiError, logWarn } from '../utils/logger.js';
import { strideTokenKeys } from '../utils/redis.js';
import { describeFetchError, requestTimeoutSignal } from './http.js';
import { OAuthTokenManager } from './oauth-token-manager.js';
import { requestStrideRefresh, STRIDE_API_BASE } from './stride-oauth.js';

/** The longest a request waits out a 429 before giving up. */
const MAX_RATE_LIMIT_WAIT_MS = 10_000;
const MAX_RATE_LIMIT_RETRIES = 2;

/** The signed-in Stride athlete. Name and email are left out on purpose. */
export interface StrideAthlete {
  id: string;
  timezone?: string;
  uses_metric_units?: boolean;
  has_subscription?: boolean;
  is_trial?: boolean;
  connected_integrations?: string[];
}

/**
 * A Stride session: planned, completed, or both. `planned_at` and
 * `started_at` are local wall-clock times marked `Z` (see {@link strideLocal}).
 */
export interface StrideActivity {
  id: string;
  name?: string;
  description?: string;
  type?: string;
  source?: string;
  planned_at?: string;
  started_at?: string;
  has_workout?: boolean;
  recording_withheld?: boolean;
  rpe?: number | null;
  feel?: number | null;
  duration_seconds?: number | null;
  moving_time_seconds?: number | null;
  distance_meters?: number | null;
  training_score?: number | null;
  planned_duration_seconds?: number | null;
  planned_distance_meters?: number | null;
  planned_training_score?: number | null;
  planned_intensity?: number | null;
  planned_avg_power_watts?: number | null;
  planned_pace_seconds_per_km?: number | null;
  planned_kilojoules?: number | null;
  planned_ascent_meters?: number | null;
}

/** One step of a Stride workout, as stored: repeats are not expanded. */
export interface StrideSegment {
  index: number;
  name?: string;
  text?: string;
  duration: number;
  /** `seconds` or `meters`. */
  duration_unit?: string;
  low_target: number;
  high_target?: number | null;
  ramp_start?: number | null;
  ramp_end?: number | null;
  /** e.g. `percent_of_ftp`, `percent_of_threshold_pace`. */
  target_unit?: string;
  cadence_low?: number | null;
  cadence_high?: number | null;
  repeat?: boolean;
  repetitions?: number | null;
  until_lap_press?: boolean | null;
}

/** The workout prescribed for a session. */
export interface StrideActivityWorkout {
  activity_id: string;
  id?: string;
  name?: string;
  description?: string;
  summary?: string;
  type?: string;
  base?: string;
  duration_type?: string;
  total_duration_seconds?: number | null;
  total_distance_meters?: number | null;
  training_score?: number | null;
  segments: StrideSegment[];
}

/** A calendar entry: a race, holiday, illness, injury, rest day or note. */
export interface StrideAnnotation {
  id: string;
  type: string;
  title: string;
  description?: string;
  start_date: string;
  end_date: string;
  start_time?: string;
  end_time?: string;
  all_day: boolean;
  event_type?: string;
  event_priority?: string;
  source?: string;
}

/** One calendar day. Only the parts Domestique asks for are filled in. */
export interface StrideDay {
  date: string;
  annotations?: StrideAnnotation[];
  activities?: StrideActivity[];
}

/** A threshold or wellness reading. */
export interface StrideMetric {
  type: string;
  value: number;
  source?: string;
  timestamp?: string;
}

/**
 * Read a Stride timestamp as the local wall-clock time it is: Stride marks
 * local times with `Z`, so `2026-12-14T06:30:00Z` means 6:30 AM where the
 * session happened, not UTC. Returns `YYYY-MM-DDTHH:MM:SS`, or null when the
 * value isn't a timestamp.
 */
export function strideLocal(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) return null;
  return `${match[1]}T${match[2]}:${match[3] ?? '00'}`;
}

/**
 * The timestamp Stride expects for a local date and time: the wall-clock
 * time marked `Z`. Sending a real offset makes Stride convert it to UTC and
 * then read the result as local time.
 */
export function toStrideLocal(date: string, time = '00:00:00'): string {
  const hms = /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
  return `${date}T${hms}Z`;
}

/** Stride's problem+json `code`, if the body has one. */
function problemCode(body: string | undefined): string | undefined {
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === 'string' ? parsed.code : undefined;
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RequestOptions {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  context: ErrorContext;
  /**
   * Statuses the caller expects and handles, which aren't reported as
   * errors (e.g. 404 for a session with no workout).
   */
  expected?: number[];
}

/**
 * Client for the Stride API (`https://api.stride.is/v1`), for one athlete.
 * Authenticates with a personal access token (single-user mode) or with
 * OAuth tokens kept fresh in Redis (sign-in mode).
 */
export class StrideClient {
  private readonly tokens: OAuthTokenManager | null;

  constructor(private readonly config: StrideConfig) {
    const oauth = config.oauth;
    this.tokens = oauth
      ? new OAuthTokenManager({
          service: 'Stride',
          keys: strideTokenKeys(config.tokenScope),
          requestRefresh: (refreshToken, signal) =>
            requestStrideRefresh(refreshToken, oauth.clientId, oauth.clientSecret, signal),
          reconnectError: (reason) => StrideApiError.reconnectError(reason),
          refreshError: (attempts, cause) => StrideApiError.tokenRefreshError(attempts, cause),
        })
      : null;
  }

  /** The signed-in athlete. */
  async getAthlete(): Promise<StrideAthlete> {
    const athlete = await this.request<StrideAthlete & { name?: unknown; email?: unknown }>('/athlete', {
      context: { operation: 'get Stride athlete' },
    });
    const { name: _name, email: _email, ...rest } = athlete;
    return rest;
  }

  /** Sessions, planned and completed, between two dates (inclusive). */
  async listActivities(start: string, end: string): Promise<StrideActivity[]> {
    const body = await this.request<{ activities?: StrideActivity[] }>('/athletes/me/activities', {
      query: { start, end },
      context: { operation: 'list Stride sessions', parameters: { start, end } },
    });
    return body.activities ?? [];
  }

  /**
   * One session's analysis. `sections` limits it to parts of the analysis
   * (e.g. `workout_compliance`, `ai_insight`).
   */
  async getActivity(
    id: string,
    options: { sections?: string[]; detail?: 'summary' | 'full' } = {}
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(`/activities/${encodeURIComponent(id)}`, {
      query: { sections: options.sections?.join(','), detail: options.detail },
      context: { operation: 'get Stride session', resource: `session ${id}` },
    });
  }

  /** The workout prescribed for a session, or null when it has none. */
  async getActivityWorkout(id: string): Promise<StrideActivityWorkout | null> {
    try {
      return await this.request<StrideActivityWorkout>(`/activities/${encodeURIComponent(id)}/workout`, {
        context: { operation: 'get Stride session workout', resource: `session ${id}` },
        expected: [404],
      });
    } catch (error) {
      if (error instanceof StrideApiError && error.statusCode === 404) return null;
      throw error;
    }
  }

  /** Calendar days between two dates (inclusive), with the parts in `include`. */
  async listDays(start: string, end: string, include: string[]): Promise<StrideDay[]> {
    const body = await this.request<{ days?: StrideDay[] }>('/athletes/me/days', {
      query: { start, end, include: include.join(',') },
      context: { operation: 'list Stride calendar days', parameters: { start, end } },
    });
    return body.days ?? [];
  }

  /** The current value of a threshold or wellness metric, or null if it has none. */
  async getCurrentMetric(type: string): Promise<StrideMetric | null> {
    try {
      const body = await this.request<{ metric?: StrideMetric | null }>(
        `/athletes/me/metrics/${encodeURIComponent(type)}/current`,
        { context: { operation: 'get Stride metric', resource: type }, expected: [404] }
      );
      return body.metric ?? null;
    } catch (error) {
      if (error instanceof StrideApiError && error.statusCode === 404) return null;
      throw error;
    }
  }

  /** Record a threshold or wellness reading. Pace is in seconds per km. */
  async createMetric(metric: { type: string; value: number; timestamp?: string }): Promise<StrideMetric> {
    const body = await this.request<{ metric?: StrideMetric } & Partial<StrideMetric>>('/athletes/me/metrics', {
      method: 'POST',
      body: metric,
      context: { operation: 'record Stride metric', resource: metric.type },
    });
    return body.metric ?? (body as StrideMetric);
  }

  /** Set a session's RPE (1–10) or feel (1–5, 5 is great). */
  async updateActivity(id: string, fields: { rpe?: number; feel?: number }): Promise<StrideActivity> {
    return this.request<StrideActivity>(`/activities/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: fields,
      context: { operation: 'update Stride session', resource: `session ${id}` },
    });
  }

  private async accessToken(): Promise<string> {
    if (this.config.accessToken) return this.config.accessToken;
    return this.tokens!.getAccessToken();
  }

  private async request<T>(path: string, options: RequestOptions): Promise<T> {
    const method = options.method ?? 'GET';
    const url = new URL(`${STRIDE_API_BASE}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined || value === '') continue;
      url.searchParams.set(key, Array.isArray(value) ? value.join(',') : value);
    }

    let refreshed = false;
    let rateLimitRetries = 0;
    for (;;) {
      logApiCall('Stride', path, method);
      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${await this.accessToken()}`,
            Accept: 'application/json',
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: requestTimeoutSignal(),
        });
      } catch (error) {
        if (error instanceof StrideApiError) throw error;
        const networkError = StrideApiError.networkError(options.context, describeFetchError(error));
        logApiError(networkError, { method, url: url.toString() });
        throw networkError;
      }

      if (response.ok) {
        return (response.status === 204 ? {} : await response.json()) as T;
      }

      // An expired OAuth access token: refresh once and try again.
      if (response.status === 401 && this.tokens && !refreshed) {
        refreshed = true;
        await this.tokens.invalidate();
        continue;
      }

      if (response.status === 429 && rateLimitRetries < MAX_RATE_LIMIT_RETRIES) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000;
        if (waitMs <= MAX_RATE_LIMIT_WAIT_MS) {
          rateLimitRetries++;
          logWarn('Stride', `Rate limited on ${path}; retrying in ${Math.ceil(waitMs / 1000)}s`);
          await sleep(waitMs);
          continue;
        }
      }

      const text = await response.text().catch(() => undefined);
      const code = problemCode(text);
      const error = StrideApiError.fromHttpStatus(response.status, options.context, code, text);
      // Expected answers (a session with no workout, Garmin-withheld data)
      // aren't failures, so they aren't reported.
      const expected = options.expected?.includes(response.status) || code === 'garmin_data_withheld';
      if (!expected) {
        logApiError(error, { method, url: url.toString(), statusCode: response.status, responseBody: text });
      }
      throw error;
    }
  }
}
