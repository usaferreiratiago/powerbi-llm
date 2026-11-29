import 'dotenv/config';
import * as argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: (process.env.DIRECT_URL ?? process.env.DATABASE_URL)!,
  }),
});

async function main() {
  const user = await prisma.user.upsert({
    where: { email: 'admin@demo.local' },
    update: {},
    create: {
      email: 'admin@demo.local',
      name: 'Demo Admin',
      passwordHash: await argon2.hash('ChangeMe123!'),
    },
  });
  const org = await prisma.organization.upsert({
    where: { slug: 'demo' },
    update: {},
    create: { name: 'Demo Company', slug: 'demo' },
  });
  await prisma.membership.upsert({
    where: { userId_organizationId: { userId: user.id, organizationId: org.id } },
    update: {},
    create: { userId: user.id, organizationId: org.id, role: 'OWNER' },
  });
  console.log('Seeded: admin@demo.local / ChangeMe123!  (org: demo)');
}

main().finally(() => prisma.$disconnect());
