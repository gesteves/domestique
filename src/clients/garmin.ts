import { createHash } from 'node:crypto';
import type {
  ActivityType,
  GarminConfig,
  GarminMatchedData,
  GarminTrainingEffect,
  GarminVO2max,
  GarminVO2maxReading,
} from '../types/index.js';
import { GarminApiError, type ErrorContext } from '../errors/index.js';
import { describeFetchError, httpRequestJson, requestTimeoutSignal } from './http.js';
import { logApiCall, logApiError, logDebug } from '../utils/logger.js';
import { garminTokenKey, redisDel, redisGetJson, redisSetJson } from '../utils/redis.js';
import { normalizeActivityType } from '../utils/activity-matcher.js';
import { addDaysToYMD } from '../utils/tz.js';
import { formatDistance, formatPercent, formatVO2max } from '../utils/format-units.js';

const BASE_URL = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';

/** Exchange the key again when the cached token has less than this left. */
const TOKEN_REFRESH_WINDOW_MS = 60 * 60 * 1000;
/** Garmin's documented token lifetime, used when the JWT carries no `exp`. */
const DEFAULT_TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;

const SEARCH_PAGE_SIZE = 100;
const MAX_SEARCH_PAGES = 10;
/** Garmin's VO2max endpoint accepts at most about a year per request. */
const VO2MAX_LOOKBACK_DAYS = 364;

/** Garmin activity types that are bookkeeping, never a workout of their own. */
const SKIPPED_TYPE_KEYS = new Set(['multi_sport', 'transition', 'transition_v2']);

/** Garmin activity type keys that `normalizeActivityType` doesn't know by name. */
const GARMIN_TYPE_MAP: Record<string, ActivityType> = {
  virtual_ride: 'Cycling',
  road_biking: 'Cycling',
  indoor_cycling: 'Cycling',
  mountain_biking: 'Cycling',
  gravel_cycling: 'Cycling',
  cyclocross: 'Cycling',
  track_cycling: 'Cycling',
  e_bike_fitness: 'Cycling',
  e_bike_mountain: 'Cycling',
  recumbent_cycling: 'Cycling',
  virtual_run: 'Running',
  treadmill_running: 'Running',
  trail_running: 'Running',
  track_running: 'Running',
  street_running: 'Running',
  indoor_running: 'Running',
  ultra_run: 'Running',
  obstacle_run: 'Running',
  lap_swimming: 'Swimming',
  open_water_swimming: 'Swimming',
  strength_training: 'Strength',
  indoor_rowing: 'Rowing',
  resort_skiing_snowboarding_ws: 'Skiing',
  backcountry_skiing: 'Skiing',
  cross_country_skiing_ws: 'Skiing',
  skate_skiing_ws: 'Skiing',
};

/** Training Effect labels whose words don't title-case cleanly. */
const LABEL_NAMES: Record<string, string> = {
  VO2MAX: 'VO2 Max',
  NO_BENEFIT: 'No Benefit',
};

interface CachedToken {
  token: string;
  /** Epoch ms */
  expiresAt: number;
  /** Hash of the key the token came from, so a replaced key never reuses it */
  keyHash: string;
}

/** One entry from Garmin's activity search. */
interface GarminSearchActivity {
  activityId: number;
  activityName?: string | null;
  startTimeGMT?: string;
  startTimeLocal?: string;
  activityType?: { typeKey?: string };
  isParent?: boolean;
  aerobicTrainingEffect?: number | null;
  anaerobicTrainingEffect?: number | null;
  trainingEffectLabel?: string | null;
  aerobicTrainingEffectMessage?: string | null;
  anaerobicTrainingEffectMessage?: string | null;
}

interface GarminActivitySummary {
  summaryDTO?: {
    beginPotentialStamina?: number | null;
    endPotentialStamina?: number | null;
    minAvailableStamina?: number | null;
    stepSpeedLossPercent?: number | null;
    impactLoad?: number | null;
  };
}

