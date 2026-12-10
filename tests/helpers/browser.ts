import { vi } from 'vitest';
import type { createAppFetch } from './app-fetch.js';

export const TEST_BASE_URL = 'http://localhost:3000';

/** Intervals.icu athletes the stubbed token endpoint signs in, by code. */
export const ATHLETES: Record<string, { id: string; name: string }> = {
  owner: { id: 'i1', name: 'Owner Athlete' },
  friend: { id: 'i2', name: 'Friend Athlete' },
  stranger: { id: 'i3', name: 'Stranger' },
};

/**
 * Stub global fetch: Intervals.icu's token endpoint signs in the athlete the
 * code names; `extra` can answer other URLs; anything else goes to the real
 * fetch.
 */
export function stubFetch(extra?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const realFetch = globalThis.fetch;
  const stub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://intervals.icu/api/oauth/token')) {
      const code = new URLSearchParams(String(init?.body ?? '')).get('code') ?? '';
      const athlete = ATHLETES[code];
      if (!athlete) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ token_type: 'Bearer', access_token: `icu-${athlete.id}`, scope: 'ACTIVITY:WRITE', athlete });
    }
    const answer = await extra?.(url, init);
    return answer ?? realFetch(input, init);
  });
  vi.stubGlobal('fetch', stub);
  return stub;
}

/** A browser: one cookie jar, no automatic redirects. */
export function browser(appFetch: ReturnType<typeof createAppFetch>) {
  const jar = new Map<string, string>();
  const request = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', TEST_BASE_URL);
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await appFetch(new URL(path, TEST_BASE_URL).toString(), { ...init, headers, redirect: 'manual' });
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
  return Object.assign(request, { cookies: jar });
}

export type Browser = ReturnType<typeof browser>;

/** Sign in with Intervals.icu as the athlete the code names: returns the callback response. */
export async function signIn(b: Browser, code: string, callbackURL = '/settings') {
  const res = await b('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'intervals', callbackURL, errorCallbackURL: '/login' }),
  });
  const { url } = (await res.json()) as { url: string };
  const state = new URL(url).searchParams.get('state');
  return b(`/api/auth/callback/intervals?code=${code}&state=${state}`);
}
