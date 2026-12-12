import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { AddMemberDto } from './dto/organization.dto';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  listMine(userId: string) {
    return this.prisma.membership.findMany({
      where: { userId },
      select: { role: true, organization: true },
    });
  }

  get(orgId: string) {
    return this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
  }

  members(orgId: string) {
    return this.prisma.membership.findMany({
      where: { organizationId: orgId },
      select: { id: true, role: true, user: { select: { id: true, email: true, name: true } } },
    });
  }

  async addMember(orgId: string, actorId: string, dto: AddMemberDto) {
    if (dto.role === 'OWNER') throw new BadRequestException('Cannot assign OWNER via API');
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!user) throw new NotFoundException('User not found (invitations are a later feature)');
    const exists = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: user.id, organizationId: orgId } },
    });
    if (exists) throw new ConflictException('Already a member');
    const m = await this.prisma.membership.create({
      data: { userId: user.id, organizationId: orgId, role: dto.role },
    });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'member.add', entity: 'membership', entityId: m.id,
      metadata: { email: user.email, role: dto.role },
    });
    return m;
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
