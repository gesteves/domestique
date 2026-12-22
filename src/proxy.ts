import { NextResponse, type NextRequest } from 'next/server.js';

/**
 * The Content-Security-Policy of the web pages, with a fresh nonce per
 * request. Next.js reads the policy from the request headers and puts the
 * nonce on its own scripts, so only those run: an injected script has no
 * nonce. Everything the pages load is self-hosted (Web Awesome and its
 * icons are bundled, the font comes from next/font), so nothing else is
 * allowed. Web Awesome's icons are data URIs that it loads with `fetch`, so
 * `connect-src` needs `data:`. Styles stay inline-friendly: Web Awesome and React set style
 * attributes, and a nonce would make browsers ignore `'unsafe-inline'`.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV === 'development'): string {
  return [
    "default-src 'self'",
    // React's dev build evaluates strings for its error overlay.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Where a page requested on another host of this server (a previous domain,
 * `{app}.fly.dev`) lives on the `BETTER_AUTH_URL` host, or null when it's
 * already there. Sign-in only works on that host: the session cookie and the
 * OAuth redirect belong to it. Single-user mode has no canonical host.
 */
export function canonicalPageUrl(request: NextRequest): URL | null {
  const { INTERVALS_CLIENT_ID, BETTER_AUTH_URL } = process.env;
  if (!INTERVALS_CLIENT_ID || !BETTER_AUTH_URL) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const canonical = new URL(BETTER_AUTH_URL);
  // Behind a proxy (Fly), the forwarded header carries the host the client used.
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host');
  if (!host || host.toLowerCase() === canonical.host) return null;
  return new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, canonical.origin);
}

/** Sends page requests to the canonical host, and gives each one its nonce and policy. */
export function proxy(request: NextRequest): NextResponse {
  // Temporary, so browsers don't remember it if the domain changes again.
  const canonical = canonicalPageUrl(request);
  if (canonical) return NextResponse.redirect(canonical, 307);

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const policy = contentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

// Only the pages: route handlers (the MCP endpoint, webhooks, OAuth, and
// the Whoop callback page with its own inline script) keep the
// frame-ancestors policy from next.config.ts. Prefetches skip the proxy, as
// Next.js recommends, since their responses aren't rendered as documents.
export const config = {
  matcher: [
    {
      source: '/((?:admin|consent|login|privacy|settings)(?:/.*)?)?',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
