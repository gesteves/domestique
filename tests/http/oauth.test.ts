import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { createApp, type DomestiqueApp } from '../../src/http/app.js';
import { createDatabase, migrateDatabase } from '../../src/db/index.js';
import { createAppFetch } from '../helpers/app-fetch.js';

// The registry records which Intervals.icu credentials it was built with, and
// registers one tool so the real MCP handler can answer tools/list.
const registryConfigs = vi.hoisted(() => [] as Array<Record<string, any>>);
vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function (config: Record<string, any>) {
    registryConfigs.push(config);
    return {
      getWhoopClient: vi.fn(() => null),
      getIntervalsClient: vi.fn(() => ({})),
      registerTools: vi.fn((server: any) => {
        server.registerTool(
          'whoami',
          {
            description: 'Says whose tools these are',
            inputSchema: z.object({}),
            outputSchema: z.object({ athlete: z.string() }),
          },
          async () => {
            const structuredContent = { athlete: config.intervals.athleteId };
            return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
          }
        );
      }),
    };
  }),
}));

// The queue is Redis-backed; record what the Intervals.icu webhook enqueues.
const queue = vi.hoisted(() => ({ enqueue: vi.fn(), enqueueActivity: vi.fn(), kick: vi.fn() }));
vi.mock('../../src/webhooks/workout-analysis-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/webhooks/workout-analysis-queue.js')>();
  return {
    ...actual,
    WorkoutAnalysisQueue: vi.fn().mockImplementation(function () {
      return { ...queue, start: vi.fn(), stop: vi.fn() };
    }),
  };
});

const BASE = 'http://localhost:3000';
const MCP_URL = `${BASE}/mcp`;
const CONNECTOR_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const OWNER = { id: 'i1', name: 'Owner Athlete' };
const FRIEND = { id: 'i2', name: 'Friend Athlete' };
const STRANGER = { id: 'i3', name: 'Stranger' };

const ENV = {
  MCP_AUTH_TOKEN: 'legacy-token',
  INTERVALS_API_KEY: 'owner-api-key',
  INTERVALS_ATHLETE_ID: 'i1',
  INTERVALS_CLIENT_ID: 'client-id',
  INTERVALS_CLIENT_SECRET: 'client-secret',
  BETTER_AUTH_SECRET: 'a-long-random-test-secret-0123456789abcdef',
  BETTER_AUTH_URL: BASE,
  DATABASE_PATH: ':memory:',
  INTERVALS_WEBHOOK_SECRET: 'hook-secret',
  WORKOUT_ANALYSIS_ROUTINE_URL: 'https://routine.example/fire',
  WORKOUT_ANALYSIS_ROUTINE_TOKEN: 'routine-token',
};

/** Intervals.icu's token endpoint: the code names the athlete signing in. */
function stubIntervalsTokenEndpoint() {
  const athletes: Record<string, { id: string; name: string }> = { owner: OWNER, friend: FRIEND, stranger: STRANGER };
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://intervals.icu/api/oauth/token')) {
      const code = new URLSearchParams(String(init?.body ?? '')).get('code') ?? '';
      const athlete = athletes[code];
      if (!athlete) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ token_type: 'Bearer', access_token: `icu-${athlete.id}`, scope: 'ACTIVITY:WRITE', athlete });
    }
    return realFetch(input, init);
  });
}

/** A browser: one cookie jar, no automatic redirects. */
function browser(appFetch: ReturnType<typeof createAppFetch>) {
  const jar = new Map<string, string>();
  return async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', BASE);
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await appFetch(new URL(path, BASE).toString(), { ...init, headers, redirect: 'manual' });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (!value || /Max-Age=0/i.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
}

type Browser = ReturnType<typeof browser>;

/** Sign in with Intervals.icu: returns the callback response. */
async function signIn(b: Browser, code: string, callbackURL = '/settings') {
  const res = await b('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'intervals', callbackURL, errorCallbackURL: '/login' }),
  });
  const { url } = (await res.json()) as { url: string };
  const state = new URL(url).searchParams.get('state');
  return b(`/api/auth/callback/intervals?code=${code}&state=${state}`);
}

