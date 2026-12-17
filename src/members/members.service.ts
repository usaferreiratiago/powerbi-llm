import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import type { Cache } from 'cache-manager'
import { randomBytes, scryptSync } from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import type { Prisma } from '../generated/prisma/client'
import { Role } from '../generated/prisma/enums'
import { PrismaService } from '../prisma/prisma.service'
import {
  AddOrganizationMemberDto,
  UpdateMemberRoleDto,
} from './dto/members.dto'

type MemberListRow = Prisma.MembershipGetPayload<{
  include: {
    user: {
      select: {
        id: true
        email: true
        name: true
        createdAt: true
      }
    }
  }
}>

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name)
  private readonly listCacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: MEMBERS_LIST_CACHE_TTL_MS (default 300000 = 5 min). 0 disables caching.
    this.listCacheTtlMs = this.resolveListCacheTtl()
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveListCacheTtl(): number {
    const raw = this.config.get<string>('MEMBERS_LIST_CACHE_TTL_MS')
    if (!raw) return 5 * 60 * 1000
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000
    return parsed
  }

  private listCacheKey(orgId: string): string {
    return `members:list:${orgId}`
  }

  private async invalidateListCache(orgId: string): Promise<void> {
    const key = this.listCacheKey(orgId)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated cache ${key}`)
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`)
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Unchanged helpers                                                      */
  /* ---------------------------------------------------------------------- */

  private hashTemporaryPassword(): string {
    const salt = randomBytes(16).toString('hex')
    const derived = scryptSync(
      randomBytes(24).toString('hex'),
      salt,
      64,
    ).toString('hex')
    return `${salt}:${derived}`
  }

  /**
   * Guard read used by write paths (`updateRole`, `remove`). Intentionally
   * NOT cached — must see the fresh DB state to prevent races against the
   * last-owner check and to avoid acting on stale membership data.
   */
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

  /**
   * Safety check ensuring the org always has at least one OWNER. Must read
   * fresh DB state — a cached count could allow a demotion/removal to leave
   * the org with zero owners if another owner was just removed.
   */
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

  /* ---------------------------------------------------------------------- */
  /* Read path (cache-aware)                                                */
  /* ---------------------------------------------------------------------- */

  async list(orgId: string): Promise<MemberListRow[]> {
    if (this.listCacheTtlMs > 0) {
      const key = this.listCacheKey(orgId)
      try {
        const cached = await this.cache.get<MemberListRow[]>(key)
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (${cached.length} member${cached.length === 1 ? '' : 's'})`,
          )
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`)
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`)
    }

    const items = await this.prisma.membership.findMany({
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

    if (this.listCacheTtlMs > 0) {
      const key = this.listCacheKey(orgId)
      try {
        await this.cache.set(key, items, this.listCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`)
      }
    }

    return items
  }

  /* ---------------------------------------------------------------------- */
  /* Write paths (invalidate list cache after DB commit)                    */
  /* ---------------------------------------------------------------------- */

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

    await this.invalidateListCache(orgId)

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

    await this.invalidateListCache(orgId)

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

    await this.invalidateListCache(orgId)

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