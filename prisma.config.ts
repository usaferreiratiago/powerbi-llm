// prisma.config.ts
import 'dotenv/config';
import { defineConfig, env } from '@prisma/prisma7/config'; // 👈 Caminho corrigido

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: env('DATABASE_URL'),
  },
});