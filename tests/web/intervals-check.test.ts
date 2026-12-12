import { describe, it, expect, afterEach, vi } from 'vitest';
import { checkIntervals, readIntervalsProfile } from '../../src/web/intervals-check.js';

const directory = (token: string | null | Error) => ({
  intervalsAccessToken: vi.fn(async () => {
    if (token instanceof Error) throw token;
    return token;
  }),
});

describe('checkIntervals', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the athlete's profile with their token", async () => {
    const fetchStub = vi.fn(async () => Response.json({ athlete: { id: 'i2', timezone: 'America/Denver' } }));
    vi.stubGlobal('fetch', fetchStub);

    expect(await checkIntervals(directory('tok'), 'i2')).toBe('ok');
    const [url, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/athlete/i2/profile');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok');
  });

  it("gives the athlete's timezone with the check, for quiet hours", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ athlete: { id: 'i2', timezone: 'America/Denver' } })));
    expect(await readIntervalsProfile(directory('tok'), 'i2')).toEqual({ check: 'ok', timezone: 'America/Denver' });
    expect(await readIntervalsProfile(directory(null), 'i2')).toEqual({ check: 'revoked', timezone: null });
  });

  it.each([401, 403])('reports revoked access on a %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status })));
    expect(await checkIntervals(directory('tok'), 'i2')).toBe('revoked');
  });

  it('reports revoked access without a usable token', async () => {
    expect(await checkIntervals(directory(null), 'i2')).toBe('revoked');
    expect(await checkIntervals(directory(new Error('refresh failed')), 'i2')).toBe('revoked');
  });

  it('reports Intervals.icu unreachable on other failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    expect(await checkIntervals(directory('tok'), 'i2')).toBe('unreachable');
  });
});
