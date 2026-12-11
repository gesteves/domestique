# Build stage
FROM node:26-alpine AS builder

WORKDIR /app

# Copy package files
COPY package.json package-lock.json ./

# Install all dependencies (including dev) exactly as pinned in package-lock.json
RUN npm ci

# Copy source files
COPY tsconfig.json tsconfig.scripts.json next.config.ts postcss.config.mjs ./
COPY src/ ./src/

# Build the Next.js server (.next/standalone) and the operator scripts (dist/)
RUN npm run build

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

# Copy package files
COPY package.json package-lock.json ./

# Install production dependencies only, exactly as pinned in package-lock.json
RUN npm ci --omit=dev && npm cache clean --force

# Copy the standalone Next.js server, its static assets, and the operator
# scripts (npm run whoop:auth, npm run test:clients) from the builder
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/dist ./dist

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Set ownership to non-root user. The container starts as root only so the
# entrypoint can hand the (root-owned) database volume to that user; the
# server itself runs as nodejs.
RUN chown -R nodejs:nodejs /app && chmod +x /usr/local/bin/docker-entrypoint.sh

# Expose port. Docker sets HOSTNAME to the container ID, and the standalone
# server binds to HOSTNAME, so listen on all interfaces explicitly.
ENV HOSTNAME=0.0.0.0
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Start server
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