interface GarminVO2maxValue {
  calendarDate?: string;
  vo2MaxPreciseValue?: number | null;
  vo2MaxValue?: number | null;
}

interface GarminVO2maxDay {
  generic?: GarminVO2maxValue | null;
  cycling?: GarminVO2maxValue | null;
}

/**
 * A Garmin Connect activity, reduced to what matching and the `garmin` block
 * of a workout need.
 */
export interface GarminActivity {
  id: string;
  name?: string;
  /** ISO 8601 in UTC, comparable with Intervals.icu start times */
  start_time: string;
  /** Wall-clock start where the activity happened, YYYY-MM-DDTHH:mm:ss */
  local_start_time?: string;
  activity_type: ActivityType;
  training_effect?: GarminTrainingEffect;
}

/** Per-activity extras only the single-activity endpoint returns. */
export type GarminActivityDetail = Pick<GarminMatchedData, 'stamina' | 'step_speed_loss' | 'impact_load'>;

/**
 * Client for Garmin Connect's personal API. The athlete's personal API key is
 * exchanged for a bearer token that lasts 24 hours; the token is cached in
 * Redis (or memory, without Redis) and the key exchanged again when it nears
 * expiry or Garmin rejects it.
 */
export class GarminClient {
  private memoryToken: CachedToken | null = null;
  private pendingExchange: Promise<CachedToken> | null = null;
  private readonly keyHash: string;

  constructor(private readonly config: GarminConfig) {
    this.keyHash = createHash('sha256').update(config.apiKey).digest('hex').slice(0, 16);
  }

  // ============================================
  // Tokens
  // ============================================

  /**
   * Exchange the key for a token without touching the cache: confirms a key
   * the athlete just pasted is good. Throws {@link GarminApiError.keyRejected}
   * when Garmin refuses it.
   */
  async verifyKey(): Promise<void> {
    await this.exchangeKey();
  }

  /** Forget the cached token, e.g. after the athlete removes or replaces the key. */
  async clearCachedToken(): Promise<void> {
    this.memoryToken = null;
    await redisDel(garminTokenKey(this.config.tokenScope));
  }

  private isFresh(token: CachedToken | null): token is CachedToken {
    return token !== null && token.keyHash === this.keyHash && token.expiresAt - Date.now() > TOKEN_REFRESH_WINDOW_MS;
  }

  private async getAccessToken(): Promise<string> {
    if (this.isFresh(this.memoryToken)) return this.memoryToken.token;

    const cached = await redisGetJson<CachedToken>(garminTokenKey(this.config.tokenScope));
    if (this.isFresh(cached)) {
      this.memoryToken = cached;
      return cached.token;
    }

    // One exchange at a time, however many requests are waiting on it.
    this.pendingExchange ??= this.exchangeAndStore().finally(() => {
      this.pendingExchange = null;
    });
    return (await this.pendingExchange).token;
  }

  private async exchangeAndStore(): Promise<CachedToken> {
    const token = await this.exchangeKey();
    this.memoryToken = token;
    const ttlSeconds = Math.floor((token.expiresAt - Date.now() - TOKEN_REFRESH_WINDOW_MS) / 1000);
    if (ttlSeconds > 0) {
      await redisSetJson(garminTokenKey(this.config.tokenScope), token, ttlSeconds);
    }
    logDebug('Garmin', 'Exchanged personal API key for an access token');
    return token;
  }

