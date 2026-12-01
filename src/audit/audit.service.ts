import { Injectable } from '@nestjs/common'
import { Prisma } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { AuditQueryDto } from './dto/audit-query.dto'

export interface AuditEntry {
  organizationId: string
  actorId?: string
  action: string
  entity: string
  entityId?: string
  metadata?: Prisma.InputJsonValue
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  record(entry: AuditEntry) {
    return this.prisma.auditLog.create({ data: entry })
  }

  async list(organizationId: string, query: AuditQueryDto) {
    const page = Math.max(1, Number(query.page) || 1)
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25))

    const createdAtFilter: Prisma.DateTimeFilter = {}
    if (query.from) {
      createdAtFilter.gte = new Date(query.from)
    }
    if (query.to) {
      createdAtFilter.lte = new Date(query.to)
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