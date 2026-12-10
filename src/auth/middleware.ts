import { localhostAllowedOrigins, originValidationResponse } from '@modelcontextprotocol/server';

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
  // Sign-in with Intervals.icu is how every athlete, the owner included,
  // reaches Domestique: it needs the OAuth app, a database, a secret, and the
  // public URL. INTERVALS_ATHLETE_ID names the owner.
  const required = [
    'INTERVALS_ATHLETE_ID',
    'INTERVALS_CLIENT_ID',
    'INTERVALS_CLIENT_SECRET',
    'BETTER_AUTH_SECRET',
    'BETTER_AUTH_URL',
    'DATABASE_PATH',
  ];

  // Whoop requires client credentials (tokens are stored in Redis)
  if (process.env.WHOOP_CLIENT_ID) {
    required.push('WHOOP_CLIENT_SECRET', 'REDIS_URL');
  }

  // The analysis queue the Intervals.icu webhook feeds lives in Redis.
  if (process.env.INTERVALS_WEBHOOK_SECRET) {
    required.push('REDIS_URL');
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
 */
export function getConfig() {
  return {
    port: parseInt(process.env.PORT ?? '3000', 10),
    // Extra Origin hostnames allowed on /mcp, beyond localhost.
    mcpAllowedOrigins: (process.env.MCP_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h.length > 0),
    /** The owner's Intervals.icu athlete ID: always allowed to sign in, and the admin. */
    ownerAthleteId: process.env.INTERVALS_ATHLETE_ID!,
    // Whoop's OAuth app. Each athlete links their own account; the tokens
    // live in Redis.
    whoop: process.env.WHOOP_CLIENT_ID
      ? {
          clientId: process.env.WHOOP_CLIENT_ID,
          clientSecret: process.env.WHOOP_CLIENT_SECRET!,
        }
      : null,
    // Sign-in with Intervals.icu and the MCP OAuth server.
    auth: {
      baseUrl: process.env.BETTER_AUTH_URL!,
      secret: process.env.BETTER_AUTH_SECRET!,
      databasePath: process.env.DATABASE_PATH!,
      intervals: {
        clientId: process.env.INTERVALS_CLIENT_ID!,
        clientSecret: process.env.INTERVALS_CLIENT_SECRET!,
      },
    },
    // Body secret of the Intervals.icu webhook, which starts the workout
    // analysis on ACTIVITY_UPLOADED.
    intervalsWebhookSecret: process.env.INTERVALS_WEBHOOK_SECRET ?? null,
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
