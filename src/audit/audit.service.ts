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
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name)

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry) {
    try {
      const normalizedActorId =
        entry.actorId && UUID_REGEX.test(entry.actorId.trim())
          ? entry.actorId.trim()
          : null

      const data: Prisma.AuditLogCreateInput = {
        organization: { connect: { id: entry.organizationId } },
        ...(normalizedActorId
          ? { actor: { connect: { id: normalizedActorId } } }
          : {}),
        action: entry.action.trim(),
        entity: entry.entity.trim(),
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

  async list(organizationId: string, query: AuditQueryDto) {
    const page = Math.max(1, Number(query.page) || 1)
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25))

    const createdAtFilter: Prisma.DateTimeFilter = {}
    if (query.from) {
      const parsedFrom = new Date(query.from)
      if (Number.isNaN(parsedFrom.getTime())) {
        throw new BadRequestException('Invalid "from" timestamp.')
      }
      createdAtFilter.gte = parsedFrom
    }
    if (query.to) {
      const parsedTo = new Date(query.to)
      if (Number.isNaN(parsedTo.getTime())) {
        throw new BadRequestException('Invalid "to" timestamp.')
      }
      createdAtFilter.lte = parsedTo
    }

    const where: Prisma.AuditLogWhereInput = {
      organizationId,
      ...(query.action?.trim() ? { action: query.action.trim() } : {}),
      ...(query.entity?.trim() ? { entity: query.entity.trim() } : {}),
      ...(query.entityId?.trim() ? { entityId: query.entityId.trim() } : {}),
      ...(query.actorId?.trim() ? { actorId: query.actorId.trim() } : {}),
      ...(query.from || query.to ? { createdAt: createdAtFilter } : {}),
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