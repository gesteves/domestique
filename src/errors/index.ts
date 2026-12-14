/**
 * Unified error handling system for the Domestique MCP server.
 * Provides human-readable error messages designed for LLM consumption.
 */

/**
 * Error categories for classifying different types of failures.
 */
export type ErrorCategory =
  | 'date_parse'          // Natural language date couldn't be understood
  | 'not_found'           // Resource (activity, workout) doesn't exist
  | 'authentication'      // API credentials invalid or expired
  | 'authorization'       // Valid credentials but lacks permission
  | 'rate_limit'          // Too many requests
  | 'network'             // Connection or timeout issues
  | 'service_unavailable' // External API temporarily down
  | 'validation'          // Invalid parameters (non-date)
  | 'internal';           // Unexpected errors

/**
 * Context information about what operation was being performed when the error occurred.
 */
export interface ErrorContext {
  /** What operation was being attempted (e.g., "fetch workout intervals") */
  operation: string;
  /** The specific resource involved (e.g., "activity i123456") */
  resource?: string;
  /** The input parameters that were provided */
  parameters?: Record<string, unknown>;
}

/**
 * Source of the error - which API or component caused it.
 */
export type ErrorSource = 'tool' | 'intervals' | 'whoop' | 'stride' | 'routine' | 'trainerroad' | 'garmin' | 'google-weather' | 'google-air-quality' | 'google-pollen' | 'google-elevation' | 'google-geocoding' | 'google-timezone' | 'date_parser';

/**
 * Base error class for all API and tool errors.
 * Designed to produce human-readable messages for LLM consumption.
 */
export class ApiError extends Error {
  public override readonly name: string = 'ApiError';

  constructor(
    message: string,
    public readonly category: ErrorCategory,
    public readonly isRetryable: boolean,
    public readonly context: ErrorContext,
    public readonly source: ErrorSource,
    public readonly statusCode?: number
  ) {
    super(message);
    // Maintains proper stack trace for where error was thrown (V8 engines)
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ApiError);
    }
  }

  /**
   * Get a human-friendly explanation of what happened.
   */
  getWhatHappened(): string {
    const resourceInfo = this.context.resource ? ` for ${this.context.resource}` : '';
    return `The ${this.context.operation} operation${resourceInfo} failed.`;
  }

  /**
   * Get guidance on how to fix the error.
   */
  getHowToFix(): string {
    switch (this.category) {
      case 'not_found':
        return 'Double-check that the ID or date range is correct. Use the appropriate listing tool to find valid IDs.';
      case 'authentication':
        return 'The API credentials may be invalid or expired. Please check the configuration.';
      case 'authorization':
        return 'The configured API key may not have permission for this operation.';
      case 'rate_limit':
        return 'Wait a moment before trying again. The API is temporarily limiting requests.';
      case 'network':
        return 'This is usually a temporary connectivity issue. Please try again in a moment.';
      case 'service_unavailable':
        return 'The external service is temporarily unavailable. Please try again shortly.';
      case 'validation':
        return 'Please check that all input parameters are valid and in the expected format.';
      case 'date_parse':
        return "Try using a format like '2024-12-25', 'yesterday', '7 days ago', 'last week', or 'next Monday'.";
      default:
        return 'An unexpected error occurred. Please try again or contact support if the issue persists.';
    }
  }
}

/**
 * Error thrown when natural language date parsing fails.
 * Provides helpful suggestions for valid date formats.
 */
export class DateParseError extends ApiError {
  public override readonly name = 'DateParseError';

