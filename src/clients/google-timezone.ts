import { ApiError, type ErrorCategory, type ErrorContext } from '../errors/index.js';
import {
  buildGoogleErrorFromHttpStatus,
  buildGoogleErrorFromLegacyStatus,
  buildGoogleNetworkError,
  googleErrorBuilders,
} from './google-api-error-helpers.js';
import { memoizeByArgs } from '../utils/memo.js';
import { httpRequestJson } from './http.js';
import { logApiCall, logApiError, coordsForLog } from '../utils/logger.js';

const GOOGLE_TIMEZONE_API_BASE = 'https://maps.googleapis.com/maps/api/timezone';

export interface GoogleTimezoneConfig {
  /** Google Cloud API key with the Time Zone API enabled. */
  apiKey: string;
}

/**
 * Raw Time Zone API response. Logical failures (REQUEST_DENIED, INVALID_REQUEST,
 * OVER_QUERY_LIMIT, ZERO_RESULTS, UNKNOWN_ERROR) come back as HTTP 200 with a
 * non-OK `status`; the client interprets those.
 */
export interface GoogleTimezoneResponse {
  status?: string;
  /** IANA time zone identifier (e.g., "America/Los_Angeles"). */
  timeZoneId?: string;
  /** Localized human name (e.g., "Pacific Daylight Time"). Not surfaced — the IANA id is what we need. */
  timeZoneName?: string;
  rawOffset?: number;
  dstOffset?: number;
  errorMessage?: string;
  [key: string]: unknown;
}

export class GoogleTimezoneApiError extends ApiError {
  public override readonly name = 'GoogleTimezoneApiError';

  constructor(
    message: string,
    category: ErrorCategory,
    isRetryable: boolean,
    context: ErrorContext,
    statusCode?: number,
    public readonly responseBody?: string
  ) {
    super(message, category, isRetryable, context, 'google-timezone', statusCode);
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, GoogleTimezoneApiError);
    }
  }

  static fromHttpStatus(
    statusCode: number,
    context: ErrorContext,
    responseBody?: string
  ): GoogleTimezoneApiError {
    return buildGoogleErrorFromHttpStatus(GoogleTimezoneApiError, 'Time Zone', statusCode, context, responseBody);
  }

  static networkError(context: ErrorContext, originalError?: Error): GoogleTimezoneApiError {
    return buildGoogleNetworkError(GoogleTimezoneApiError, 'Time Zone', context, originalError);
  }

  static missingTimeZoneId(context: ErrorContext): GoogleTimezoneApiError {
    return new GoogleTimezoneApiError(
      'Google Time Zone returned a response without a timeZoneId.',
      'not_found',
      false,
      context
    );
  }
}

const googleTimezoneHttpErrorBuilders = googleErrorBuilders(GoogleTimezoneApiError);

/** Places don't move, and one conversation often asks about the same one again. */
const CACHE_MS = 24 * 60 * 60 * 1000;

/**
 * Client for Google's Time Zone API.
 *
 * GET-based with query params. Auth is the same Google Cloud API key used by
 * the Weather, Air Quality, Pollen, Elevation, and Geocoding APIs; the Time
 * Zone API must also be enabled on the project.
 *
 * @see https://developers.google.com/maps/documentation/timezone
 */
export class GoogleTimezoneClient {
  constructor(private config: GoogleTimezoneConfig) {}

  private cachedTimezone = memoizeByArgs(this.fetchTimezone.bind(this), CACHE_MS);

  /**
   * GET /timezone/json?location=<lat>,<lng>&timestamp=<unix>&key=<key>
   *
   * Returns the IANA time zone identifier for the given coordinates. The
   * `timestamp` parameter is required by the API to determine DST status; we
   * default to "now" since forecast use cases care about the current/near-future
   * tz, and DST transitions within a 10-day forecast window are rare and
   * negligible for forecast display.
   *
   * Throws on logical failures (HTTP 200 with non-OK `status`) or missing
   * `timeZoneId`.
   *
   * @see https://developers.google.com/maps/documentation/timezone/requests-timezone
   */
  async getTimezone(latitude: number, longitude: number, timestamp?: number): Promise<string> {
    return this.cachedTimezone(latitude, longitude, timestamp);
  }

  private async fetchTimezone(latitude: number, longitude: number, timestamp?: number): Promise<string> {
    const ts = timestamp ?? Math.floor(Date.now() / 1000);
    const url = new URL(`${GOOGLE_TIMEZONE_API_BASE}/json`);
    url.searchParams.set('location', `${latitude},${longitude}`);
    url.searchParams.set('timestamp', String(ts));
    url.searchParams.set('key', this.config.apiKey);

    logApiCall('GoogleTimezone', `/timezone/json (${coordsForLog(latitude, longitude)})`);

    const context: ErrorContext = {
      operation: 'fetch time zone',
      resource: `${coordsForLog(latitude, longitude)}`,
    };

    const response = await httpRequestJson<GoogleTimezoneResponse>({
      url: url.toString(),
      headers: { Accept: 'application/json' },
      context,
      ...googleTimezoneHttpErrorBuilders,
    });

    const statusError = buildGoogleErrorFromLegacyStatus(
      GoogleTimezoneApiError,
      'Time Zone',
      response.status,
      context,
      response.errorMessage
    );
    if (statusError) {
      logApiError(statusError, { method: 'GET', url: url.toString(), responseBody: statusError.responseBody });
      throw statusError;
    }
    if (!response.timeZoneId) {
      throw GoogleTimezoneApiError.missingTimeZoneId(context);
    }
    return response.timeZoneId;
  }
}
