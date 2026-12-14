import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'crypto';
import { FakeRedis } from '../webhooks/fake-redis.js';

// Single-user mode: no INTERVALS_CLIENT_ID. The owner alone, set up from the
// environment, with the real config module.

const WHOOP_SECRET = 'whoop-secret';
const WHOOP_USER_ID = 42;
const redis = new FakeRedis();
const fakeWhoop = {
  getUserId: vi.fn(async () => WHOOP_USER_ID),
  getWorkoutById: vi.fn(async () => ({ status: 'not_found' })),
};

vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function () {
    return {
      getStrideClient: () => null,
      getWhoopClient: () => fakeWhoop,
      getIntervalsClient: () => ({ getActivities: vi.fn(async () => []) }),
      registerTools: vi.fn(),
    };
  }),
}));

import { createApp } from '../../src/http/app.js';
import { claudeViewDomain } from '../../src/tools/views.js';
import { createAppFetch } from '../helpers/app-fetch.js';
import { ToolRegistry } from '../../src/tools/index.js';
import { PENDING_KEY } from '../../src/webhooks/routine-queue.js';
import { WHOOP_SYNC_KEY_PREFIX } from '../../src/webhooks/whoop-sync-queue.js';

const BASE = 'http://localhost';
const TOKEN = 'single-user-token';

const SINGLE_USER_ENV: Record<string, string> = {
  INTERVALS_ATHLETE_ID: 'i12345',
  MCP_AUTH_TOKEN: TOKEN,
  INTERVALS_API_KEY: 'api-key',
  TRAINERROAD_CALENDAR_URL: 'https://www.trainerroad.com/calendar/ical/x',
  GARMIN_PERSONAL_API_KEY: 'garmin-key',
  STRIDE_API_TOKEN: 'stride_pat_owner',
  // Sign-in mode's Stride app: single-user mode never reads it.
  STRIDE_CLIENT_ID: 'stride-client',
  STRIDE_CLIENT_SECRET: 'stride-secret',
  WORKOUT_ANALYSIS_ROUTINE_URL: 'https://api.anthropic.com/v1/claude_code/routines/x/fire',
  WORKOUT_ANALYSIS_ROUTINE_TOKEN: 'routine-token',
  WHOOP_CLIENT_ID: 'whoop-client',
  WHOOP_CLIENT_SECRET: WHOOP_SECRET,
  REDIS_URL: 'redis://localhost:6379',
};

