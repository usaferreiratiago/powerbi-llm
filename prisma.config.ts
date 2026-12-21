// prisma.config.ts

import dotenv from 'dotenv';
import { defineConfig } from '@prisma/prisma7/config';

dotenv.config({
  path: process.env.DOTENV_CONFIG_PATH ?? '.env',
  override: true,
});

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.DATABASE_URL ?? '',
  },
});
