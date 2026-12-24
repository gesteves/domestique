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

const GOOGLE_GEOCODING_API_BASE = 'https://maps.googleapis.com/maps/api/geocode';

export interface GoogleGeocodingConfig {
  /** Google Cloud API key with the Geocoding API enabled. */
  apiKey: string;
}

export interface GoogleAddressComponent {
  long_name?: string;
  short_name?: string;
  types?: string[];
}

export interface GoogleGeocodingResult {
  formatted_address?: string;
  geometry?: {
    location?: { lat?: number; lng?: number };
    location_type?: string;
  };
  address_components?: GoogleAddressComponent[];
  place_id?: string;
  types?: string[];
  [key: string]: unknown;
}

/**
 * The Geocoding API returns HTTP 200 with a `status` field indicating success
 * or logical failure (`OK`, `ZERO_RESULTS`, `OVER_QUERY_LIMIT`, `REQUEST_DENIED`,
 * `INVALID_REQUEST`, `UNKNOWN_ERROR`). We surface the raw response and let the
 * caller decide how to interpret non-OK statuses.
 */
export interface GoogleGeocodingResponse {
  status?: string;
  results?: GoogleGeocodingResult[];
  error_message?: string;
  [key: string]: unknown;
}

export interface GeocodedLocation {
  /** Google's canonical formatted address for the resolved place. */
  formattedAddress: string;
  latitude: number;
  longitude: number;
}

export class GoogleGeocodingApiError extends ApiError {
  public override readonly name = 'GoogleGeocodingApiError';

  constructor(
    message: string,
    category: ErrorCategory,
    isRetryable: boolean,
    context: ErrorContext,
    statusCode?: number,
    public readonly responseBody?: string
  ) {
    super(message, category, isRetryable, context, 'google-geocoding', statusCode);
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, GoogleGeocodingApiError);
    }
  }

  static fromHttpStatus(
    statusCode: number,
    context: ErrorContext,
    responseBody?: string
  ): GoogleGeocodingApiError {
    return buildGoogleErrorFromHttpStatus(GoogleGeocodingApiError, 'Geocoding', statusCode, context, responseBody);
  }

  static networkError(context: ErrorContext, originalError?: Error): GoogleGeocodingApiError {
    return buildGoogleNetworkError(GoogleGeocodingApiError, 'Geocoding', context, originalError);
  }

  static noResults(query: string, context: ErrorContext): GoogleGeocodingApiError {
    return new GoogleGeocodingApiError(
      `Google Geocoding could not resolve "${query}" to a location. Please try a more specific query (e.g., add city/state/country).`,
      'not_found',
      false,
      context
    );
  }
}

const googleGeocodingHttpErrorBuilders = googleErrorBuilders(GoogleGeocodingApiError);

/** Places don't move, and one conversation often asks about the same one again. */
const CACHE_MS = 24 * 60 * 60 * 1000;

/**
 * Client for Google's Geocoding API.
 *
 * GET-based with query params. Auth is the same Google Cloud API key used by
 * the Weather, Air Quality, Pollen, and Elevation APIs; the Geocoding API
 * must also be enabled on the project.
 *
 * Logical failures (`ZERO_RESULTS`, `REQUEST_DENIED`, etc.) come back as
 * HTTP 200 with a non-OK `status`. Failure statuses (`REQUEST_DENIED`,
 * `OVER_QUERY_LIMIT`, `INVALID_REQUEST`, …) throw the matching error category
 * from both methods. Otherwise `geocode()` throws `not_found` for an empty
 * `results` array and returns the top result, and `reverseGeocode()` returns
 * the top result or null.
 *
 * @see https://developers.google.com/maps/documentation/geocoding
 */
export class GoogleGeocodingClient {
  constructor(private config: GoogleGeocodingConfig) {}

  private cachedGeocode = memoizeByArgs(this.fetchGeocode.bind(this), CACHE_MS);

  /**
   * GET /geocode/json?address=<query>&key=<key>
   *
   * Resolves a free-text address/place query to a single canonical location.
   * Silently returns the top result (`results[0]`); throws if the API returns
   * no results. Surface the `formattedAddress` so the caller can show what was
   * resolved.
   * @see https://developers.google.com/maps/documentation/geocoding/requests-geocoding
   */
  async geocode(query: string): Promise<GeocodedLocation> {
    return this.cachedGeocode(query);
  }

  private async fetchGeocode(query: string): Promise<GeocodedLocation> {
    const url = new URL(`${GOOGLE_GEOCODING_API_BASE}/json`);
    url.searchParams.set('address', query);
    url.searchParams.set('key', this.config.apiKey);

    logApiCall('GoogleGeocoding', `/geocode/json ("${query}")`);

    const context: ErrorContext = {
      operation: 'geocode address',
      resource: query,
    };

    const response = await httpRequestJson<GoogleGeocodingResponse>({
      url: url.toString(),
      headers: { Accept: 'application/json' },
      context,
      ...googleGeocodingHttpErrorBuilders,
    });

    this.throwOnFailureStatus(response, context, url);

    const top = response.results?.[0];
    const lat = top?.geometry?.location?.lat;
    const lng = top?.geometry?.location?.lng;
    if (!top || typeof lat !== 'number' || typeof lng !== 'number') {
      throw GoogleGeocodingApiError.noResults(query, context);
    }

    return {
      formattedAddress: top.formatted_address ?? query,
      latitude: lat,
      longitude: lng,
    };
  }

  /**
   * GET /geocode/json?latlng=<lat>,<lng>&result_type=political&language=en&key=<key>
   *
   * Reverse-geocodes coordinates to the most specific political place. Returns
   * the top result (`results[0]`) with its full `address_components` and
   * `formatted_address` so callers can extract locality/region/country, or
   * `null` when the API returns no results (e.g. mid-ocean coordinates).
   * @see https://developers.google.com/maps/documentation/geocoding/requests-reverse-geocoding
   */
  async reverseGeocode(
    latitude: number,
    longitude: number
  ): Promise<GoogleGeocodingResult | null> {
    const url = new URL(`${GOOGLE_GEOCODING_API_BASE}/json`);
    url.searchParams.set('latlng', `${latitude},${longitude}`);
    url.searchParams.set('result_type', 'political');
    url.searchParams.set('language', 'en');
    url.searchParams.set('key', this.config.apiKey);

    logApiCall('GoogleGeocoding', `/geocode/json (${coordsForLog(latitude, longitude)})`);

    const context: ErrorContext = {
      operation: 'reverse geocode coordinates',
      resource: `${coordsForLog(latitude, longitude)}`,
    };

    const response = await httpRequestJson<GoogleGeocodingResponse>({
      url: url.toString(),
      headers: { Accept: 'application/json' },
      context,
      ...googleGeocodingHttpErrorBuilders,
    });

    this.throwOnFailureStatus(response, context, url);

    return response.results?.[0] ?? null;
  }

  /** Throw for a 200 response whose `status` is a failure (e.g. REQUEST_DENIED). */
  private throwOnFailureStatus(response: GoogleGeocodingResponse, context: ErrorContext, url: URL): void {
    const statusError = buildGoogleErrorFromLegacyStatus(
      GoogleGeocodingApiError,
      'Geocoding',
      response.status,
      context,
      response.error_message
    );
    if (statusError) {
      logApiError(statusError, { method: 'GET', url: url.toString(), responseBody: statusError.responseBody });
      throw statusError;
    }
  }
}
