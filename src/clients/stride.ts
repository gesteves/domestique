import { StrideApiError, type ErrorContext } from '../errors/index.js';
import type {
  Annotation,
  AnnotationCategory,
  PlannedStep,
  PlannedStepGroup,
  PlannedWorkout,
  Race,
  RacePriority,
  RaceSport,
  StrideConfig,
} from '../types/index.js';
import { localStringToISO8601WithTimezone } from '../utils/date-formatting.js';
import { formatDuration } from '../utils/format-units.js';
import { logApiCall, logApiError, logDebug, logWarn } from '../utils/logger.js';
import { formatWorkoutSteps, type StrideThresholds } from '../utils/stride-steps.js';
import { strideLocal, strideSport } from '../utils/stride-values.js';
import { addDaysToYMD, getTodayInTimezone } from '../utils/tz.js';
import { strideTokenKeys } from '../utils/redis.js';
import { describeFetchError, requestTimeoutSignal } from './http.js';
import { OAuthTokenManager } from './oauth-token-manager.js';
import { requestStrideRefresh, STRIDE_API_BASE } from './stride-oauth.js';

/** How long upcoming races and thresholds are reused before reading Stride again. */
const CACHE_TTL_MS = 10 * 60 * 1000;
/** How far ahead upcoming races are read. */
const RACE_LOOKAHEAD_DAYS = 399;
/** The most days Stride returns in one calendar request (inclusive). */
const MAX_DAYS_PER_REQUEST = 400;

/** The longest a request waits out a 429 before giving up. */
const MAX_RATE_LIMIT_WAIT_MS = 10_000;
const MAX_RATE_LIMIT_RETRIES = 2;

/** What Stride's last response said was left of its rate limit. */
export interface StrideRateBudget {
  limit: number;
  remaining: number;
  /** When the window resets, in ms since the epoch. */
  resetsAt: number;
}

/** The signed-in Stride athlete. Name and email are left out on purpose. */
export { strideLocal, strideSport, toStrideLocal } from '../utils/stride-values.js';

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
  /**
   * What Stride's coach (its AI) wrote on the session, oldest first. Only on
   * sessions read with {@link StrideClient.getSession}.
   */
  coach_comments?: string[];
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

/** One lap of a recording, as offsets from its start. */
export interface StrideLap {
  start_offset_seconds: number;
  end_offset_seconds: number;
  duration_seconds?: number;
  distance_meters?: number;
  /** The workout step the device was on, when the recording followed a workout. */
  wkt_step_index?: number | null;
}