  /**
   * POST the key to Garmin's token endpoint. A rejected key is the athlete's
   * to fix (it expired or was deleted), so it isn't reported as an API error.
   */
  private async exchangeKey(): Promise<CachedToken> {
    const context: ErrorContext = { operation: 'exchange personal API key', resource: 'Garmin Connect' };
    logApiCall('Garmin', TOKEN_PATH, 'POST');

    let response: Response;
    try {
      response = await fetch(BASE_URL + TOKEN_PATH, {
        method: 'POST',
        headers: { Accept: '*/*', Authorization: `ApiKey ${this.config.apiKey}` },
        signal: requestTimeoutSignal(),
      });
    } catch (error) {
      const networkError = GarminApiError.networkError(context, describeFetchError(error));
      logApiError(networkError, { method: 'POST', url: BASE_URL + TOKEN_PATH });
      throw networkError;
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw GarminApiError.keyRejected(context, response.status);
    }
    if (!response.ok) {
      const body = await response.text().catch(() => undefined);
      const httpError = GarminApiError.fromHttpStatus(response.status, context, body);
      logApiError(httpError, { method: 'POST', url: BASE_URL + TOKEN_PATH, statusCode: response.status, responseBody: body });
      throw httpError;
    }

    const token = (await response.text()).trim();
    return { token, expiresAt: jwtExpiry(token) ?? Date.now() + DEFAULT_TOKEN_LIFETIME_MS, keyHash: this.keyHash };
  }

  // ============================================
  // Requests
  // ============================================

  /** GET a Garmin endpoint, exchanging the key once more if the token is refused. */
  private async get<T>(path: string, params: Record<string, string | number | boolean>, context: ErrorContext): Promise<T> {
    const url = new URL(BASE_URL + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));

    const request = async () =>
      httpRequestJson<T>({
        url: url.toString(),
        headers: { Accept: 'application/json', Authorization: `Bearer ${await this.getAccessToken()}` },
        context,
        toHttpError: (status, ctx, body) => GarminApiError.fromHttpStatus(status, ctx, body),
        toNetworkError: (ctx, err) => GarminApiError.networkError(ctx, err),
      });

    logApiCall('Garmin', path);
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof GarminApiError) || error.statusCode !== 401) throw error;
      await this.clearCachedToken();
      return request();
    }
  }

  // ============================================
  // Activities
  // ============================================

  /**
   * Garmin activities that started between two local dates, padded a day each
   * way so time zones never drop one. Multisport parents and transitions are
   * left out: each leg of a race is its own activity.
   */
  async getActivities(startDate: string, endDate: string): Promise<GarminActivity[]> {
    const context: ErrorContext = { operation: 'fetch activities', resource: 'Garmin Connect' };
    const activities: GarminActivity[] = [];

    for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
      const batch = await this.get<GarminSearchActivity[]>(
        '/activitylist-service/activities/search/activities',
        {
          startDate: addDaysToYMD(startDate, -1),
          endDate: addDaysToYMD(endDate, 1),
          start: page * SEARCH_PAGE_SIZE,
          limit: SEARCH_PAGE_SIZE,
          excludeChildren: false,
        },
        context
      );
      for (const raw of batch) {
        const activity = normalizeSearchActivity(raw);
        if (activity) activities.push(activity);
      }
      if (batch.length < SEARCH_PAGE_SIZE) break;
    }

    return activities;
  }

  /**
   * Stamina, step speed loss, and impact load for one activity. Only Garmin
   * devices that track them record these, so any of them may be missing.
   */
  async getActivityDetail(activityId: string): Promise<GarminActivityDetail> {
    const activity = await this.get<GarminActivitySummary>(
      `/activity-service/activity/${encodeURIComponent(activityId)}`,
      {},
      { operation: 'fetch activity', resource: `Garmin activity ${activityId}` }
    );
    const s = activity.summaryDTO ?? {};
    const stamina = {
      ...(s.beginPotentialStamina != null ? { start: formatPercent(s.beginPotentialStamina) } : {}),
      ...(s.endPotentialStamina != null ? { end: formatPercent(s.endPotentialStamina) } : {}),
      ...(s.minAvailableStamina != null ? { min: formatPercent(s.minAvailableStamina) } : {}),
    };
    return {
      ...(Object.keys(stamina).length > 0 ? { stamina } : {}),
      ...(s.stepSpeedLossPercent != null ? { step_speed_loss: formatPercent(s.stepSpeedLossPercent, 1) } : {}),
      ...(s.impactLoad != null ? { impact_load: formatDistance(s.impactLoad / 1000, false) } : {}),
    };
  }

  // ============================================
  // VO2max
  // ============================================

  /**
   * Garmin's most recent running and cycling VO2max estimates over the past
   * year, each with the date Garmin last updated it.
   */
  async getLatestVO2max(today: string): Promise<GarminVO2max> {
    const days = await this.get<GarminVO2maxDay[]>(
      `/metrics-service/metrics/maxmet/daily/${addDaysToYMD(today, -VO2MAX_LOOKBACK_DAYS)}/${today}`,
      {},
      { operation: 'fetch VO2max', resource: 'Garmin Connect' }
    );
    const latest = (pick: (day: GarminVO2maxDay) => GarminVO2maxValue | null | undefined): GarminVO2maxReading | undefined => {
      let best: GarminVO2maxReading | undefined;
      for (const day of days) {
        const v = pick(day);
        const value = v?.vo2MaxPreciseValue ?? v?.vo2MaxValue;
        if (value == null || !v?.calendarDate) continue;
        if (!best || v.calendarDate > best.date) best = { value: formatVO2max(value), date: v.calendarDate };
      }
      return best;
    };
    const running = latest((d) => d.generic);
    const cycling = latest((d) => d.cycling);
    return { ...(running ? { running } : {}), ...(cycling ? { cycling } : {}) };
  }
}

