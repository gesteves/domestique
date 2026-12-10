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
 * Validate the MCP authentication token from the Authorization header or the
 * `token` query parameter. Supports:
 * - Authorization: Bearer <token> (preferred)
 * - ?token=<token> (for connectors that only accept a URL, e.g. the Claude and
 *   ChatGPT connector setup documented in the README)
 *
 * @returns an error response to send, or `undefined` when the token is valid.
 */
export function rejectInvalidToken(req: Request): Response | undefined {
  const expectedToken = process.env.MCP_AUTH_TOKEN;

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

  // Fall back to query parameter for legacy support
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
 * Constant-time string comparison to prevent timing attacks.
 */
export function secureCompare(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return result === 0;
}

/**
 * Load and validate all required environment variables.
 * Throws if any required variable is missing.
 */
export function validateEnvironment(): void {
  const required = [
    'MCP_AUTH_TOKEN',
    'INTERVALS_API_KEY',
    'INTERVALS_ATHLETE_ID',
  ];

  // Whoop requires client credentials (tokens are stored in Redis)
  const whoopClientId = process.env.WHOOP_CLIENT_ID;
  if (whoopClientId) {
    required.push('WHOOP_CLIENT_SECRET', 'REDIS_URL');
  }

  // Signing in with Intervals.icu (and the MCP OAuth server) needs a
  // database, a secret, and the public URL.
  if (process.env.INTERVALS_CLIENT_ID) {
    required.push('INTERVALS_CLIENT_SECRET', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'DATABASE_PATH');
  }

  // The Intervals.icu webhook only makes sense with sign-in, and the
  // analysis queue it feeds lives in Redis.
  if (process.env.INTERVALS_WEBHOOK_SECRET) {
    required.push('INTERVALS_CLIENT_ID', 'REDIS_URL');
  }

  const missing = required.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}`
    );
  }
}

/**
 * Get configuration from environment variables.
 * Note: Whoop tokens are loaded from Redis, not env vars.
 */
export function getConfig() {
  const authEnabled = Boolean(process.env.INTERVALS_CLIENT_ID);
  return {
    port: parseInt(process.env.PORT ?? '3000', 10),
    mcpAuthToken: process.env.MCP_AUTH_TOKEN!,
    // Extra Origin hostnames allowed on /mcp, beyond localhost.
    mcpAllowedOrigins: (process.env.MCP_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h.length > 0),
    intervals: {
      apiKey: process.env.INTERVALS_API_KEY!,
      athleteId: process.env.INTERVALS_ATHLETE_ID!,
    },
    whoop: process.env.WHOOP_CLIENT_ID
      ? {
          accessToken: '', // Loaded from Redis
          refreshToken: '', // Loaded from Redis
          clientId: process.env.WHOOP_CLIENT_ID,
          clientSecret: process.env.WHOOP_CLIENT_SECRET!,
        }
      : null,
    // Sign-in with Intervals.icu and the MCP OAuth server. Until
    // INTERVALS_CLIENT_ID is set, the server runs as before: MCP_AUTH_TOKEN
    // and the owner's API key only.
    auth: authEnabled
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
    // Body secret of the Intervals.icu webhook. When set, the analysis is
    // started by Intervals.icu ACTIVITY_UPLOADED instead of Whoop.
    intervalsWebhookSecret: authEnabled ? (process.env.INTERVALS_WEBHOOK_SECRET ?? null) : null,
    // The Claude Code routine fired for each new swim, ride, or run.
    workoutAnalysis:
      process.env.WORKOUT_ANALYSIS_ROUTINE_URL && process.env.WORKOUT_ANALYSIS_ROUTINE_TOKEN
        ? {
            url: process.env.WORKOUT_ANALYSIS_ROUTINE_URL,
            token: process.env.WORKOUT_ANALYSIS_ROUTINE_TOKEN,
          }
        : null,
    trainerRoad: process.env.TRAINERROAD_CALENDAR_URL
      ? {
          calendarUrl: process.env.TRAINERROAD_CALENDAR_URL,
        }
      : null,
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