/** A JSON-RPC ping to /mcp, with the token as a bearer or in the query. */
function ping(auth: { bearer?: string; query?: string } = {}) {
  return [
    `${BASE}/mcp${auth.query ? `?token=${auth.query}` : ''}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
    },
  ] as const;
}

describe('single-user mode', () => {
  const originalEnv = process.env;
  let app: ReturnType<typeof createApp>;
  let appFetch: ReturnType<typeof createAppFetch>;

  beforeEach(() => {
    vi.clearAllMocks();
    redis.strings.clear();
    redis.zsets.clear();
    process.env = { ...originalEnv };
    for (const key of ['INTERVALS_CLIENT_ID', 'INTERVALS_CLIENT_SECRET', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'DATABASE_PATH', 'INTERVALS_WEBHOOK_SECRET']) {
      delete process.env[key];
    }
    Object.assign(process.env, SINGLE_USER_ENV);
    app = createApp();
    appFetch = createAppFetch(app);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('has no web app', () => {
    expect(app.web).toBeNull();
  });

  describe('/mcp', () => {
    it('accepts MCP_AUTH_TOKEN as a bearer token', async () => {
      const response = await appFetch(...ping({ bearer: TOKEN }));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('"result":{}');
    });

    it('accepts MCP_AUTH_TOKEN in the query, for connectors that only take a URL', async () => {
      const response = await appFetch(...ping({ query: TOKEN }));
      expect(response.status).toBe(200);
    });

    it('serves the MCP Apps views, with the sandbox domain for the request URL', async () => {
      const uri = 'ui://domestique/today.html';
      const [url, init] = ping({ bearer: TOKEN });
      const response = await appFetch(url, {
        ...init,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri } }),
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      const message = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data:'))!.slice(5));
      const [content] = message.result.contents;
      expect(content.uri).toBe(uri);
      expect(content._meta.ui.domain).toBe(claudeViewDomain('http://localhost/mcp'));
    });

    it('answers 401 without a token and 403 with a wrong one', async () => {
      expect((await appFetch(...ping())).status).toBe(401);
      expect((await appFetch(...ping({ bearer: 'wrong' }))).status).toBe(403);
      expect((await appFetch(...ping({ query: 'wrong' }))).status).toBe(403);
    });

    it("builds the owner's tools from the environment", async () => {
      await appFetch(...ping({ bearer: TOKEN }));

      expect(vi.mocked(ToolRegistry)).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          intervals: { athleteId: 'i12345', apiKey: 'api-key' },
          // The owner's Whoop tokens live under the original, unscoped keys.
          whoop: { clientId: 'whoop-client', clientSecret: WHOOP_SECRET },
          trainerroad: { calendarUrl: 'https://www.trainerroad.com/calendar/ical/x' },
          // The owner's Garmin token lives under the original, unscoped key.
          garmin: { apiKey: 'garmin-key' },
          // A personal access token, never the OAuth app.
          stride: { accessToken: 'stride_pat_owner' },
        })
      );
      // No database, so no routine or settings tools.
      expect(vi.mocked(ToolRegistry).mock.calls[0][0]).not.toHaveProperty('settings');
    });
  });

  describe('sign-in routes', () => {
    it.each([
      '/api/auth/get-session',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
      '/api/connect/whoop/start',
      '/api/connect/whoop/callback',
      '/api/connect/stride/start',
      '/api/connect/stride/callback',
    ])('%s is not found', async (path) => {
      expect((await appFetch(`${BASE}${path}`)).status).toBe(404);
    });

    it('does not mount the Intervals.icu webhook, even with its secret set', async () => {
      process.env.INTERVALS_WEBHOOK_SECRET = 'hook-secret';
      const fetchWithSecret = createAppFetch(createApp());
      const response = await fetchWithSecret(`${BASE}/webhooks/intervals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: 'hook-secret', events: [] }),
      });
      expect(response.status).toBe(404);
    });
  });

  describe('Whoop webhook', () => {
    function signedWorkoutUpdate(userId = WHOOP_USER_ID) {
      const body = JSON.stringify({ user_id: userId, id: 'w-1', type: 'workout.updated', trace_id: 't-1' });
      const ts = String(Date.now());
      const signature = createHmac('sha256', WHOOP_SECRET).update(ts).update(body).digest('base64');
      return {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-WHOOP-Signature': signature,
          'X-WHOOP-Signature-Timestamp': ts,
        },
        body,
      };
    }

    it("queues the owner's workout for the sync and the analysis", async () => {
      const response = await appFetch(`${BASE}/webhooks/whoop`, signedWorkoutUpdate());

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      // The owner is recognized by the Whoop account npm run whoop:auth linked.
      expect(fakeWhoop.getUserId).toHaveBeenCalled();
      // The kicked analysis sweep looks the workout up, finds it gone, and
      // drops the entry.
      await vi.waitFor(async () => {
        expect(fakeWhoop.getWorkoutById).toHaveBeenCalledWith('w-1');
        expect(await redis.zScore(PENDING_KEY, 'w-1')).toBeNull();
      });
      // The sync queue has it too. This fake Intervals.icu client can't serve
      // the sync, so the entry waits for a retry.
      await vi.waitFor(async () => {
        expect(await redis.zScore(`${WHOOP_SYNC_KEY_PREFIX}:pending`, 'owner|workout.updated|w-1')).toBeGreaterThan(Date.now());
      });
    });

    it("acknowledges and ignores another Whoop user's events", async () => {
      const response = await appFetch(`${BASE}/webhooks/whoop`, signedWorkoutUpdate(99));

      expect(response.status).toBe(200);
      expect(await redis.zScore(PENDING_KEY, 'w-1')).toBeNull();
      expect(await redis.zScore(`${WHOOP_SYNC_KEY_PREFIX}:pending`, 'owner|workout.updated|w-1')).toBeNull();
    });

    it('does not queue the analysis without the routine', async () => {
      delete process.env.WORKOUT_ANALYSIS_ROUTINE_URL;
      const noRoutine = createApp();
      expect(noRoutine.routineQueue).toBeNull();
      expect(noRoutine.whoopSyncQueue).not.toBeNull();
    });
  });

  describe('OAuth callback page for npm run whoop:auth', () => {
    it('displays the authorization code without authentication', async () => {
      const response = await appFetch(`${BASE}/callback?code=test-auth-code`);
      const body = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(body).toContain('Authorization Successful');
      expect(body).toContain('test-auth-code');
      expect(body).toContain('Next steps');
      // The page shows a live code, so it loads nothing from elsewhere.
      expect(body).not.toMatch(/<script[^>]+src=/);
      expect(body).toContain('.hover\\:bg-blue-700:hover');
    });

    it('displays an OAuth error', async () => {
      const response = await appFetch(`${BASE}/callback?error=access_denied&error_description=User+denied+access`);
      const body = await response.text();

      expect(body).toContain('Authorization Failed');
      expect(body).toContain('User denied access');
    });

    it('explains itself when there is no code or error', async () => {
      const body = await (await appFetch(`${BASE}/callback`)).text();
      expect(body).toContain('No Authorization Code');
      expect(body).toContain('npm run whoop:auth');
    });

    it('HTML-escapes the error description (no reflected XSS)', async () => {
      const payload = encodeURIComponent('<script>alert(1)</script>');
      const body = await (await appFetch(`${BASE}/callback?error=x&error_description=${payload}`)).text();

      expect(body).not.toContain('<script>alert(1)</script>');
      expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    it('HTML-escapes the code so it cannot break out of the input attribute', async () => {
      const payload = encodeURIComponent('"><img src=x onerror=alert(1)>');
      const body = await (await appFetch(`${BASE}/callback?code=${payload}`)).text();

      expect(body).not.toContain('"><img');
      expect(body).toContain('value="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
    });

    it('handles a repeated query parameter without crashing', async () => {
      const response = await appFetch(`${BASE}/callback?code=a&code=b`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('value="a"');
    });
  });
});
