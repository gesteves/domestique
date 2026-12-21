import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server.js';
import { contentSecurityPolicy, proxy } from '../../src/proxy.js';

describe('proxy', () => {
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
