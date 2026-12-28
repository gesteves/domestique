import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { z } from 'zod';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { createApp } from '../src/http/app.js';
import { claudeViewDomain, viewUri } from '../src/tools/views.js';
import { createDatabase } from '../src/db/index.js';
import { createAppFetch } from './helpers/app-fetch.js';
import { stubFetch } from './helpers/browser.js';
import { connectorToken } from './helpers/connector.js';
import { restoreEnv } from './helpers/env.js';

const ENV = {
  INTERVALS_ATHLETE_ID: 'i1',
  INTERVALS_CLIENT_ID: 'client-id',
  INTERVALS_CLIENT_SECRET: 'client-secret',
  BETTER_AUTH_SECRET: 'a-long-random-test-secret-0123456789abcdef',
  BETTER_AUTH_URL: 'http://localhost:3000',
  DATABASE_PATH: ':memory:',
  MCP_ALLOWED_ORIGINS: 'claude.example',
};
const UNSET = ['WHOOP_CLIENT_ID', 'INTERVALS_WEBHOOK_SECRET', 'MCP_AUTH_TOKEN', 'INTERVALS_API_KEY'];

/** The owner's MCP access token, from the connector flow in beforeAll. */
let accessToken = '';

// Mock the tool registry: register one trivial tool on the real McpServer so
// the real SDK handler can be exercised end to end.
vi.mock('../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function () {
    return {
      getWhoopClient: vi.fn(() => null),
      getIntervalsClient: vi.fn(() => ({})),
      getInstructions: () => 'Test instructions',
      registerTools: vi.fn((server: any) => {
        server.registerTool(
          'echo',
          {
            title: 'Echo',
            description: 'Echoes its input',
            inputSchema: z.object({ text: z.string() }),
            outputSchema: z.object({ echoed: z.string() }),
          },
          async ({ text }: { text: string }) => {
            const structuredContent = { echoed: text };
            return {
              content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
              structuredContent,
            };
          }
        );
      }),
    };
  }),
}));

const MODERN_VERSION = '2026-07-28';
const LEGACY_VERSION = '2025-11-25';