/** What Stride said about a completed session against its plan. */
export interface StrideSessionReview {
  workout_compliance?: Record<string, unknown>;
  ai_insight?: Record<string, unknown>;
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
 * A race's sport: from Stride's `event_type` (e.g. `TRIATHLON_HALF`), else
 * from its name, since Stride leaves `event_type` out of some races.
 */
export function strideRaceSport(eventType: string | undefined, title: string): RaceSport {
  const text = `${eventType ?? ''} ${title}`.toLowerCase();
  if (/triathlon|ironman|70\.3|\btri\b/.test(text)) return 'Triathlon';
  if (/swim/.test(text)) return 'Swimming';
  if (/marathon|\brun|\b\d+k\b|trail/.test(text)) return 'Running';
  if (/cycl|\bride\b|bike|fondo|crit|road race|time trial|gravel|\btt\b/.test(text)) return 'Cycling';
  return 'Other';
}

/** A calendar entry's type as an annotation category. */
export function strideAnnotationCategory(type: string): AnnotationCategory {
  const t = type.toUpperCase();
  if (/ILL|SICK/.test(t)) return 'Sick';
  if (/INJUR/.test(t)) return 'Injured';
  if (/HOLIDAY|VACATION|TRAVEL|AWAY/.test(t)) return 'Holiday';
  return 'Note';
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
  private racesCache: { key: string; at: number; races: Promise<Race[]> } | null = null;
  private thresholdsCache = new Map<string, { at: number; value: Promise<StrideThresholds> }>();
  private budget: StrideRateBudget | null = null;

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

  /**
   * What's left of Stride's rate limit, from the last response's headers;
   * null before any response or once the window has reset. Background work
   * checks it to leave room for what the athlete is waiting on.
   */
  rateBudget(now = Date.now()): StrideRateBudget | null {
    return this.budget && now < this.budget.resetsAt ? this.budget : null;
  }

  private noteRateBudget(headers: Headers): void {
    const limit = Number(headers.get('X-RateLimit-Limit'));
    const remaining = Number(headers.get('X-RateLimit-Remaining'));
    const reset = Number(headers.get('X-RateLimit-Reset'));
    if (![limit, remaining, reset].every((n) => Number.isFinite(n)) || headers.get('X-RateLimit-Limit') === null) return;
    this.budget = { limit, remaining, resetsAt: Date.now() + reset * 1000 };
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
    // Stride reads a date-only `end` as that day's midnight, so the end day
    // itself would be left out: ask up to the next day's midnight instead.
    const body = await this.request<{ activities?: StrideActivity[] }>('/athletes/me/activities', {
      query: { start, end: addDaysToYMD(end, 1) },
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

  /**
   * One session as the session list gives it (times, RPE, feel), with its
   * coach comments, or null when Stride won't share it (gone, or recorded by
   * Garmin). Stride's single-session read is the analysis, which has the
   * session's date and comments but not those fields, so the session is
   * found in that day's list.
   */
  async getSession(id: string): Promise<StrideActivity | null> {
    let body: { date?: unknown; comments_subjective?: { coach_comments?: Array<{ body?: unknown }> } };
    try {
      // Not `detail=summary`: Stride leaves the comments out of a summary.
      body = await this.request(`/activities/${encodeURIComponent(id)}`, {
        query: { sections: 'comments_subjective' },
        context: { operation: 'get Stride session', resource: `session ${id}` },
        expected: [403, 404],
      });
    } catch (error) {
      if (error instanceof StrideApiError && (error.statusCode === 404 || error.code === 'garmin_data_withheld')) return null;
      throw error;
    }
    const date = body.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const session = (await this.listActivities(date, date)).find((s) => s.id === id);
    if (!session) return null;
    const comments = (body.comments_subjective?.coach_comments ?? [])
      .map((comment) => (typeof comment.body === 'string' ? comment.body.trim() : ''))
      .filter(Boolean);
    return { ...session, coach_comments: comments };
  }

  /**
   * The laps of a session's recording, or null when Stride has no recording
   * it may share (none yet, or one from Garmin).
   */
  async getActivityLaps(id: string): Promise<StrideLap[] | null> {
    try {
      const body = await this.request<{ segments?: { laps?: StrideLap[] } }>(`/activities/${encodeURIComponent(id)}/laps`, {
        context: { operation: 'get Stride session laps', resource: `session ${id}` },
        expected: [403, 404],
      });
      return body.segments?.laps ?? null;
    } catch (error) {
      if (error instanceof StrideApiError && (error.statusCode === 404 || error.code === 'garmin_data_withheld')) return null;
      throw error;
    }
  }

  /**
   * How a completed session went against its plan, and the insight Stride's
   * AI wrote about it, or null when Stride can't share the recording.
   */
  async getSessionReview(id: string): Promise<StrideSessionReview | null> {
    let body: Record<string, unknown>;
    try {
      body = await this.request<Record<string, unknown>>(`/activities/${encodeURIComponent(id)}`, {
        query: { sections: 'workout_compliance,ai_insight' },
        context: { operation: 'get Stride session review', resource: `session ${id}` },
        expected: [403, 404],
      });
    } catch (error) {
      if (error instanceof StrideApiError && (error.statusCode === 404 || error.code === 'garmin_data_withheld')) return null;
      throw error;
    }
    const review: StrideSessionReview = {};
    const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
    if (isObject(body.workout_compliance)) review.workout_compliance = body.workout_compliance;
    if (isObject(body.ai_insight)) review.ai_insight = body.ai_insight;
    return Object.keys(review).length > 0 ? review : null;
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

  /** Set a session's RPE (1–10), feel (1–5, 5 is great) or name. */
  async updateActivity(id: string, fields: { rpe?: number; feel?: number; name?: string }): Promise<StrideActivity> {
    return this.request<StrideActivity>(`/activities/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: fields,
      context: { operation: 'update Stride session', resource: `session ${id}` },
    });
  }

  /**
   * Planned sessions between two dates, completed or not, as planned
   * workouts. Sessions that were never planned are left out: Intervals.icu
   * has the completed ones.
   */
  async getPlannedWorkouts(start: string, end: string, timezone: string): Promise<PlannedWorkout[]> {
    const sessions = await this.listActivities(start, end);
    return sessions
      .map((s) => this.toPlannedWorkout(s, timezone))
      .filter((w): w is PlannedWorkout => w !== null && w.scheduled_for.slice(0, 10) >= start && w.scheduled_for.slice(0, 10) <= end)
      .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
  }

  /** A planned session as a planned workout, or null when it isn't planned. */
  toPlannedWorkout(session: StrideActivity, timezone: string): PlannedWorkout | null {
    const local = strideLocal(session.planned_at);
    if (!local) return null;
    const workout: PlannedWorkout = {
      id: session.id,
      scheduled_for: localStringToISO8601WithTimezone(local, timezone),
      name: session.name || 'Planned session',
      source: 'stride',
    };
    if (session.description) workout.description = session.description;
    if (session.planned_training_score != null) workout.expected_tss = session.planned_training_score;
    if (session.planned_intensity != null) workout.expected_if = session.planned_intensity;
    if (session.planned_duration_seconds) workout.expected_duration = formatDuration(session.planned_duration_seconds);
    const sport = strideSport(session.type);
    if (sport) workout.sport = sport;
    return workout;
  }

  /**
   * The steps of a planned session's workout, with absolute targets from the
   * athlete's Stride thresholds (what their device shows), or null when the
   * session has no workout attached.
   */
  async getPlannedSteps(sessionId: string): Promise<Array<PlannedStep | PlannedStepGroup> | null> {
    const workout = await this.getActivityWorkout(sessionId);
    if (!workout || !workout.segments?.length) return null;
    const thresholds = await this.getThresholds(workout.type ?? '').catch((error) => {
      logWarn('Stride', `Couldn't read thresholds for workout targets: ${error instanceof Error ? error.message : String(error)}`);
      return {} as StrideThresholds;
    });
    return formatWorkoutSteps(workout, thresholds);
  }

  /** The athlete's thresholds for a sport (`RIDE`, `RUN`, `SWIM`), cached briefly. */
  async getThresholds(sport: string): Promise<StrideThresholds> {
    const cached = this.thresholdsCache.get(sport);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
    const value = this.readThresholds(sport);
    this.thresholdsCache.set(sport, { at: Date.now(), value });
    value.catch(() => this.thresholdsCache.delete(sport));
    return value;
  }

  private async readThresholds(sport: string): Promise<StrideThresholds> {
    const prefix = sport === 'RUN' ? 'RUNNING' : sport === 'SWIM' ? 'SWIMMING' : 'CYCLING';
    const metric = async (...types: string[]): Promise<number | undefined> => {
      for (const type of types) {
        const reading = await this.getCurrentMetric(type);
        if (reading) return reading.value;
      }
      return undefined;
    };
    const [ftp, thresholdPace, thresholdHr, maxHr] = await Promise.all([
      sport === 'RUN' || sport === 'SWIM' ? undefined : metric('FTP'),
      sport === 'RUN' ? metric('RUNNING_THRESHOLD_PACE') : sport === 'SWIM' ? metric('SWIMMING_THRESHOLD_PACE') : undefined,
      metric(`${prefix}_THRESHOLD_HEART_RATE`, 'THRESHOLD_HEART_RATE'),
      metric(`${prefix}_MAX_HEART_RATE`, 'MAX_HEART_RATE'),
    ]);
    return { ftp, thresholdPace, thresholdHr, maxHr };
  }

  /** Races from today on, cached briefly. */
  async getUpcomingRaces(timezone: string): Promise<Race[]> {
    const today = getTodayInTimezone(timezone);
    const key = `${timezone}|${today}`;
    if (this.racesCache && this.racesCache.key === key && Date.now() - this.racesCache.at < CACHE_TTL_MS) {
      return this.racesCache.races;
    }
    const races = this.getRaces(today, addDaysToYMD(today, RACE_LOOKAHEAD_DAYS), timezone);
    this.racesCache = { key, at: Date.now(), races };
    races.catch(() => {
      if (this.racesCache?.races === races) this.racesCache = null;
    });
    return races;
  }

  /** Races between two dates, with Stride's own A/B/C priority. */
  async getRaces(start: string, end: string, timezone: string): Promise<Race[]> {
    const entries = await this.calendarEntries(start, end);
    return entries
      .filter((e) => e.type === 'EVENT')
      .map((e) => {
        const date = e.start_date.slice(0, 10);
        const time = !e.all_day && e.start_time ? (/^\d{2}:\d{2}$/.test(e.start_time) ? `${e.start_time}:00` : e.start_time) : '00:00:00';
        const race: Race = {
          scheduled_for: localStringToISO8601WithTimezone(`${date}T${time}`, timezone),
          name: e.title,
          sport: strideRaceSport(e.event_type, e.title),
        };
        if (e.description) race.description = e.description;
        const priority = e.event_priority?.toUpperCase();
        if (priority === 'A' || priority === 'B' || priority === 'C') race.priority = priority as RacePriority;
        return race;
      })
      .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
  }

  /** Calendar entries other than races (illness, injury, holidays, notes) between two dates. */
  async getAnnotations(start: string, end: string): Promise<Annotation[]> {
    const entries = await this.calendarEntries(start, end);
    return entries
      .filter((e) => e.type !== 'EVENT')
      .map((e) => {
        const category = strideAnnotationCategory(e.type);
        if (category === 'Note' && !/NOTE/i.test(e.type)) logDebug('Stride', `Calendar entry type ${e.type} read as a note`);
        const startDate = e.start_date.slice(0, 10);
        const endDate = e.end_date?.slice(0, 10);
        const annotation: Annotation = { id: e.id, category, name: e.title, start_date: startDate };
        if (e.description) annotation.description = e.description;
        if (endDate && endDate !== startDate) annotation.end_date = endDate;
        return annotation;
      })
      .sort((a, b) => a.start_date.localeCompare(b.start_date));
  }

  /**
   * Each calendar entry between two dates once, though it spans several
   * days. Long ranges are read in windows Stride accepts.
   */
  private async calendarEntries(start: string, end: string): Promise<StrideAnnotation[]> {
    const windows: Array<[string, string]> = [];
    for (let from = start; from <= end; from = addDaysToYMD(from, MAX_DAYS_PER_REQUEST)) {
      const to = addDaysToYMD(from, MAX_DAYS_PER_REQUEST - 1);
      windows.push([from, to < end ? to : end]);
    }
    const days = (await Promise.all(windows.map(([from, to]) => this.listDays(from, to, ['annotations'])))).flat();
    const byId = new Map<string, StrideAnnotation>();
    for (const day of days) for (const entry of day.annotations ?? []) byId.set(entry.id, entry);
    return [...byId.values()];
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

      this.noteRateBudget(response.headers);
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
