import type { NextConfig } from 'next';

/**
 * Headers for every response. The pages hold the OAuth consent and the
 * athlete's settings, so nothing may frame them (clickjacking); HTTPS is
 * pinned once a browser has seen it, subdomains included. The pages also get
 * a full, nonce-based Content-Security-Policy from src/proxy.ts.
 */
const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
  poweredByHeader: false,
  // Self-contained server in .next/standalone, run by the production image.
  output: 'standalone',
  // The Anthropic system prompts (src/utils/load-prompt.ts) and the database
  // migrations (src/db/index.ts) are read from disk at runtime, so the file
  // tracer can't see them.
  outputFileTracingIncludes: {
    '/**': ['./src/prompts/**/*', './src/db/migrations/**/*', './src/views/dist/**/*'],
  },
  // @bugsnag/js is loaded with createRequire at runtime (src/utils/logger.ts);
  // libsql loads a native binary per platform. Keep both out of the bundle.
  serverExternalPackages: ['@bugsnag/js', '@libsql/client', 'libsql'],
  // Don't let Next.js write AGENTS.md: agent instructions live in CLAUDE.md,
  // and dependency upgrades come from Dependabot.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
