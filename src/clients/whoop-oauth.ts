import { randomBytes } from 'node:crypto';
import { logApiCall, logWarn } from '../utils/logger.js';
import type { WhoopTokens } from '../utils/redis.js';

const WHOOP_AUTH_BASE = 'https://api.prod.whoop.com/oauth/oauth2';
const WHOOP_API_BASE = 'https://api.prod.whoop.com/developer/v2';
const TIMEOUT_MS = 30_000;

/** Everything Domestique reads from Whoop, plus `offline` for a refresh token. */
export const WHOOP_SCOPES = 'offline read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement';

/** An unguessable OAuth `state` value. */
export function generateOAuthState(): string {
  return randomBytes(24).toString('base64url');
}

/** The Whoop consent page URL. */
export function buildWhoopAuthorizationUrl(clientId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: WHOOP_SCOPES,
    state,
  });
  return `${WHOOP_AUTH_BASE}/auth?${params.toString()}`;
}

/**
 * Exchange an authorization code for tokens.
 * @throws Error when Whoop refuses the code or returns no refresh token.
 */
export async function exchangeWhoopCode(options: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<WhoopTokens> {
  logApiCall('Whoop', '/oauth/oauth2/token', 'POST');
  const response = await fetch(`${WHOOP_AUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: options.code,
      client_id: options.clientId,
      client_secret: options.clientSecret,
      redirect_uri: options.redirectUri,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Whoop token exchange failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!body.access_token || !body.refresh_token || typeof body.expires_in !== 'number') {
    throw new Error('Whoop token exchange returned no access or refresh token');
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + body.expires_in * 1000,
  };
}

/**
 * The Whoop user ID an access token belongs to.
 * @throws Error when Whoop doesn't answer with one.
 */
export async function fetchWhoopUserId(accessToken: string): Promise<number> {
  logApiCall('Whoop', '/user/profile/basic');
  const response = await fetch(`${WHOOP_API_BASE}/user/profile/basic`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Whoop profile request failed: ${response.status}`);
  const body = (await response.json()) as { user_id?: unknown };
  if (typeof body.user_id !== 'number') throw new Error('Whoop profile has no user_id');
  return body.user_id;
}

/**
 * Revoke Domestique's access to a Whoop account. Best effort: a failure is
 * logged, and the tokens are forgotten locally either way.
 */
export async function revokeWhoopAccess(accessToken: string): Promise<void> {
  try {
    logApiCall('Whoop', '/user/access', 'DELETE');
    const response = await fetch(`${WHOOP_API_BASE}/user/access`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) logWarn('Whoop', `Revoking access returned ${response.status}`);
  } catch (error) {
    logWarn('Whoop', `Revoking access failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