/** The whole connector flow (DCR, authorize, sign-in, consent, token) for an athlete. */
async function connectorToken(appFetch: ReturnType<typeof createAppFetch>, code: string): Promise<string> {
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

function mcpRequest(method: string, auth?: string): RequestInit {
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

describe('Intervals.icu sign-in and MCP OAuth', () => {
  const savedEnv = { ...process.env };
  let app: DomestiqueApp;
  let appFetch: ReturnType<typeof createAppFetch>;

  beforeEach(async () => {
    Object.assign(process.env, ENV);
    registryConfigs.length = 0;
    vi.clearAllMocks();
    stubIntervalsTokenEndpoint();
    app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...savedEnv };
  });

  const inviteFriend = () => app.web!.directory.addInvite(FRIEND.id, 'Friend');

  it('serves a connector the athlete authorized, with their own Intervals.icu token', async () => {
    await inviteFriend();
    const token = await connectorToken(appFetch, 'friend');

    const res = await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${token}`));

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('whoami');
    expect(registryConfigs).toHaveLength(1);
    expect(registryConfigs[0].intervals).toEqual({ athleteId: FRIEND.id, accessToken: `icu-${FRIEND.id}` });
    // Whoop and TrainerRoad are the owner's alone.
    expect(registryConfigs[0].whoop).toBeNull();
    expect(registryConfigs[0].trainerroad).toBeNull();
  });

  it('refuses sign-in to an athlete who is not invited', async () => {
    const res = await signIn(browser(appFetch), 'stranger');

    const location = new URL(res.headers.get('location')!, BASE);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBe('not_invited');
    expect(await app.web!.directory.listMembers()).toEqual([]);
  });

  it('cuts off a connector as soon as the invite is withdrawn', async () => {
    await inviteFriend();
    const token = await connectorToken(appFetch, 'friend');
    await app.web!.directory.removeInvite(FRIEND.id);

    const res = await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${token}`));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Access to Domestique has been withdrawn' });
  });

  it('lets the owner sign in without an invite and switches their tools to the OAuth token', async () => {
    // Before signing in, the owner's tools use the API key.
    await appFetch(MCP_URL, mcpRequest('tools/list', 'Bearer legacy-token'));
    expect(registryConfigs.at(-1)!.intervals).toEqual({ apiKey: 'owner-api-key', athleteId: 'i1' });

    const res = await signIn(browser(appFetch), 'owner');
    expect(new URL(res.headers.get('location')!, BASE).pathname).toBe('/settings');

    await appFetch(MCP_URL, mcpRequest('tools/list', 'Bearer legacy-token'));
    expect(registryConfigs.at(-1)!.intervals).toEqual({ athleteId: 'i1', accessToken: 'icu-i1' });
  });

  describe('/mcp authentication', () => {
    it('accepts the legacy token as a bearer token or ?token=', async () => {
      expect((await appFetch(MCP_URL, mcpRequest('tools/list', 'Bearer legacy-token'))).status).toBe(200);
      expect((await appFetch(`${MCP_URL}?token=legacy-token`, mcpRequest('tools/list'))).status).toBe(200);
    });

    it('rejects a wrong ?token= with 403', async () => {
      const res = await appFetch(`${MCP_URL}?token=wrong`, mcpRequest('tools/list'));
      expect(res.status).toBe(403);
    });

    it('challenges a request without a token, pointing at the resource metadata', async () => {
      const res = await appFetch(MCP_URL, mcpRequest('tools/list'));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain(
        `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`
      );
    });

    it('challenges a bearer token Domestique did not issue', async () => {
      const res = await appFetch(MCP_URL, mcpRequest('tools/list', 'Bearer not-a-jwt'));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
    });
  });

  describe('discovery', () => {
    it('describes /mcp as a protected resource of this authorization server', async () => {
      const res = await appFetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        resource: MCP_URL,
        authorization_servers: [`${BASE}/api/auth`],
      });
    });

    it('publishes authorization server metadata with dynamic registration', async () => {
      const res = await appFetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
      expect(res.status).toBe(200);
      const metadata = (await res.json()) as Record<string, unknown>;
      expect(metadata.issuer).toBe(`${BASE}/api/auth`);
      expect(metadata.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
      expect(metadata.code_challenge_methods_supported).toContain('S256');
    });
  });

  describe('Intervals.icu webhook', () => {
    const deliver = (events: unknown[], secret = 'hook-secret') =>
      appFetch(`${BASE}/webhooks/intervals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, events }),
      });

    it("queues the owner's uploaded activities for analysis", async () => {
      const res = await deliver([{ athlete_id: 'i1', type: 'ACTIVITY_UPLOADED', activity: { id: 'i100' } }]);

      expect(res.status).toBe(200);
      expect(queue.enqueueActivity).toHaveBeenCalledWith('owner', 'i100');
      expect(queue.kick).toHaveBeenCalled();
    });

    it('ignores other event types, unknown athletes and friends (no routine yet)', async () => {
      await inviteFriend();
      await signIn(browser(appFetch), 'friend');

      const res = await deliver([
        { athlete_id: 'i1', type: 'APP_SCOPE_CHANGED' },
        { athlete_id: 'i99', type: 'ACTIVITY_UPLOADED', activity: { id: 'i101' } },
        { athlete_id: 'i2', type: 'ACTIVITY_UPLOADED', activity: { id: 'i102' } },
      ]);

      expect(res.status).toBe(200);
      expect(queue.enqueueActivity).not.toHaveBeenCalled();
    });

    it('rejects a delivery with the wrong secret', async () => {
      const res = await deliver([{ athlete_id: 'i1', type: 'ACTIVITY_UPLOADED', activity: { id: 'i100' } }], 'nope');
      expect(res.status).toBe(401);
      expect(queue.enqueueActivity).not.toHaveBeenCalled();
    });
  });
});

describe('with sign-in not configured', () => {
  const savedEnv = { ...process.env };
  let appFetch: ReturnType<typeof createAppFetch>;

  beforeEach(() => {
    Object.assign(process.env, ENV);
    delete process.env.INTERVALS_CLIENT_ID;
    appFetch = createAppFetch(createApp());
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it.each([
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server/api/auth',
    '/.well-known/openid-configuration/api/auth',
    '/api/auth/ok',
  ])('answers 404 for %s', async (path) => {
    expect((await appFetch(`${BASE}${path}`)).status).toBe(404);
  });

  it('answers 404 for the Intervals.icu webhook', async () => {
    const res = await appFetch(`${BASE}/webhooks/intervals`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });

  it('still serves the owner with the legacy token', async () => {
    expect((await appFetch(MCP_URL, mcpRequest('tools/list', 'Bearer legacy-token'))).status).toBe(200);
    expect((await appFetch(MCP_URL, mcpRequest('tools/list'))).status).toBe(401);
  });
});

describe('database', () => {
  it('migrates an in-memory database', async () => {
    const db = createDatabase(':memory:');
    await migrateDatabase(db);
    const tables = await db.$client.execute("select name from sqlite_master where type = 'table'");
    expect(tables.rows.map((r) => r.name)).toEqual(expect.arrayContaining(['user', 'account', 'invite', 'oauth_client']));
  });
});