/** Headers + body for a 2026-07-28 (stateless, per-request `_meta`) request. */
function modernRequest(
  method: string,
  params: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {}
): RequestInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${accessToken}`,
    'MCP-Protocol-Version': MODERN_VERSION,
    'Mcp-Method': method,
    ...extraHeaders,
  };
  if (typeof params.name === 'string' && !('Mcp-Name' in extraHeaders)) {
    headers['Mcp-Name'] = params.name;
  }
  return {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: MODERN_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 'test-client', version: '1.0.0' },
        },
      },
    }),
  };
}

/** Parse a JSON or single-message SSE response body into the JSON-RPC message. */
async function readJsonRpc(response: Response): Promise<any> {
  const text = await response.text();
  if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .pop();
    return JSON.parse(data ?? 'null');
  }
  return JSON.parse(text);
}

describe('Server', () => {
  const savedEnv = { ...process.env };
  let appFetch: ReturnType<typeof createAppFetch>;
  const baseUrl = 'http://localhost:3000';

  beforeAll(async () => {
    Object.assign(process.env, ENV);
    for (const key of UNSET) delete process.env[key];
    stubFetch();
    const app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
    accessToken = await connectorToken(appFetch, 'owner');
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  describe('Health endpoint', () => {
    it('should return healthy status', async () => {
      const response = await appFetch(`${baseUrl}/health`);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.status).toBe('healthy');
      expect(body.timestamp).toBeDefined();
    });

    it('should not require authentication', async () => {
      const response = await appFetch(`${baseUrl}/health`);
      expect(response.status).toBe(200);
    });
  });

  describe('MCP endpoint (2026-07-28)', () => {
    it('answers server/discover with supported versions', async () => {
      const response = await appFetch(`${baseUrl}/mcp`, modernRequest('server/discover'));
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      expect(body.result.resultType).toBe('complete');
      expect(body.result.supportedVersions).toContain(MODERN_VERSION);
      expect(body.result.instructions).toBe('Test instructions');
      expect(body.result).toMatchObject({ ttlMs: 300_000, cacheScope: 'private' });
    });

    it('lists tools with cache hints and no session header', async () => {
      const response = await appFetch(`${baseUrl}/mcp`, modernRequest('tools/list'));
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      expect(response.headers.get('mcp-session-id')).toBeNull();
      expect(body.result.resultType).toBe('complete');
      expect(body.result.tools.map((t: any) => t.name)).toEqual(['echo']);
      expect(body.result.tools[0].outputSchema).toBeDefined();
      expect(typeof body.result.ttlMs).toBe('number');
      expect(['public', 'private']).toContain(body.result.cacheScope);
    });

    it('lists the MCP Apps views as ui:// resources', async () => {
      const response = await appFetch(`${baseUrl}/mcp`, modernRequest('resources/list'));
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      expect(body.result.resources.map((r: any) => r.uri)).toEqual([
        viewUri('workout'),
        viewUri('training-load'),
        viewUri('curve'),
        viewUri('today'),
        viewUri('weather'),
        viewUri('zwift-routes'),
        viewUri('planned-workout'),
      ]);
    });

    it('serves a view with the sandbox domain for BETTER_AUTH_URL', async () => {
      const uri = viewUri('workout');
      const response = await appFetch(`${baseUrl}/mcp`, modernRequest('resources/read', { uri }, { 'Mcp-Name': uri }));
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      const [content] = body.result.contents;
      expect(content.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(content._meta.ui).toEqual({ prefersBorder: false, csp: { resourceDomains: ['https://cdn.zwift.com'] }, domain: claudeViewDomain('http://localhost:3000/mcp') });
      expect(content.text).toMatch(/^<!doctype html>/i);
    });

    it('serves the current view at an older address, or one without a version', async () => {
      const read = async (uri: string) => readJsonRpc(await appFetch(`${baseUrl}/mcp`, modernRequest('resources/read', { uri }, { 'Mcp-Name': uri })));
      const current = (await read(viewUri('workout'))).result.contents[0];
      for (const uri of ['ui://domestique/workout.00000000.html', 'ui://domestique/workout.html']) {
        expect((await read(uri)).result.contents[0]).toEqual({ ...current, uri });
      }
      expect((await read('ui://domestique/nope.html')).error.message).toContain('not found');
    });

    it('calls a tool and returns structuredContent', async () => {
      const response = await appFetch(
        `${baseUrl}/mcp`,
        modernRequest('tools/call', { name: 'echo', arguments: { text: 'hi' } })
      );
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      expect(body.result.resultType).toBe('complete');
      expect(body.result.structuredContent).toEqual({ echoed: 'hi' });
    });

    it('rejects a header/body mismatch with HeaderMismatch (-32020)', async () => {
      const response = await appFetch(
        `${baseUrl}/mcp`,
        modernRequest('tools/list', {}, { 'Mcp-Method': 'prompts/list' })
      );
      const body = await readJsonRpc(response);

      expect(response.status).toBe(400);
      expect(body.error.code).toBe(-32020);
    });
  });

  describe('MCP endpoint (legacy 2025-11-25 clients)', () => {
    const legacyHeaders = () => ({
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${accessToken}`,
    });

    it('serves initialize statelessly, without minting a session', async () => {
      const response = await appFetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: legacyHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: LEGACY_VERSION,
            capabilities: {},
            clientInfo: { name: 'legacy-client', version: '1.0.0' },
          },
        }),
      });
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      expect(response.headers.get('mcp-session-id')).toBeNull();
      expect(body.result.protocolVersion).toBe(LEGACY_VERSION);
      expect(body.result.serverInfo.name).toBe('domestique');
    });

    it('ignores a stale session ID instead of returning 404', async () => {
      const response = await appFetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          ...legacyHeaders(),
          'mcp-protocol-version': LEGACY_VERSION,
          'mcp-session-id': 'stale-session-id-from-before-deployment',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      const body = await readJsonRpc(response);

      expect(response.status).toBe(200);
      expect(body.result.tools.map((t: any) => t.name)).toEqual(['echo']);
    });

    it('returns 405 for GET (no standalone SSE stream)', async () => {
      const response = await appFetch(`${baseUrl}/mcp`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream', Authorization: `Bearer ${accessToken}` },
      });

      expect(response.status).toBe(405);
    });
  });

  describe('MCP endpoint Origin validation', () => {
    it.each([
      ['http://localhost:6274'],
      ['https://claude.example'],
    ])('allows Origin %s', async (origin) => {
      const response = await appFetch(
        `${baseUrl}/mcp`,
        modernRequest('server/discover', {}, { Origin: origin })
      );
      expect(response.status).toBe(200);
    });

    it('rejects an unlisted Origin with 403', async () => {
      const response = await appFetch(
        `${baseUrl}/mcp`,
        modernRequest('server/discover', {}, { Origin: 'https://evil.example' })
      );
      expect(response.status).toBe(403);
    });
  });

  describe('Endpoints not served in sign-in mode', () => {
    it.each([
      ['PUT', '/api/location'],
      ['POST', '/api/activities/descriptions'],
      ['POST', '/admin/notify-tools-changed'],
      // The Whoop OAuth page for whoop:auth, served only in single-user mode.
      ['GET', '/callback'],
    ])('%s %s returns 404', async (method, path) => {
      const response = await appFetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
      });

      expect(response.status).toBe(404);
    });

    it('does not mount POST /webhooks/whoop when Whoop is not configured', async () => {
      const response = await appFetch(`${baseUrl}/webhooks/whoop`, { method: 'POST', body: '{}' });
      expect(response.status).toBe(404);
    });
  });
});