  constructor(
    /** The input string that couldn't be parsed */
    public readonly input: string,
    /** The parameter name (e.g., "start_date", "end_date") */
    public readonly parameterName: string,
    /** Optional custom message override */
    customMessage?: string
  ) {
    const message = customMessage ?? DateParseError.buildMessage(input, parameterName);
    super(
      message,
      'date_parse',
      false, // Date parsing errors are not retryable without changing input
      {
        operation: 'parse date',
        resource: `${parameterName} parameter`,
        parameters: { [parameterName]: input },
      },
      'date_parser'
    );

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, DateParseError);
    }
  }

  /**
   * Build a helpful error message for date parsing failures.
   */
  private static buildMessage(input: string, parameterName: string): string {
    const trimmed = input.trim();
    return `I couldn't understand '${trimmed}' as a date for ${parameterName}. ` +
      `Try formats like '2024-12-25', 'yesterday', '7 days ago', 'last week', or 'next Monday'.`;
  }

  override getWhatHappened(): string {
    return `The ${this.parameterName} parameter couldn't be parsed as a valid date.`;
  }

  override getHowToFix(): string {
    return "Try using a format like '2024-12-25', 'yesterday', '7 days ago', 'last week', or 'next Monday'.";
  }
}

/**
 * Error thrown when a tool can't do what it was asked because of its input:
 * a bad combination of arguments, a name that doesn't exist, an entry
 * Domestique didn't create. The message says what to change. Not retryable
 * as is, and not reported as an unexpected failure.
 */
export class ToolInputError extends ApiError {
  public override readonly name = 'ToolInputError';

  constructor(message: string) {
    super(message, 'validation', false, { operation: 'tool call' }, 'tool');
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ToolInputError);
    }
  }

  override getWhatHappened(): string {
    return "The request couldn't be carried out with the arguments given.";
  }

  override getHowToFix(): string {
    return 'Read the message, change the arguments it names, and call the tool again.';
  }
}

/**
 * Error thrown when Intervals.icu API calls fail.
 */
export class IntervalsApiError extends ApiError {
  public override readonly name = 'IntervalsApiError';

