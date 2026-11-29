import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations use the DIRECT (non-pooled) Neon URL. Falls back to '' so that
// `prisma generate` works in CI/Docker where no DB is reachable.
const adapter = new PrismaBetterSqlite3({
  url: process.env.DATABASE_URL!,   // ex.: "file:./prisma/test.db"
})

const prisma = new PrismaClient({ adapter })