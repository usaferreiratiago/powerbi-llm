
# ---- Build stage ----
FROM node:22-slim AS build

WORKDIR /app

ENV NODE_ENV=development

# Install system dependencies required by Prisma
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests and Prisma configuration
COPY package.json package-lock.json prisma.config.ts ./

# Copy Prisma schema before installing dependencies
COPY prisma ./prisma

# Install dependencies and generate Prisma Client.
# The temporary SQLite URL is only used during the build.
RUN DATABASE_URL="file:./dev.db" npm ci

# Copy application source and build configuration
COPY tsconfig*.json nest-cli.json ./
COPY src ./src

# Build the application
RUN npm run build

# Remove development dependencies from the production installation
RUN npm prune --omit=dev


# ---- Runtime stage ----
FROM node:22-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

# Install runtime system dependencies required by Prisma
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

# Copy production dependencies
COPY --from=build --chown=node:node /app/node_modules ./node_modules

# Copy compiled application, including generated Prisma Client files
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
