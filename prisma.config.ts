import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations use the DIRECT (non-pooled) Neon URL. Falls back to '' so that
// `prisma generate` works in CI/Docker where no DB is reachable.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '' },
});
