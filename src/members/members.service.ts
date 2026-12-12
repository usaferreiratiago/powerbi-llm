import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { randomBytes, scryptSync } from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import { Role } from '../generated/prisma/enums'
import { PrismaService } from '../prisma/prisma.service'
import {
  AddOrganizationMemberDto,
  UpdateMemberRoleDto,
} from './dto/members.dto'

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private hashTemporaryPassword(): string {
    const salt = randomBytes(16).toString('hex')
    const derived = scryptSync(randomBytes(24).toString('hex'), salt, 64).toString(
      'hex',
    )
    return `${salt}:${derived}`
  }

  private async getMembershipInOrg(orgId: string, membershipId: string) {
    const membership = await this.prisma.membership.findFirst({
      where: {
        id: membershipId,
        organizationId: orgId,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
          },
        },
      },
    })

    if (!membership) {
      throw new NotFoundException('Organization member not found.')
    }

    return membership
  }

  private async ensureNotLastOwner(
    orgId: string,
    targetMembershipId: string,
    currentRole: Role,
    nextRole?: Role,
  ) {
    const removingOwnerPrivileges =
      currentRole === Role.OWNER &&
      (nextRole === undefined || nextRole !== Role.OWNER)

    if (!removingOwnerPrivileges) {
      return
    }

    const ownerCount = await this.prisma.membership.count({
      where: {
        organizationId: orgId,
        role: Role.OWNER,
      },
    })

    if (ownerCount <= 1) {
      throw new BadRequestException(
        'Cannot demote or remove the last OWNER of the organization.',
      )
    }

    const exists = await this.prisma.membership.findUnique({
      where: { id: targetMembershipId },
      select: { id: true },
    })

    if (!exists) {
      throw new NotFoundException('Organization member not found.')
    }
  }

  async list(orgId: string) {
    return this.prisma.membership.findMany({
      where: { organizationId: orgId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            createdAt: true,
          },
        },
      },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    })
  }

  async add(orgId: string, actorId: string, dto: AddOrganizationMemberDto) {
    const normalizedEmail = dto.email.trim().toLowerCase()
    const assignedRole = dto.role ?? Role.VIEWER

    let user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    })

    if (!user) {
      const derivedName =
        dto.name?.trim() || normalizedEmail.split('@')[0] || 'Member'

      user = await this.prisma.user.create({
        data: {
          email: normalizedEmail,
          name: derivedName,
          passwordHash: this.hashTemporaryPassword(),
        },
      })
    }

    const existingMembership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: {
          userId: user.id,
          organizationId: orgId,
        },
      },
    })

    if (existingMembership) {
      throw new ConflictException(
        'This user is already a member of the organization.',
      )
    }

    const membership = await this.prisma.membership.create({
      data: {
        userId: user.id,
        organizationId: orgId,
        role: assignedRole,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
          },
        },
      },
    })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'member.add',
      entity: 'membership',
      entityId: membership.id,
      metadata: {
        memberUserId: user.id,
        email: user.email,
        role: assignedRole,
      },
    })

    return membership
  }

  async updateRole(
    orgId: string,
    actorId: string,
    membershipId: string,
    dto: UpdateMemberRoleDto,
  ) {
    const membership = await this.getMembershipInOrg(orgId, membershipId)

    await this.ensureNotLastOwner(
      orgId,
      membership.id,
      membership.role,
      dto.role,
    )

    const updated = await this.prisma.membership.update({
      where: { id: membership.id },
      data: { role: dto.role },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
          },
        },
      },
    })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'member.role.update',
      entity: 'membership',
      entityId: updated.id,
      metadata: {
        memberUserId: membership.userId,
        previousRole: membership.role,
        newRole: updated.role,
      },
    })

    return updated
  }

  async remove(orgId: string, actorId: string, membershipId: string) {
    const membership = await this.getMembershipInOrg(orgId, membershipId)

    if (membership.userId === actorId && membership.role === Role.OWNER) {
      throw new ForbiddenException(
        'Organization owners must transfer ownership before leaving the organization.',
      )
    }

    await this.ensureNotLastOwner(orgId, membership.id, membership.role)

    await this.prisma.membership.delete({
      where: { id: membership.id },
    })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'member.remove',
      entity: 'membership',
      entityId: membership.id,
      metadata: {
        memberUserId: membership.userId,
        role: membership.role,
      },
    })
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */