import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { AUTH_MAX_BODY_BYTES, createApp, type DomestiqueApp } from '../../src/http/app.js';
import { createDatabase, migrateDatabase } from '../../src/db/index.js';
import { createAppFetch } from '../helpers/app-fetch.js';
import { ATHLETES, browser, signIn, stubFetch } from '../helpers/browser.js';
import { MCP_URL, connectorToken, mcpRequest } from '../helpers/connector.js';
import { restoreEnv } from '../helpers/env.js';

// The registry records which Intervals.icu credentials it was built with, and
// registers one tool so the real MCP handler can answer tools/list.
const registryConfigs = vi.hoisted(() => [] as Array<Record<string, any>>);
vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function (config: Record<string, any>) {
    registryConfigs.push(config);
    return {
      getWhoopClient: vi.fn(() => null),
      getIntervalsClient: vi.fn(() => ({})),
      getInstructions: () => 'Test instructions',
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
vi.mock('../../src/webhooks/routine-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/webhooks/routine-queue.js')>();
  return {
    ...actual,
    RoutineQueue: vi.fn().mockImplementation(function () {
      return { ...queue, start: vi.fn(), stop: vi.fn() };
    }),
  };
});

const BASE = 'http://localhost:3000';
const FRIEND = ATHLETES.friend;

const ENV = {
  INTERVALS_ATHLETE_ID: 'i1',
  INTERVALS_CLIENT_ID: 'client-id',
  INTERVALS_CLIENT_SECRET: 'client-secret',
  BETTER_AUTH_SECRET: 'a-long-random-test-secret-0123456789abcdef',
  BETTER_AUTH_URL: BASE,
  DATABASE_PATH: ':memory:',
  INTERVALS_WEBHOOK_SECRET: 'hook-secret',
};
const RETIRED_ENV = ['MCP_AUTH_TOKEN', 'INTERVALS_API_KEY', 'TRAINERROAD_CALENDAR_URL', 'WORKOUT_ANALYSIS_ROUTINE_URL', 'WORKOUT_ANALYSIS_ROUTINE_TOKEN'];

