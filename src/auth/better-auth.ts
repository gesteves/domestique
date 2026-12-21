import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { genericOAuth } from 'better-auth/plugins/generic-oauth';
import { jwt } from 'better-auth/plugins/jwt';
import { oauthProvider } from '@better-auth/oauth-provider';
import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import type { Database } from '../db/index.js';
import * as schema from '../db/schema.js';
import { isAthleteAllowed, normalizeAthleteId } from './allowlist.js';
import { logInfo } from '../utils/logger.js';

/** Better Auth provider ID for Intervals.icu sign-in. */
export const INTERVALS_PROVIDER_ID = 'intervals';

/** Better Auth's routes live under this path (`src/app/api/auth/[...all]`). */
export const AUTH_BASE_PATH = '/api/auth';

/**
 * Intervals.icu scopes Domestique asks for at sign-in: everything its tools
 * read or write (WRITE includes READ). `SETTINGS:WRITE` lets `/settings`
 * create the Whoop custom fields. Intervals.icu wants them comma-separated,
 * and Better Auth joins scopes with spaces (and won't let `scope` be
 * overridden), so they go in as a single pre-joined entry. Athletes who
 * signed in before a scope was added have to sign in again to grant it.
 */
export const INTERVALS_SCOPES = 'ACTIVITY:WRITE,WELLNESS:WRITE,CALENDAR:WRITE,SETTINGS:WRITE,CHATS:WRITE';

export interface AuthOptions {
  /** Public origin of the app, e.g. `https://domestiquemcp.com`. */
  baseUrl: string;
  /** Signs sessions and encrypts stored tokens and signing keys. */
  secret: string;
  db: Database;
  intervals: {
    clientId: string;
    clientSecret: string;
    /** Overridable for tests. */
    authorizationUrl?: string;
    tokenUrl?: string;
  };
  /** The owner's Intervals.icu athlete ID: always allowed to sign in. */
  ownerAthleteId: string;
  /** Called after an Intervals.icu account is linked or its token changes. */
  onIntervalsAccountChanged?: (athleteId: string) => void;
}

/** The MCP endpoint's resource identifier (RFC 8707), which access tokens are issued for. */
export function mcpResourceUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/mcp`;
}

/**
 * Better Auth, configured as:
 * - a sign-in with Intervals.icu (generic OAuth; Intervals.icu tokens don't
 *   expire and come with no refresh token), limited to invited athletes;
 * - the OAuth 2.1 authorization server for the MCP endpoint, with dynamic
 *   client registration (ChatGPT) and Client ID Metadata Documents (Claude).
 *   Access tokens for `/mcp` are JWTs signed with keys from the jwt plugin,
 *   so `/mcp` verifies them without a database lookup.
 */
export function createAuth(options: AuthOptions) {
  const { db, ownerAthleteId } = options;
  const baseUrl = options.baseUrl.replace(/\/$/, '');
  const mcpResource = mcpResourceUrl(baseUrl);

  return betterAuth({
    appName: 'Domestique',
    baseURL: baseUrl,
    basePath: AUTH_BASE_PATH,
    secret: options.secret,
    database: drizzleAdapter(db, { provider: 'sqlite', schema }),
    telemetry: { enabled: false },
    // Nothing in the browser needs these, and they hand a session's raw
    // Intervals.icu token, or a JWT for it, to any script on the page. The
    // server still calls them through `auth.api`.
    disabledPaths: ['/token', '/get-access-token', '/refresh-token', '/account-info'],
    trustedOrigins: [baseUrl],
    advanced: {
      ipAddress: { ipAddressHeaders: ['fly-client-ip', 'x-forwarded-for'] },
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: false },
    },
    user: {
      // Only invited athletes (and the owner) get in, on first sign-in and on
      // every one after.
      validateUserInfo: async ({ source }) => {
        if (source.oauth?.providerId !== INTERVALS_PROVIDER_ID) {
          return { error: 'unsupported_sign_in', errorDescription: 'Sign in with Intervals.icu.' };
        }
        const athleteId = normalizeAthleteId(source.oauth.profile?.id);
        if (!(await isAthleteAllowed(db, athleteId, ownerAthleteId))) {
          logInfo('Auth', `Sign-in refused for athlete ${athleteId || '(unknown)'}: not invited`);
          return { error: 'not_invited', errorDescription: 'This Intervals.icu athlete has not been invited.' };
        }
      },
    },
    databaseHooks: {
      account: {
        create: {
          after: async (account) => {
            if (account.providerId === INTERVALS_PROVIDER_ID) options.onIntervalsAccountChanged?.(account.accountId);
          },
        },
        update: {
          after: async (account) => {
            if (account.providerId === INTERVALS_PROVIDER_ID) options.onIntervalsAccountChanged?.(account.accountId);
          },
        },
      },
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: INTERVALS_PROVIDER_ID,
            name: 'Intervals.icu',
            clientId: options.intervals.clientId,
            clientSecret: options.intervals.clientSecret,
            authorizationUrl: options.intervals.authorizationUrl ?? 'https://intervals.icu/oauth/authorize',
            tokenUrl: options.intervals.tokenUrl ?? 'https://intervals.icu/api/oauth/token',
            scopes: [INTERVALS_SCOPES],
            authentication: 'post',
            pkce: true,
            // The token response carries the athlete ({ id, name }); there's no
            // userinfo endpoint. Intervals.icu doesn't share the athlete's email,
            // so a placeholder fills Better Auth's required email field.
            getUserInfo: async (tokens) => {
              const athlete = tokens.raw?.athlete as { id?: unknown; name?: unknown } | undefined;
              if (!athlete?.id) return null;
              const athleteId = normalizeAthleteId(athlete.id);
              return {
                id: athleteId,
                name: typeof athlete.name === 'string' && athlete.name ? athlete.name : athleteId,
                email: athleteEmail(athleteId),
                emailVerified: true,
              };
            },
          },
        ],
      }),
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: '/login',
        consentPage: '/consent',
        scopes: ['openid', 'profile', 'offline_access'],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        resources: [mcpResource],
        enforcePerClientResources: false,
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: 'mcp-2026-07-28',
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Placeholder email for an athlete: Better Auth requires one, and
 * Intervals.icu doesn't share it. `.invalid` can never receive mail.
 */
export function athleteEmail(athleteId: string): string {
  return `${athleteId.toLowerCase()}@athletes.intervals.invalid`;
}
