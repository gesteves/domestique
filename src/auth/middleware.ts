import { createHash, timingSafeEqual } from 'crypto';
import { localhostAllowedOrigins, originValidationResponse } from '@modelcontextprotocol/server';
import { logError } from '../utils/logger.js';

/**
 * Validate the `Origin` header, as the 2026-07-28 Streamable HTTP transport
 * requires (DNS rebinding protection).
 *
 * Requests without an `Origin` (server-to-server connectors like Claude and
 * ChatGPT) pass. Requests with one must come from localhost (e.g. MCP
 * Inspector) or a hostname in `extraHostnames`.
 *
 * @returns a 403 response to send, or `undefined` when the request may proceed.
 */
export function rejectDisallowedOrigin(req: Request, extraHostnames: string[] = []): Response | undefined {
  return originValidationResponse(req, [...localhostAllowedOrigins(), ...extraHostnames]);
}

/**
 * Single-user mode: validate `MCP_AUTH_TOKEN` from the Authorization header
 * or the `token` query parameter. Supports:
 * - Authorization: Bearer <token> (preferred)
 * - ?token=<token> (for connectors that only accept a URL, e.g. the Claude and
 *   ChatGPT connector setup documented in the README)
 *
 * @returns an error response to send, or `undefined` when the token is valid.
 */
export function rejectInvalidToken(req: Request, expectedToken: string | undefined): Response | undefined {
  if (!expectedToken) {
    logError('Auth', 'MCP_AUTH_TOKEN environment variable not set');
    return Response.json({ error: 'Server configuration error' }, { status: 500 });
  }

  // Try Authorization header first (Bearer token)
  let providedToken: string | undefined;
  const authHeader = req.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    providedToken = authHeader.slice(7);
  }

  // Fall back to query parameter for connectors that only take a URL
  if (!providedToken) {
    providedToken = new URL(req.url).searchParams.get('token') ?? undefined;
  }

  if (!providedToken) {
    return Response.json({ error: 'Authentication token required' }, { status: 401 });
  }

  // Constant-time comparison to prevent timing attacks
  if (!secureCompare(providedToken, expectedToken)) {
    return Response.json({ error: 'Invalid authentication token' }, { status: 403 });
  }

  return undefined;
}

/**
 * Whether the server runs in sign-in mode: set by `INTERVALS_CLIENT_ID`.
 * Otherwise it runs in single-user mode, for the owner alone.
 */
export function isSignInMode(): boolean {
  return Boolean(process.env.INTERVALS_CLIENT_ID);
}

/**
 * Constant-time string comparison to prevent timing attacks. Both sides are
 * hashed first, so the time doesn't reveal the secret's length either.
 */
