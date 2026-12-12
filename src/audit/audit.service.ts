import { BadRequestException, Injectable, Logger } from '@nestjs/common'
import { Prisma } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { AuditQueryDto } from './dto/audit-query.dto'

export interface AuditEntry {
  organizationId: string
  actorId?: string | null
  action: string
  entity: string
  entityId?: string | null
  metadata?: Prisma.InputJsonValue | null
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name)

  constructor(private readonly prisma: PrismaService) {}

  private normalizeUuid(value?: string | null): string | null {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    if (!trimmed) return null
    return UUID_REGEX.test(trimmed) ? trimmed : null
  }

  private parseTimestamp(value: string, fieldName: 'from' | 'to'): Date {
    const parsed = new Date(value.trim())
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Invalid "${fieldName}" timestamp.`)
    }
    return parsed
  }

  async record(entry: AuditEntry) {
    try {
      const organizationId = entry.organizationId?.trim()
      if (!organizationId || !UUID_REGEX.test(organizationId)) {
        this.logger.warn(
          `Skipped audit log (${entry.action} on ${entry.entity}): invalid or missing organizationId.`,
        )
        return null
      }

      const action = entry.action?.trim()
      const entity = entry.entity?.trim()
      if (!action || !entity) {
        this.logger.warn('Skipped audit log: missing action or entity.')
        return null
      }

      let resolvedActorId = this.normalizeUuid(entry.actorId)
      if (resolvedActorId) {
        const actorExists = await this.prisma.user.findUnique({
          where: { id: resolvedActorId },
          select: { id: true },
        })
        if (!actorExists) {
          resolvedActorId = null
        }
      }

      const data: Prisma.AuditLogCreateInput = {
        organization: { connect: { id: organizationId } },
        ...(resolvedActorId
          ? { actor: { connect: { id: resolvedActorId } } }
          : {}),
        action,
        entity,
        entityId: entry.entityId?.trim() || null,
        ...(entry.metadata !== undefined && entry.metadata !== null
          ? { metadata: entry.metadata }
          : {}),
      }

      return await this.prisma.auditLog.create({ data })
    } catch (error) {
      this.logger.warn(
        `Failed to persist audit log (${entry.action} on ${entry.entity}): ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      )
      return null
    }
  }

  async list(
    organizationId: string,
    query: AuditQueryDto = {} as AuditQueryDto,
  ) {
    const normalizedOrgId = organizationId.trim()
    if (!UUID_REGEX.test(normalizedOrgId)) {
      throw new BadRequestException('Invalid organization ID.')
    }

    const page = Math.max(1, Number(query?.page) || 1)
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 25))

    const createdAtFilter: Prisma.DateTimeFilter = {}
    if (query?.from?.trim()) {
      createdAtFilter.gte = this.parseTimestamp(query.from, 'from')
    }
    if (query?.to?.trim()) {
      createdAtFilter.lte = this.parseTimestamp(query.to, 'to')
    }

    if (
      createdAtFilter.gte &&
      createdAtFilter.lte &&
      createdAtFilter.gte > createdAtFilter.lte
    ) {
      throw new BadRequestException(
        '"from" timestamp must not be later than "to" timestamp.',
      )
    }

    const normalizedActorFilter = query?.actorId?.trim()
    if (normalizedActorFilter && !UUID_REGEX.test(normalizedActorFilter)) {
      throw new BadRequestException('Invalid "actorId" filter.')
    }

    const where: Prisma.AuditLogWhereInput = {
      organizationId: normalizedOrgId,
      ...(query?.action?.trim() ? { action: query.action.trim() } : {}),
      ...(query?.entity?.trim() ? { entity: query.entity.trim() } : {}),
      ...(query?.entityId?.trim() ? { entityId: query.entityId.trim() } : {}),
      ...(normalizedActorFilter ? { actorId: normalizedActorFilter } : {}),
      ...(createdAtFilter.gte || createdAtFilter.lte
        ? { createdAt: createdAtFilter }
        : {}),
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        include: {
          actor: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ])

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
