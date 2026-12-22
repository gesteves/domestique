import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server.js';
import { contentSecurityPolicy, proxy } from '../../src/proxy.js';

describe('proxy', () => {
  beforeEach(() => {
    vi.stubEnv('INTERVALS_CLIENT_ID', undefined);
    vi.stubEnv('BETTER_AUTH_URL', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  describe('on a host other than BETTER_AUTH_URL', () => {
    const request = (host: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
      new NextRequest('http://internal:3000/login?next=%2Fsettings%2Ftasks%2F1', {
        method: init.method,
        headers: { host, ...init.headers },
      });

    beforeEach(() => {
      vi.stubEnv('INTERVALS_CLIENT_ID', 'client-id');
      vi.stubEnv('BETTER_AUTH_URL', 'https://new.example');
    });

    it('redirects pages to that host, keeping the path and query', () => {
      const res = proxy(request('old.example'));
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('https://new.example/login?next=%2Fsettings%2Ftasks%2F1');
    });

    it('goes by the forwarded host', () => {
      const forwarded = (host: string) => proxy(request('internal:3000', { headers: { 'x-forwarded-host': host } }));
      expect(forwarded('old.example').status).toBe(307);
      expect(forwarded('new.example').status).toBe(200);
    });

    it('serves the canonical host, and leaves form posts alone', () => {
      expect(proxy(request('new.example')).headers.get('location')).toBeNull();
      expect(proxy(request('old.example', { method: 'POST' })).headers.get('location')).toBeNull();
    });

    it('never redirects in single-user mode', () => {
      vi.stubEnv('INTERVALS_CLIENT_ID', undefined);
      expect(proxy(request('old.example')).headers.get('location')).toBeNull();
    });
  });

  it('gives each page request a fresh nonce, in both the request and the response policy', () => {
    const first = proxy(new NextRequest('https://d.example/settings'));
    const second = proxy(new NextRequest('https://d.example/settings'));

    const policy = first.headers.get('content-security-policy')!;
    const nonce = /'nonce-([^']+)'/.exec(policy)![1];
    expect(policy).toBe(contentSecurityPolicy(nonce, false));
    // Next.js reads the nonce for its own scripts from the forwarded request headers.
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
    expect(second.headers.get('content-security-policy')).not.toBe(policy);
  });

  it('lets Web Awesome fetch its data URI icons, and nothing else off this origin', () => {
    expect(contentSecurityPolicy('abc', false).split('; ')).toContain("connect-src 'self' data:");
  });

  it('allows only nonce-bearing scripts and nothing from other origins', () => {
    const policy = contentSecurityPolicy('abc', false);
    expect(policy).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(policy).not.toContain('unsafe-eval');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("form-action 'self'");
    expect(contentSecurityPolicy('abc', true)).toContain("'unsafe-eval'");
  });
});