  constructor(
    message: string,
    category: ErrorCategory,
    isRetryable: boolean,
    context: ErrorContext,
    statusCode?: number,
    public readonly responseBody?: string
  ) {
    super(message, category, isRetryable, context, 'intervals', statusCode);

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, IntervalsApiError);
    }
  }

  /** Access problems are fixed by signing in again (or the server's API key), not by the request. */
  override getHowToFix(): string {
    switch (this.category) {
      case 'authentication':
        return 'Sign in to Domestique again with Intervals.icu (on a single-user server, check INTERVALS_API_KEY), then try again.';
      case 'authorization':
        return "Check that the ID is the athlete's own. If it is, reconnect Intervals.icu on Domestique's settings page to grant the missing permission.";
      default:
        return super.getHowToFix();
    }
  }

  /**
   * Create an error from an HTTP response status code.
   */
  static fromHttpStatus(
    statusCode: number,
    context: ErrorContext,
    responseBody?: string
  ): IntervalsApiError {
    const categorized = IntervalsApiError.categorizeStatus(statusCode, context);
    const { category, isRetryable } = categorized;
    const message = statusCode === 422 ? IntervalsApiError.validationMessage(context, responseBody) : categorized.message;
    return new IntervalsApiError(message, category, isRetryable, context, statusCode, responseBody);
  }

  /**
   * A 422 in Intervals.icu's own words when its body has them. The custom
   * field hint is kept for an unknown field, or when there's nothing to quote.
   */
  private static validationMessage(context: ErrorContext, responseBody?: string): string {
    let detail: string | undefined;
    try {
      const parsed: unknown = responseBody ? JSON.parse(responseBody) : undefined;
      if (parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string') {
        detail = (parsed as { error: string }).error.trim() || undefined;
      }
    } catch {
      // Not JSON: nothing to quote.
    }
    const base = `Intervals.icu rejected the ${context.operation} request (422)`;
    const hint =
      `This commonly means a referenced custom field hasn't been created in Intervals.icu — ` +
      `add it under Settings → Custom Fields.`;
    if (!detail) return `${base}. ${hint}`;
    return /unknown field/i.test(detail) ? `${base}: ${detail}. ${hint}` : `${base}: ${detail}`;
  }

  /**
   * Categorize an HTTP status code into an error category with appropriate message.
   */
  private static categorizeStatus(
    statusCode: number,
    context: ErrorContext
  ): { category: ErrorCategory; isRetryable: boolean; message: string } {
    const resourceInfo = context.resource ? ` '${context.resource}'` : '';

    switch (statusCode) {
      case 400:
        return {
          category: 'validation',
          isRetryable: false,
          message: `The request to ${context.operation} was invalid. Please check the parameters.`,
        };
      case 401:
        return {
          category: 'authentication',
          isRetryable: false,
          message: `Intervals.icu didn't accept Domestique's access. It may have been revoked or expired.`,
        };
      case 403:
        return {
          category: 'authorization',
          isRetryable: false,
          message: `Intervals.icu refused to ${context.operation}. Domestique may not have permission for it, or it isn't the athlete's own data.`,
        };
      case 404:
        return {
          category: 'not_found',
          isRetryable: false,
          message: `I couldn't find${resourceInfo}. It may have been deleted or the ID might be incorrect.`,
        };
      case 422:
        return {
          category: 'validation',
          isRetryable: false,
          message:
            `Intervals.icu rejected the ${context.operation} request (422). ` +
            `This commonly means a referenced custom field hasn't been created in Intervals.icu — ` +
            `add it under Settings → Custom Fields.`,
        };
      case 429:
        return {
          category: 'rate_limit',
          isRetryable: true,
          message: `Intervals.icu is temporarily limiting requests. Please try again in a few seconds.`,
        };
      case 500:
      case 502:
      case 503:
      case 504:
        return {
          category: 'service_unavailable',
          isRetryable: true,
          message: `Intervals.icu is temporarily unavailable. This is usually a brief issue. Please try again shortly.`,
        };
      default:
        if (statusCode >= 500) {
          return {
            category: 'service_unavailable',
            isRetryable: true,
            message: `Intervals.icu returned an error (${statusCode}). Please try again shortly.`,
          };
        }
        return {
          category: 'internal',
          isRetryable: false,
          message: `An unexpected error occurred with Intervals.icu (${statusCode}).`,
        };
    }
  }

  /**
   * Create an error for network/connection issues.
   */
  static networkError(context: ErrorContext, originalError?: Error): IntervalsApiError {
    const errorDetail = originalError?.message ? `: ${originalError.message}` : '';
    return new IntervalsApiError(
      `I'm having trouble connecting to Intervals.icu${errorDetail}. This is usually temporary. Please try again in a moment.`,
      'network',
      true,
      context
    );
  }
}

/**
 * True for an Intervals.icu 422 on a write. Intervals.icu answers 422 when a
 * payload names a custom field the athlete hasn't created; other bad payloads
 * get a 400.
 */
export function isMissingCustomFieldError(error: unknown): error is IntervalsApiError {
  return error instanceof IntervalsApiError && error.statusCode === 422;
}

/**
 * Error thrown when Garmin Connect personal API calls fail.
 */
export class GarminApiError extends ApiError {
  public override readonly name = 'GarminApiError';

