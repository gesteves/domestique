import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server in .next/standalone, run by the production image.
  output: 'standalone',
  // The Anthropic system prompts are read from disk at runtime
  // (src/utils/load-prompt.ts), so the file tracer can't see them.
  outputFileTracingIncludes: {
    '/**': ['./src/prompts/**/*'],
  },
  // Loaded with createRequire at runtime (src/utils/logger.ts); keep it out of the bundle.
  serverExternalPackages: ['@bugsnag/js'],
  // Don't let Next.js write AGENTS.md: agent instructions live in CLAUDE.md,
  // and dependency upgrades come from Dependabot.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
