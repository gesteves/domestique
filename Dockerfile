# syntax=docker/dockerfile:1
# Build stage
FROM node:26-alpine AS builder

WORKDIR /app

# Copy package files. .npmrc points the Web Awesome Pro and Font Awesome Pro
# packages at their private registries; the tokens come in as build secrets
# (--secret / fly deploy --build-secret), never as args or layers.
COPY package.json package-lock.json .npmrc ./
COPY scripts/check-registry-tokens.sh scripts/

# Install all dependencies (including dev) exactly as pinned in package-lock.json
RUN --mount=type=secret,id=WEBAWESOME_NPM_TOKEN \
    --mount=type=secret,id=FONTAWESOME_NPM_AUTH_TOKEN \
    WEBAWESOME_NPM_TOKEN="$(cat /run/secrets/WEBAWESOME_NPM_TOKEN 2>/dev/null)" \
    FONTAWESOME_NPM_AUTH_TOKEN="$(cat /run/secrets/FONTAWESOME_NPM_AUTH_TOKEN 2>/dev/null)" \
    sh -c 'scripts/check-registry-tokens.sh && npm ci'

# Copy source files
COPY tsconfig.json tsconfig.scripts.json next.config.ts postcss.config.mjs ./
COPY scripts/build-web-awesome-css.mjs scripts/build-zwift-segments.mjs scripts/upload-source-maps.mjs scripts/
COPY src/ ./src/

# Build the Next.js server (.next/standalone) and the operator scripts (dist/)
# The cache mount keeps Turbopack's cache between image builds, and out of the layer.
RUN --mount=type=cache,target=/app/.next/cache npm run build

# Send this build's source maps to Bugsnag. Skipped without the version and the
# key. APP_VERSION is declared here so that a new one doesn't rebuild the above.
ARG APP_VERSION=""
RUN --mount=type=secret,id=BUGSNAG_API_KEY \
    BUGSNAG_API_KEY="$(cat /run/secrets/BUGSNAG_API_KEY 2>/dev/null)" \
    node scripts/upload-source-maps.mjs

# Test stage
FROM builder AS test

# Copy test files
COPY vitest.config.ts ./
COPY tests/ ./tests/

# Run tests
CMD ["npm", "run", "test"]

# Production stage
FROM node:26-alpine AS production

# Create non-root user for security. su-exec lets the entrypoint drop to it
# after taking ownership of the database volume.
RUN apk add --no-cache su-exec && \
    addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

WORKDIR /app

# Copy package files (no .npmrc: the Pro packages are devDependencies, bundled
# at build time, so this stage needs no registry tokens)
COPY package.json package-lock.json ./

# Install production dependencies only, exactly as pinned in package-lock.json
RUN npm ci --omit=dev && npm cache clean --force

# Copy the standalone Next.js server, its static assets, and the operator
# scripts (npm run whoop:auth, npm run test:clients) from the builder
COPY --from=builder --chown=nodejs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nodejs:nodejs /app/.next/static ./.next/static
COPY --from=builder /app/dist ./dist

# The container starts as root only so the entrypoint can hand the (root-owned)
# database volume to the non-root user; the server itself runs as nodejs. It
# only writes to .next, which the COPY above gives it. Don't `chown -R /app`:
# that copies all of node_modules into a new layer on each deploy (~40 s).
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Expose port. Docker sets HOSTNAME to the container ID, and the standalone
# server binds to HOSTNAME, so listen on all interfaces explicitly.
ENV HOSTNAME=0.0.0.0
# The app handles SIGTERM itself, to finish queued work (src/http/shutdown.ts)
ENV NEXT_MANUAL_SIG_HANDLE=true
# The version errors are reported with, the same as the source maps'
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Start server
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
