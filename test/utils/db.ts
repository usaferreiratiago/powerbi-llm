// test/utils/db.ts
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * Delete every row in FK-safe order. Called in beforeEach so each test
 * starts from a clean database.
 */
export async function cleanDb(prisma: PrismaService): Promise<void> {
  await prisma.auditLog.deleteMany();
  await prisma.measure.deleteMany();
  await prisma.glossaryTerm.deleteMany();
  await prisma.semanticModel.deleteMany();
  await prisma.membership.deleteMany();
  await prisma.organization.deleteMany();
  await prisma.user.deleteMany();
}