export function secureCompare(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Load and validate all required environment variables.
 * Throws if any required variable is missing.
 */
export function validateEnvironment(): void {
  // INTERVALS_ATHLETE_ID names the owner in both modes.
  const required = ['INTERVALS_ATHLETE_ID'];

  if (isSignInMode()) {
    // Sign-in mode: every athlete, the owner included, signs in with
    // Intervals.icu. It needs the OAuth app, a database, a secret, and the
    // public URL.
    required.push('INTERVALS_CLIENT_SECRET', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'DATABASE_PATH');
  } else {
    // Single-user mode: a static token for /mcp and the owner's API key.
    required.push('MCP_AUTH_TOKEN', 'INTERVALS_API_KEY');
  }

  // Whoop requires client credentials (tokens are stored in Redis)
  if (process.env.WHOOP_CLIENT_ID) {
    required.push('WHOOP_CLIENT_SECRET', 'REDIS_URL');
  }

  // Stride's OAuth app (sign-in mode): its tokens live in Redis, like Whoop's.
  if (isSignInMode() && process.env.STRIDE_CLIENT_ID) {
    required.push('STRIDE_CLIENT_SECRET', 'REDIS_URL');
  }

  // Intervals.icu sends webhooks only to an OAuth app, and the analysis
  // queue they feed lives in Redis.
  if (process.env.INTERVALS_WEBHOOK_SECRET) {
    required.push('INTERVALS_CLIENT_ID', 'REDIS_URL');
  }

  const missing = [...new Set(required)].filter((key) => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}`
    );
  }
}

/**
 * Get configuration from environment variables.
 * Note: Whoop tokens are loaded from Redis, not env vars.
 *
 * Exactly one of `auth` (sign-in mode) and `single` (single-user mode) is
 * set. Sign-in mode never reads the single-user variables, even if they're
 * still in the environment.
 */
export function getConfig() {
  const signIn = isSignInMode();
  return {
    port: parseInt(process.env.PORT ?? '3000', 10),
    // Extra Origin hostnames allowed on /mcp, beyond localhost.
    mcpAllowedOrigins: (process.env.MCP_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h.length > 0),
    /** The owner's Intervals.icu athlete ID: always allowed to sign in, and the admin. */
    ownerAthleteId: process.env.INTERVALS_ATHLETE_ID!,
    // Whoop's OAuth app. In sign-in mode each athlete links their own account
    // on /settings; in single-user mode the owner runs `npm run whoop:auth`.
    // The tokens live in Redis.
    whoop: process.env.WHOOP_CLIENT_ID
      ? {
          clientId: process.env.WHOOP_CLIENT_ID,
          clientSecret: process.env.WHOOP_CLIENT_SECRET!,
        }
      : null,
    // Stride's OAuth app (sign-in mode only): each athlete connects their
    // own Stride account on /settings. The tokens live in Redis. The
    // webhook secret, from `npm run stride:webhook`, signs Stride's events.
    stride: signIn && process.env.STRIDE_CLIENT_ID
      ? {
          clientId: process.env.STRIDE_CLIENT_ID,
          clientSecret: process.env.STRIDE_CLIENT_SECRET!,
          webhookSecret: process.env.STRIDE_WEBHOOK_SECRET ?? null,
        }
      : null,
    // Sign-in mode: sign-in with Intervals.icu and the MCP OAuth server.
    auth: signIn
      ? {
          baseUrl: process.env.BETTER_AUTH_URL!,
          secret: process.env.BETTER_AUTH_SECRET!,
          databasePath: process.env.DATABASE_PATH!,
          intervals: {
            clientId: process.env.INTERVALS_CLIENT_ID!,
            clientSecret: process.env.INTERVALS_CLIENT_SECRET!,
          },
        }
      : null,
    // Single-user mode: the owner alone, set up entirely from the environment.
    single: signIn
      ? null
      : {
          mcpAuthToken: process.env.MCP_AUTH_TOKEN!,
          intervalsApiKey: process.env.INTERVALS_API_KEY!,
          trainerRoad: process.env.TRAINERROAD_CALENDAR_URL
            ? { calendarUrl: process.env.TRAINERROAD_CALENDAR_URL }
            : null,
          // Garmin Connect personal API key, for Training Effect and VO2max.
          garmin: process.env.GARMIN_PERSONAL_API_KEY
            ? { apiKey: process.env.GARMIN_PERSONAL_API_KEY }
            : null,
          // The owner's Stride personal access token: read-only Stride
          // features (planned sessions, races, calendar entries).
          stride: process.env.STRIDE_API_TOKEN
            ? { accessToken: process.env.STRIDE_API_TOKEN }
            : null,
          // The Claude Code routine fired for each new swim, ride, or run,
          // started from the Whoop webhook.
          workoutAnalysis:
            process.env.WORKOUT_ANALYSIS_ROUTINE_URL && process.env.WORKOUT_ANALYSIS_ROUTINE_TOKEN
              ? {
                  url: process.env.WORKOUT_ANALYSIS_ROUTINE_URL,
                  token: process.env.WORKOUT_ANALYSIS_ROUTINE_TOKEN,
                }
              : null,
        },
    // Body secret of the Intervals.icu webhook (sign-in mode only), which
    // starts the workout analysis on ACTIVITY_UPLOADED.
    intervalsWebhookSecret: signIn ? (process.env.INTERVALS_WEBHOOK_SECRET ?? null) : null,
    googleWeather: process.env.GOOGLE_API_KEY
      ? {
          apiKey: process.env.GOOGLE_API_KEY,
        }
      : null,
    googleAirQuality: process.env.GOOGLE_API_KEY
      ? {
          apiKey: process.env.GOOGLE_API_KEY,
        }
      : null,
    googlePollen: process.env.GOOGLE_API_KEY
      ? {
          apiKey: process.env.GOOGLE_API_KEY,
        }
      : null,
    googleElevation: process.env.GOOGLE_API_KEY
      ? {
          apiKey: process.env.GOOGLE_API_KEY,
        }
      : null,
    googleGeocoding: process.env.GOOGLE_API_KEY
      ? {
          apiKey: process.env.GOOGLE_API_KEY,
        }
      : null,
    googleTimezone: process.env.GOOGLE_API_KEY
      ? {
          apiKey: process.env.GOOGLE_API_KEY,
        }
      : null,
  };
}
