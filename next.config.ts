import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server in .next/standalone, run by the production image.
  output: 'standalone',
  // The Anthropic system prompts (src/utils/load-prompt.ts) and the database
  // migrations (src/db/index.ts) are read from disk at runtime, so the file
  // tracer can't see them.
  outputFileTracingIncludes: {
    '/**': ['./src/prompts/**/*', './src/db/migrations/**/*'],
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
