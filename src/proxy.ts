import { NextResponse, type NextRequest } from 'next/server.js';

/**
 * The Content-Security-Policy of the web pages, with a fresh nonce per
 * request. Next.js reads the policy from the request headers and puts the
 * nonce on its own scripts, so only those run: an injected script has no
 * nonce. Everything the pages load is self-hosted (Web Awesome and its
 * icons are bundled, the font comes from next/font), so nothing else is
 * allowed. Styles stay inline-friendly: Web Awesome and React set style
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
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Gives each page request its nonce and policy. */
export function proxy(request: NextRequest): NextResponse {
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