  constructor(
    message: string,
    category: ErrorCategory,
    isRetryable: boolean,
    context: ErrorContext,
    statusCode?: number,
    public readonly responseBody?: string
  ) {
    super(message, category, isRetryable, context, 'garmin', statusCode);

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, GarminApiError);
    }
  }

  /**
   * Create an error from an HTTP response status code.
   */
  static fromHttpStatus(statusCode: number, context: ErrorContext, responseBody?: string): GarminApiError {
    const isRetryable = statusCode >= 500 || statusCode === 429;
    let category: ErrorCategory;
    let message: string;

    switch (statusCode) {
      case 401:
      case 403:
        category = 'authentication';
        message = 'Garmin Connect rejected the request. Please try again in a moment.';
        break;
      case 404:
        category = 'not_found';
        message = "I couldn't find that in Garmin Connect.";
        break;
      case 429:
        category = 'rate_limit';
        message = 'Garmin Connect is temporarily limiting requests. Please try again in a few seconds.';
        break;
      default:
        if (statusCode >= 500) {
          category = 'service_unavailable';
          message = 'Garmin Connect is temporarily unavailable. Please try again shortly.';
        } else {
          category = 'internal';
          message = `An unexpected error occurred with Garmin Connect (${statusCode}).`;
        }
    }

    return new GarminApiError(message, category, isRetryable, context, statusCode, responseBody);
  }

  /**
   * Garmin refused the personal API key itself: it expired, was deleted, or
   * was pasted wrong. Only a new key fixes it.
   */
  static keyRejected(context: ErrorContext, statusCode?: number, responseBody?: string): GarminApiError {
    return new GarminApiError(
      "Garmin Connect didn't accept the personal API key. It may have expired or been deleted. " +
        "Create a new key in Garmin Connect and add it on Domestique's settings page " +
        '(on a single-user server, update GARMIN_PERSONAL_API_KEY).',
      'authentication',
      false,
      context,
      statusCode,
      responseBody
    );
  }

  /**
   * Create an error for network/connection issues.
   */
  static networkError(context: ErrorContext, originalError?: Error): GarminApiError {
    const errorDetail = originalError?.message ? `: ${originalError.message}` : '';
    return new GarminApiError(
      `I'm having trouble connecting to Garmin Connect${errorDetail}. This is usually temporary. Please try again in a moment.`,
      'network',
      true,
      context
    );
  }
}

/**
 * Error thrown when Stride API calls fail. `code` is the machine-readable
 * code from Stride's problem+json body (e.g. `subscription_required`,
 * `garmin_data_withheld`, `insufficient_scope`), when there is one.
 */
export class StrideApiError extends ApiError {
  public override readonly name = 'StrideApiError';

  constructor(
    message: string,
    category: ErrorCategory,
    isRetryable: boolean,
    context: ErrorContext,
    statusCode?: number,
    public readonly code?: string,
    public readonly responseBody?: string
  ) {
    super(message, category, isRetryable, context, 'stride', statusCode);

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, StrideApiError);
    }
  }

  /**
   * Create an error from an HTTP response status code and Stride's
   * problem+json `code`.
   */
  static fromHttpStatus(statusCode: number, context: ErrorContext, code?: string, responseBody?: string): StrideApiError {
    const isRetryable = statusCode >= 500 || statusCode === 429;
    let category: ErrorCategory;
    let message: string;

    if (statusCode === 402 || code === 'subscription_required') {
      category = 'authorization';
      message = "The athlete's Stride subscription isn't active, so Stride won't share their data. It returns once they subscribe again.";
    } else if (code === 'garmin_data_withheld') {
      category = 'authorization';
      message = "Stride doesn't share sessions recorded through Garmin Connect with other apps. Use the Intervals.icu activity instead.";
    } else if (code === 'insufficient_scope') {
      category = 'authorization';
      message = "Domestique's access to Stride doesn't cover this. Connect Stride again on Domestique's settings page to grant it.";
    } else {
      switch (statusCode) {
        case 401:
          category = 'authentication';
          message = "Stride didn't accept Domestique's access. Connect Stride again on Domestique's settings page (on a single-user server, check STRIDE_API_TOKEN).";
          break;
        case 403:
          category = 'authorization';
          message = "Stride doesn't allow Domestique to access this.";
          break;
        case 404:
          category = 'not_found';
          message = "I couldn't find that in Stride.";
          break;
        case 429:
          category = 'rate_limit';
          message = 'Stride is temporarily limiting requests. Please try again in a few seconds.';
          break;
        default:
          if (statusCode >= 500) {
            category = 'service_unavailable';
            message = 'Stride is temporarily unavailable. Please try again shortly.';
          } else {
            category = 'internal';
            message = `An unexpected error occurred with Stride (${statusCode}).`;
          }
      }
    }

    return new StrideApiError(message, category, isRetryable, context, statusCode, code, responseBody);
  }

  /**
   * Domestique's access to Stride expired or was revoked: only connecting
   * again fixes it.
   */
  static reconnectError(reason: string): StrideApiError {
    return new StrideApiError(
      `Domestique's access to Stride has expired or was revoked (${reason}). ` +
        "Connect Stride again on Domestique's settings page.",
      'authentication',
      false,
      { operation: 'refresh authentication token' }
    );
  }

  /** Refreshing the access token failed for a reason other than a refused token. */
  static tokenRefreshError(attempts: number, cause?: Error): StrideApiError {
    const detail = cause?.message ? `: ${cause.message}` : '';
    return new StrideApiError(
      `I couldn't refresh Domestique's access to Stride${attempts ? ` after ${attempts} attempt(s)` : ''}${detail}. Please try again in a moment.`,
      'authentication',
      true,
      { operation: 'refresh authentication token' }
    );
  }

  /**
   * Create an error for network/connection issues.
   */
  static networkError(context: ErrorContext, originalError?: Error): StrideApiError {
    const errorDetail = originalError?.message ? `: ${originalError.message}` : '';
    return new StrideApiError(
      `I'm having trouble connecting to Stride${errorDetail}. This is usually temporary. Please try again in a moment.`,
      'network',
      true,
      context
    );
  }
}

