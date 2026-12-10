import { expect } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import type { createAppFetch } from './app-fetch.js';
import { TEST_BASE_URL, browser, signIn } from './browser.js';

const BASE = TEST_BASE_URL;
export const MCP_URL = `${BASE}/mcp`;
const CONNECTOR_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/**
 * The whole connector flow (DCR, authorize, sign-in with Intervals.icu,
 * consent, token) for the athlete the code names: an MCP access token.
 */
export async function connectorToken(appFetch: ReturnType<typeof createAppFetch>, code: string): Promise<string> {
  const b = browser(appFetch);
  const registration = await b('/api/auth/oauth2/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: [CONNECTOR_CALLBACK],
      token_endpoint_auth_method: 'none',
      client_name: 'Claude',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  expect(registration.status).toBe(201);
  const client = (await registration.json()) as { client_id: string };

  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: CONNECTOR_CALLBACK,
    scope: 'offline_access',
    state: 'connector-state',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: MCP_URL,
  });

  // No session yet: the authorization server sends the athlete to /login.
  let res = await b(`/api/auth/oauth2/authorize?${query}`);
  const login = new URL(res.headers.get('location')!, BASE);
  expect(login.pathname).toBe('/login');

  // The login page signs in and resumes the authorization, as its button does.
  res = await signIn(b, code, `/api/auth/oauth2/authorize${login.search}`);
  res = await b(res.headers.get('location')!);
  const consent = new URL(res.headers.get('location')!, BASE);
  expect(consent.pathname).toBe('/consent');

  res = await b('/api/auth/oauth2/consent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accept: true, oauth_query: consent.search.slice(1) }),
  });
  const { url } = (await res.json()) as { url: string };
  const authorizationCode = new URL(url).searchParams.get('code')!;

  res = await b('/api/auth/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: authorizationCode,
      redirect_uri: CONNECTOR_CALLBACK,
      client_id: client.client_id,
      code_verifier: verifier,
      resource: MCP_URL,
    }),
  });
  const tokens = (await res.json()) as { access_token: string };
  expect(tokens.access_token).toBeTruthy();
  return tokens.access_token;
}

/** A 2026-07-28 MCP request, with an optional Authorization header. */
export function mcpRequest(method: string, auth?: string): RequestInit {
  const version = '2026-07-28';
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version,
      'Mcp-Method': method,
      ...(auth ? { Authorization: auth } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: version,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 'test-client', version: '1.0.0' },
        },
      },
    }),
  };
}