describe('Intervals.icu sign-in and MCP OAuth', () => {
  const savedEnv = { ...process.env };
  let app: DomestiqueApp;
  let appFetch: ReturnType<typeof createAppFetch>;

  beforeEach(async () => {
    Object.assign(process.env, ENV);
    for (const key of RETIRED_ENV) delete process.env[key];
    registryConfigs.length = 0;
    vi.clearAllMocks();
    stubFetch();
    app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  const inviteFriend = () => app.web.directory.addInvite(FRIEND.id, 'Friend');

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

  it('lets clients keep the tool list for a few minutes, for that athlete only', async () => {
    await inviteFriend();
    const token = await connectorToken(appFetch, 'friend');

    const res = await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${token}`));

    const body = await res.text();
    const json = JSON.parse(body.startsWith('{') ? body : body.split('\n').find((l) => l.startsWith('data:'))!.slice(5));
    expect(json.result).toMatchObject({ ttlMs: 300_000, cacheScope: 'private' });
  });

  it("doesn't advertise list-changed notifications, which a stateless server never sends", async () => {
    await inviteFriend();
    const token = await connectorToken(appFetch, 'friend');

    const res = await appFetch(MCP_URL, mcpRequest('server/discover', `Bearer ${token}`));

    const body = await res.text();
    const json = JSON.parse(body.startsWith('{') ? body : body.split('\n').find((l) => l.startsWith('data:'))!.slice(5));
    expect(json.result.capabilities.tools).toEqual({ listChanged: false });
  });

  it('refuses sign-in to an athlete who is not invited', async () => {
    const res = await signIn(browser(appFetch), 'stranger');

    const location = new URL(res.headers.get('location')!, BASE);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBe('not_invited');
    expect(await app.web.directory.listMembers()).toEqual([]);
  });

  it('cuts off a connector as soon as the invite is withdrawn', async () => {
    await inviteFriend();
    const token = await connectorToken(appFetch, 'friend');
    await app.web.directory.removeInvite(FRIEND.id);

    const res = await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${token}`));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Access to Domestique has been withdrawn' });
  });

  it('cuts off a connector as soon as the athlete disconnects it, and only that one', async () => {
    await inviteFriend();
    const token = await connectorToken(appFetch, 'friend');
    const other = await connectorToken(appFetch, 'friend');
    const [friend] = await app.web!.directory.listMembers();
    const { azp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { azp: string };
    await app.web!.apps.disconnect(friend.userId, azp);

    const res = await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${token}`));

    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    expect((await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${other}`))).status).toBe(200);
  });

  it('refuses an oversized body on the public auth endpoints, declared or chunked', async () => {
    const url = `${BASE}/api/auth/oauth2/register`;
    const headers = { 'content-type': 'application/json' };
    const big = JSON.stringify({ client_name: 'x'.repeat(AUTH_MAX_BODY_BYTES) });
    expect((await appFetch(url, { method: 'POST', headers, body: big })).status).toBe(413);

    const chunked = new Blob([big]).stream();
    expect((await appFetch(url, { method: 'POST', headers, body: chunked, duplex: 'half' } as RequestInit)).status).toBe(413);
  });

  it("never hands a session's tokens to the browser", async () => {
    const b = browser(appFetch);
    await signIn(b, 'owner');
    const session = await b('/api/auth/get-session');
    expect(((await session.json()) as { user: { name: string } }).user).toBeTruthy();
    expect(session.headers.get('set-auth-jwt')).toBeNull();
    expect((await b('/api/auth/token')).status).toBe(404);
    expect((await b('/api/auth/account-info')).status).toBe(404);
    for (const path of ['get-access-token', 'refresh-token']) {
      const res = await b(`/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: '{"providerId":"intervals"}' });
      expect(res.status).toBe(404);
    }
  });

  it('lets the owner sign in without an invite and serves them with their OAuth token', async () => {
    const token = await connectorToken(appFetch, 'owner');

    const res = await appFetch(MCP_URL, mcpRequest('tools/list', `Bearer ${token}`));

    expect(res.status).toBe(200);
    expect(registryConfigs.at(-1)!.intervals).toEqual({ athleteId: 'i1', accessToken: 'icu-i1' });
    // No environment fallbacks for the owner either.
    expect(registryConfigs.at(-1)!.whoop).toBeNull();
    expect(registryConfigs.at(-1)!.trainerroad).toBeNull();
  });

  describe('/mcp authentication', () => {
    it('challenges ?token= and MCP_AUTH_TOKEN in sign-in mode, even when the variable is still set', async () => {
      process.env.MCP_AUTH_TOKEN = 'legacy-token';
      const query = await appFetch(`${MCP_URL}?token=legacy-token`, mcpRequest('tools/list'));
      expect(query.status).toBe(401);
      expect(query.headers.get('www-authenticate')).toContain('resource_metadata=');
      expect((await appFetch(MCP_URL, mcpRequest('tools/list', 'Bearer legacy-token'))).status).toBe(401);
      expect(registryConfigs).toHaveLength(0);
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

    it("queues the owner's uploaded activities once they've signed in and saved a routine", async () => {
      const upload = [{ athlete_id: 'i1', type: 'ACTIVITY_UPLOADED', activity: { id: 'i100' } }];
      // Not signed in yet: nobody to analyze for.
      expect((await deliver(upload)).status).toBe(200);
      expect(queue.enqueueActivity).not.toHaveBeenCalled();

      await signIn(browser(appFetch), 'owner');
      const [owner] = await app.web.directory.listMembers();
      await app.web.routines.create(owner.userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: 'https://api.anthropic.com/v1/claude_code/routines/r1/fire', token: 'routine-token' });

      const res = await deliver(upload);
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

describe('without INTERVALS_WEBHOOK_SECRET', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    restoreEnv(savedEnv);
  });

  it('answers 404 for the Intervals.icu webhook and runs no analysis queue', async () => {
    Object.assign(process.env, ENV);
    delete process.env.INTERVALS_WEBHOOK_SECRET;
    const app = createApp({ database: createDatabase(':memory:') });
    await app.ready();

    const res = await createAppFetch(app)(`${BASE}/webhooks/intervals`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
    expect(app.routineQueue).toBeNull();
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
