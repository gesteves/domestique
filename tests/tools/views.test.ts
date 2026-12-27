import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { ToolRegistry } from '../../src/tools/index.js';
import { VIEWS, claudeViewDomain, publicMcpUrl, registerViewResources, viewUri } from '../../src/tools/views.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

vi.mock('../../src/clients/intervals.js', () => ({
  IntervalsClient: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

/** Every tool's registration config, by name, from a stand-in server. */
function registeredTools() {
  const configs = new Map<string, { _meta?: Record<string, any> }>();
  const server = {
    registerTool: vi.fn((name: string, config: { _meta?: Record<string, any> }) => {
      configs.set(name, config);
    }),
  };
  const registry = new ToolRegistry({ intervals: { accessToken: 'k', athleteId: 'i1' }, googleWeather: { apiKey: 'k' } });
  registry.registerTools(server as unknown as Parameters<typeof registry.registerTools>[0]);
  return configs;
}

describe('view tools', () => {
  const expected: Record<string, string> = {
    get_todays_summary: viewUri('today'),
    get_workout_details: viewUri('workout'),
    get_training_load_trends: viewUri('training-load'),
    get_power_curve: viewUri('curve'),
    get_pace_curve: viewUri('curve'),
    get_hr_curve: viewUri('curve'),
    get_weather_forecast: viewUri('weather'),
    search_zwift_routes: viewUri('zwift-routes'),
    create_workout: viewUri('planned-workout'),
    update_workout: viewUri('planned-workout'),
  };

  it('name their view in _meta.ui.resourceUri, and in the legacy key', () => {
    const tools = registeredTools();
    for (const [name, uri] of Object.entries(expected)) {
      expect(tools.get(name)?._meta?.ui?.resourceUri, name).toBe(uri);
      expect(tools.get(name)?._meta?.['ui/resourceUri'], name).toBe(uri);
    }
  });

  it('leave every other tool without UI metadata', () => {
    const others = [...registeredTools()].filter(([name]) => !(name in expected));
    expect(others.length).toBeGreaterThan(10);
    for (const [name, config] of others) {
      expect(config._meta?.ui, name).toBeUndefined();
    }
  });
});

describe('viewUri', () => {
  it('changes with the built HTML, so hosts drop the copy they kept', () => {
    const read = vi.mocked(readFileSync);
    read.mockReturnValueOnce('<p>one</p>').mockReturnValueOnce('<p>two</p>').mockReturnValueOnce('<p>one</p>');
    const [one, two, again] = [viewUri('workout'), viewUri('workout'), viewUri('workout')];
    expect(one).toMatch(/^ui:\/\/domestique\/workout\.[0-9a-f]{8}\.html$/);
    expect(two).not.toBe(one);
    expect(again).toBe(one);
  });

  it('has no version when the view is not built', () => {
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw new Error('ENOENT');
    });
    expect(viewUri('workout')).toBe('ui://domestique/workout.html');
  });
});

describe('view resources', () => {
  function registeredResources(serverUrl?: string, mapboxToken?: string) {
    const resources: Array<{ name: string; uri: string; config: any; read: () => Promise<any> }> = [];
    const server = {
      registerResource: vi.fn((name: string, uri: unknown, config: any, read: () => Promise<any>) => {
        // The template for other versions is covered over HTTP, in tests/server.test.ts.
        if (typeof uri === 'string') resources.push({ name, uri, config, read });
      }),
    };
    registerViewResources(server as never, { serverUrl, mapboxToken });
    return resources;
  }

  it('registers one ui:// resource per view', () => {
    expect(registeredResources().map((r) => r.uri)).toEqual(Object.keys(VIEWS).map((name) => viewUri(name as never)));
  });

  it('serves HTML as an MCP App, borderless, with only map images from outside and the Claude sandbox domain', async () => {
    const url = 'https://domestique.example/mcp';
    for (const resource of registeredResources(url)) {
      const { contents } = await resource.read();
      expect(contents).toHaveLength(1);
      expect(contents[0]).toMatchObject({
        uri: resource.uri,
        mimeType: RESOURCE_MIME_TYPE,
        _meta: { ui: { prefersBorder: false, csp: [viewUri('workout'), viewUri('zwift-routes')].includes(resource.uri) ? { resourceDomains: ['https://cdn.zwift.com'] } : {}, domain: claudeViewDomain(url) } },
      });
      expect(contents[0].text).toMatch(/^<!doctype html>/i);
    }
  });

  it('gives the workout view alone the Mapbox token and origin', async () => {
    for (const resource of registeredResources(undefined, 'pk.test-token')) {
      const { contents } = await resource.read();
      const workout = resource.uri === viewUri('workout');
      expect(contents[0]._meta.ui.csp, resource.uri).toEqual(
        workout ? { resourceDomains: ['https://cdn.zwift.com', 'https://api.mapbox.com'] } : resource.uri === viewUri('zwift-routes') ? { resourceDomains: ['https://cdn.zwift.com'] } : {}
      );
      expect(resource.config._meta.ui.csp, resource.uri).toEqual(contents[0]._meta.ui.csp);
      expect(contents[0].text.includes('<meta name="mapbox-token" content="pk.test-token">'), resource.uri).toBe(workout);
    }
  });

  it('asks for the clipboard in the planned workout view alone', async () => {
    for (const resource of registeredResources()) {
      const { contents } = await resource.read();
      expect(contents[0]._meta.ui.permissions, resource.uri).toEqual(resource.uri === viewUri('planned-workout') ? { clipboardWrite: {} } : undefined);
    }
  });

  it('leaves the domain to the host when the server URL is unknown', async () => {
    const [resource] = registeredResources();
    const { contents } = await resource.read();
    expect(contents[0]._meta.ui).not.toHaveProperty('domain');
  });
});

describe('claudeViewDomain', () => {
  it('is the first 32 hex characters of the URL’s SHA-256, under claudemcpcontent.com', () => {
    const url = 'https://domestique.example/mcp';
    const hash = createHash('sha256').update(url).digest('hex');
    expect(claudeViewDomain(url)).toBe(`${hash.slice(0, 32)}.claudemcpcontent.com`);
  });
});

describe('publicMcpUrl', () => {
  it('is the request URL without its query', () => {
    expect(publicMcpUrl(new Request('http://localhost:3000/mcp?token=secret'))).toBe('http://localhost:3000/mcp');
  });

  it('follows the proxy’s forwarded scheme and host', () => {
    const request = new Request('http://10.0.0.5:3000/mcp', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'domestique.example' },
    });
    expect(publicMcpUrl(request)).toBe('https://domestique.example/mcp');
  });
});
