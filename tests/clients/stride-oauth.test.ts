import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import {
  buildStrideAuthorizationUrl,
  exchangeStrideCode,
  fetchStrideAthleteId,
  generatePkce,
  pkceChallenge,
  STRIDE_SCOPES,
} from '../../src/clients/stride-oauth.js';

describe('Stride OAuth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('makes an S256 PKCE pair', () => {
    const { verifier, challenge } = generatePkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(pkceChallenge(verifier)).toBe(challenge);
  });

  it('builds the consent URL with PKCE, the scopes and the API as resource', () => {
    const url = new URL(buildStrideAuthorizationUrl('cid', 'https://example.com/cb', 'st', 'ch'));

    expect(url.origin + url.pathname).toBe('https://api.stride.is/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid',
      redirect_uri: 'https://example.com/cb',
      response_type: 'code',
      scope: STRIDE_SCOPES,
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      resource: 'https://api.stride.is/v1',
    });
  });

  it('asks only for what Domestique uses', () => {
    expect(STRIDE_SCOPES.split(' ').sort()).toEqual(
      ['activities.read', 'activities.write', 'athlete.read', 'calendar.read', 'metrics.read', 'metrics.write', 'workouts.read'].sort()
    );
  });

  it('exchanges a code with the verifier and HTTP Basic client authentication', async () => {
    const fetchMock = vi.fn(async () => Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }));
    vi.stubGlobal('fetch', fetchMock);
    const before = Date.now();

    const tokens = await exchangeStrideCode({ code: 'c', codeVerifier: 'v', clientId: 'cid', clientSecret: 's', redirectUri: 'https://example.com/cb' });

    expect(tokens).toMatchObject({ accessToken: 'a', refreshToken: 'r' });
    expect(tokens.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.stride.is/oauth/token');
    expect(new Headers(init.headers).get('authorization')).toBe(`Basic ${Buffer.from('cid:s').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      grant_type: 'authorization_code',
      code: 'c',
      redirect_uri: 'https://example.com/cb',
      code_verifier: 'v',
      resource: 'https://api.stride.is/v1',
    });
  });

  it('refuses a token response without a refresh token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ access_token: 'a', expires_in: 3600 })));

    await expect(
      exchangeStrideCode({ code: 'c', codeVerifier: 'v', clientId: 'cid', clientSecret: 's', redirectUri: 'https://example.com/cb' })
    ).rejects.toThrow('no access or refresh token');
  });

  it("reads the athlete's ID", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'usr_1' })));
    expect(await fetchStrideAthleteId('a')).toBe('usr_1');

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
    await expect(fetchStrideAthleteId('a')).rejects.toThrow('no id');
  });
});
