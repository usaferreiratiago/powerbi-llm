# syntax=docker/dockerfile:1.7

# ---- Build stage ----
FROM node:22-slim AS build

WORKDIR /app

ENV NODE_ENV=development
ENV PYTHON=/usr/bin/python3

# Install native build dependencies required by better-sqlite3 and Prisma
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openssl \
        ca-certificates \
        python3 \
        make \
        g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests and Prisma configuration
COPY package.json package-lock.json prisma.config.ts ./

# Copy Prisma schema (needed for prisma generate during/after install)
COPY prisma ./prisma

# Install dependencies. The BuildKit cache mount persists the npm cache
# across builds — faster rebuilds and less network pressure on the registry.
RUN --mount=type=cache,target=/root/.npm \
    DATABASE_URL="file:./dev.db" npm ci

# Copy application source and build configuration
COPY tsconfig*.json nest-cli.json ./
COPY src ./src

# Regenerate the Prisma Client AFTER src/ is in place so it lands at the
# configured output path (src/generated/prisma). This makes the build
# independent of whether package.json has a postinstall hook.
RUN npx prisma generate

# Build the application
RUN npm run build

# Remove development dependencies from node_modules
RUN npm prune --omit=dev


# ---- Runtime stage ----
FROM node:22-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

# Runtime system dependencies. openssl is required by the Prisma query
# engine; ca-certificates for outbound HTTPS calls (AI providers, OAuth
# discovery, etc.). libstdc++6 is already present in node:22-slim.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openssl \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Copy production dependencies
COPY --from=build --chown=node:node /app/node_modules ./node_modules

# Copy compiled application (includes dist/ and the generated Prisma Client
# if the build emitted it there)
COPY --from=build --chown=node:node /app/dist ./dist

# Copy package metadata
COPY --chown=node:node package.json ./

# Run as an unprivileged user
USER node

EXPOSE 3000

# Application health check. start-period gives the app enough time to boot
# (Prisma connect + any OnModuleInit work); retries=5 tolerates transient
# startup hiccups without marking the container unhealthy prematurely.
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=5 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# Start the application
CMD ["node", "dist/main.js"]