/** Garmin Connect's page for one activity. */
export function garminActivityUrl(activityId: string): string {
  return `https://connect.garmin.com/modern/activity/${activityId}`;
}

/** The `exp` claim of a JWT in epoch ms, without verifying it. */
function jwtExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function normalizeSearchActivity(raw: GarminSearchActivity): GarminActivity | null {
  const typeKey = raw.activityType?.typeKey ?? '';
  if (raw.isParent || SKIPPED_TYPE_KEYS.has(typeKey) || !raw.startTimeGMT || raw.activityId == null) return null;

  const trainingEffect = normalizeTrainingEffect(raw);
  return {
    id: String(raw.activityId),
    ...(raw.activityName ? { name: raw.activityName } : {}),
    start_time: `${raw.startTimeGMT.replace(' ', 'T')}Z`,
    ...(raw.startTimeLocal ? { local_start_time: raw.startTimeLocal.replace(' ', 'T') } : {}),
    activity_type: GARMIN_TYPE_MAP[typeKey] ?? normalizeActivityType(typeKey),
    ...(trainingEffect ? { training_effect: trainingEffect } : {}),
  };
}

function normalizeTrainingEffect(raw: GarminSearchActivity): GarminTrainingEffect | undefined {
  const te: GarminTrainingEffect = {
    ...(raw.aerobicTrainingEffect != null ? { aerobic: roundOne(raw.aerobicTrainingEffect) } : {}),
    ...(raw.anaerobicTrainingEffect != null ? { anaerobic: roundOne(raw.anaerobicTrainingEffect) } : {}),
    ...(raw.trainingEffectLabel ? { label: trainingEffectLabel(raw.trainingEffectLabel) } : {}),
    ...(raw.aerobicTrainingEffectMessage ? { aerobic_benefit: trainingEffectMessage(raw.aerobicTrainingEffectMessage) } : {}),
    ...(raw.anaerobicTrainingEffectMessage ? { anaerobic_benefit: trainingEffectMessage(raw.anaerobicTrainingEffectMessage) } : {}),
  };
  return Object.keys(te).length > 0 ? te : undefined;
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

/** "AEROBIC_BASE" → "Aerobic Base", "VO2MAX" → "VO2 Max". */
export function trainingEffectLabel(raw: string): string {
  return (
    LABEL_NAMES[raw] ??
    raw
      .toLowerCase()
      .split('_')
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  );
}

/** "HIGHLY_IMPACTING_TEMPO_23" → "Highly impacting tempo". */
export function trainingEffectMessage(raw: string): string {
  const words = raw
    .replace(/_\d+$/, '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .join(' ')
    .replace(/\bvo2 ?max\b/g, 'VO2 max');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