/**
 * Error thrown when TrainerRoad API/iCal calls fail.
 */
export class TrainerRoadApiError extends ApiError {
  public override readonly name = 'TrainerRoadApiError';

  constructor(
    message: string,
    category: ErrorCategory,
    isRetryable: boolean,
    context: ErrorContext,
    statusCode?: number,
    public readonly responseBody?: string
  ) {
    super(message, category, isRetryable, context, 'trainerroad', statusCode);

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, TrainerRoadApiError);
    }
  }

  /**
   * Create an error from an HTTP response status code.
   */
  static fromHttpStatus(
    statusCode: number,
    context: ErrorContext,
    responseBody?: string
  ): TrainerRoadApiError {
    const isRetryable = statusCode >= 500 || statusCode === 429;
    let category: ErrorCategory;
    let message: string;

    switch (statusCode) {
      case 401:
      case 403:
        category = 'authentication';
        message = 'The TrainerRoad calendar URL may be invalid or expired. Please check the configuration.';
        break;
      case 404:
        category = 'not_found';
        message = "I couldn't find the TrainerRoad calendar. The URL may be incorrect.";
        break;
      case 429:
        category = 'rate_limit';
        message = 'TrainerRoad is temporarily limiting requests. Please try again in a few seconds.';
        break;
      default:
        if (statusCode >= 500) {
          category = 'service_unavailable';
          message = 'TrainerRoad is temporarily unavailable. Please try again shortly.';
        } else {
          category = 'internal';
          message = `An unexpected error occurred with TrainerRoad (${statusCode}).`;
        }
    }

    return new TrainerRoadApiError(message, category, isRetryable, context, statusCode, responseBody);
  }

  /**
   * Create an error for network/connection issues.
   */
  static networkError(context: ErrorContext, originalError?: Error): TrainerRoadApiError {
    const errorDetail = originalError?.message ? `: ${originalError.message}` : '';
    return new TrainerRoadApiError(
      `I'm having trouble connecting to TrainerRoad${errorDetail}. This is usually temporary. Please try again in a moment.`,
      'network',
      true,
      context
    );
  }

  /**
   * Create an error for iCal parsing failures.
   */
  static parseError(context: ErrorContext, originalError?: Error): TrainerRoadApiError {
    const errorDetail = originalError?.message ? `: ${originalError.message}` : '';
    return new TrainerRoadApiError(
      `I couldn't read the TrainerRoad calendar${errorDetail}. The calendar feed may be in an unexpected format.`,
      'validation',
      false,
      context
    );
  }
}

