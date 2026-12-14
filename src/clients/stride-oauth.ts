import { createHash, randomBytes } from 'node:crypto';
import { logApiCall } from '../utils/logger.js';
import type { OAuthTokens } from '../utils/redis.js';

const STRIDE_OAUTH_BASE = 'https://api.stride.is/oauth';
export const STRIDE_API_BASE = 'https://api.stride.is/v1';
const TIMEOUT_MS = 30_000;

/**
 * What Domestique reads from and writes to Stride: the profile, planned and
 * completed sessions (and their RPE and feel), calendar entries, thresholds,
 * and the workouts attached to sessions.
 */
export const STRIDE_SCOPES =
  'athlete.read activities.read activities.write calendar.read metrics.read metrics.write workouts.read';

/** An unguessable OAuth `state` value. */
export function generateOAuthState(): string {
  return randomBytes(24).toString('base64url');
}

/** A PKCE verifier and its S256 challenge. */
export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: pkceChallenge(verifier) };
}

/** The S256 challenge for a PKCE verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** HTTP Basic client authentication for the token endpoint. */
function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
}

/** The Stride consent page URL. */
export function buildStrideAuthorizationUrl(
  clientId: string,
  redirectUri: string,
  state: string,
  codeChallenge: string
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: STRIDE_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    resource: STRIDE_API_BASE,
  });
  return `${STRIDE_OAUTH_BASE}/authorize?${params.toString()}`;
}

/**
 * Exchange an authorization code for tokens.
 * @throws Error when Stride refuses the code or returns no refresh token.
 */
export async function exchangeStrideCode(options: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<OAuthTokens> {
  logApiCall('Stride', '/oauth/token', 'POST');
  const response = await fetch(`${STRIDE_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(options.clientId, options.clientSecret),
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: options.code,
      redirect_uri: options.redirectUri,
      code_verifier: options.codeVerifier,
      resource: STRIDE_API_BASE,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Stride token exchange failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!body.access_token || !body.refresh_token || typeof body.expires_in !== 'number') {
    throw new Error('Stride token exchange returned no access or refresh token');
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + body.expires_in * 1000,
  };
}

/** POST a refresh grant to Stride's token endpoint; the caller reads the response. */
export function requestStrideRefresh(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
  signal: AbortSignal
): Promise<Response> {
  logApiCall('Stride', '/oauth/token', 'POST');
  return fetch(`${STRIDE_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(clientId, clientSecret),
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      resource: STRIDE_API_BASE,
    }),
    signal,
  });
}

/**
 * The Stride athlete ID an access token belongs to.
 * @throws Error when Stride doesn't answer with one.
 */
export async function fetchStrideAthleteId(accessToken: string): Promise<string> {
  logApiCall('Stride', '/athlete');
  const response = await fetch(`${STRIDE_API_BASE}/athlete`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Stride athlete request failed: ${response.status}`);
  const body = (await response.json()) as { id?: unknown };
  if (typeof body.id !== 'string' || !body.id) throw new Error('Stride athlete has no id');
  return body.id;
}

/**
 * An app token for Stride's app-level endpoints (webhook subscriptions),
 * from the client credentials grant. Not an athlete's token.
 * @throws Error when Stride refuses the credentials.
 */
export async function requestStrideAppToken(clientId: string, clientSecret: string): Promise<string> {
  logApiCall('Stride', '/oauth/token', 'POST');
  const response = await fetch(`${STRIDE_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(clientId, clientSecret),
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', resource: STRIDE_API_BASE }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Stride app token request failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) throw new Error('Stride returned no app token');
  return body.access_token;
}

