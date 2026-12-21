# ---- Build stage ----
FROM node:22-slim AS build

WORKDIR /app

ENV NODE_ENV=development
ENV PYTHON=/usr/bin/python3

# Install native build dependencies required by native modules (e.g., better-sqlite3)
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

# Copy Prisma schema
COPY prisma ./prisma

# Install dependencies and generate Prisma Client
RUN DATABASE_URL="file:./dev.db" npm ci \
    && DATABASE_URL="file:./dev.db" npx prisma7 generate

# Copy application source and build configuration
COPY tsconfig*.json nest-cli.json ./
COPY src ./src

# Build the application
RUN npm run build

# Prune dev dependencies after building
RUN npm prune --omit=dev


# ---- Runtime stage ----
FROM node:22-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

# Install runtime dependencies only
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openssl \
        ca-certificates \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

# Copy production dependencies and generated Prisma Client
COPY --from=build --chown=node:node /app/node_modules ./node_modules

# Copy compiled application
COPY --from=build --chown=node:node /app/dist ./dist

# Copy package metadata
COPY --chown=node:node package.json ./

# Run as an unprivileged user
USER node

EXPOSE 3000

# Application health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# Start the application
CMD ["node", "dist/main.js"]
