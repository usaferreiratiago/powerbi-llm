// prisma.config.ts
import 'dotenv/config';
import { defineConfig, env } from '@prisma/config';

// Only used by the Prisma CLI (migrate, db push, studio).
// The runtime PrismaClient adapter is configured separately in src/prisma/prisma.service.ts
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: env('DATABASE_URL'),
  },
});