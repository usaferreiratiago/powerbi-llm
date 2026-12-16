# syntax=docker/dockerfile:1.7

# ---- Build stage ----
FROM node:22-slim AS build

WORKDIR /app

ENV NODE_ENV=development
ENV PYTHON=/usr/bin/python3

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openssl \
        ca-certificates \
        python3 \
        make \
        g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma

RUN --mount=type=cache,target=/root/.npm \
    DATABASE_URL="file:./dev.db" npm ci

COPY tsconfig*.json nest-cli.json ./
COPY src ./src

# Explicit Prisma Client generation — don't rely on postinstall surviving refactors
RUN npx prisma generate

RUN npm run build
RUN npm prune --omit=dev

# ---- Runtime stage ----
FROM node:22-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openssl \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=5 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/main.js"]