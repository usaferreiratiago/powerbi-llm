import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import type { Cache } from 'cache-manager'
import { createHash } from 'node:crypto'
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

type AuditLogRow = Prisma.AuditLogGetPayload<{
  include: {
    actor: {
      select: {
        id: true
        name: true
        email: true
      }
    }
  }
}>

interface AuditListResult {
  items: AuditLogRow[]
  total: number
  page: number
  limit: number
  totalPages: number
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name)
  private readonly listCacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    this.listCacheTtlMs = this.resolveListCacheTtl()
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveListCacheTtl(): number {
    const raw = this.config.get<string>('AUDIT_CACHE_TTL_MS')
    if (!raw) {
      // 30 seconds: short enough that newly written audit entries become
      // visible quickly, long enough to make repeated admin refreshes hit.
      return 30_000
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) {
      return 30_000
    }
    // Explicit 0 disables caching (useful for debugging / strict real-time).
    return parsed
  }

  /**
   * Builds a stable cache key for the given org + normalized filter set.
   *
   * A SHA-256 hash of the serialized filters keeps the key bounded in length
   * (cache-manager backends have key length limits) and prevents collisions
   * between distinct filter combinations. The orgId is kept outside the hash
   * so per-organization isolation is explicit and greppable in logs.
   */
  private buildListCacheKey(
    orgId: string,
    filters: {
      action: string
      entity: string
      entityId: string
      actorId: string
      from: string
      to: string
      page: number
      limit: number
    },
  ): string {
    const hash = createHash('sha256')
      .update(JSON.stringify(filters))
      .digest('hex')
      .slice(0, 16)
    return `audit:list:${orgId}:${hash}`
  }

  /* ------------------------------------------------------------------------ */
  /* Validation / parsing helpers                                             */
  /* ------------------------------------------------------------------------ */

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

  /* ------------------------------------------------------------------------ */
  /* Write path                                                               */
  /* ------------------------------------------------------------------------ */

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

      // NOTE: We intentionally do NOT invalidate the list cache here.
      // Rationale:
      //   1. Audit log rows are append-only — a write never mutates existing
      //      entries, so cache staleness only affects visibility of the newest
      //      row(s), never correctness of older ones.
      //   2. record() is called on nearly every mutating action; per-write
      //      invalidation would keep the list cache permanently cold.
      //   3. The list cache TTL is short (30s default), so newly written
      //      entries become visible almost immediately on the next list().
      //   4. For callers that need immediate visibility, set
      //      AUDIT_CACHE_TTL_MS=0 to disable caching.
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

  /* ------------------------------------------------------------------------ */
  /* Read path                                                                */
  /* ------------------------------------------------------------------------ */

  async list(
    organizationId: string,
    query: AuditQueryDto = {} as AuditQueryDto,
  ): Promise<AuditListResult> {
    const normalizedOrgId = organizationId.trim()
    if (!UUID_REGEX.test(normalizedOrgId)) {
      throw new BadRequestException('Invalid organization ID.')
    }

    // Normalize and validate BEFORE touching the cache.
    // - Invalid requests fail fast with 400 instead of potentially matching
    //   a stale cached entry for a "similar" query.
    // - The exact same normalized values feed both the cache key and the
    //   Prisma where-clause, guaranteeing cache-key stability.
    const page = Math.max(1, Number(query?.page) || 1)
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 25))
    const actionFilter = query?.action?.trim() || ''
    const entityFilter = query?.entity?.trim() || ''
    const entityIdFilter = query?.entityId?.trim() || ''
    const actorIdFilter = query?.actorId?.trim() || ''
    const fromRaw = query?.from?.trim() || ''
    const toRaw = query?.to?.trim() || ''

    const createdAtFilter: Prisma.DateTimeFilter = {}
    if (fromRaw) {
      createdAtFilter.gte = this.parseTimestamp(fromRaw, 'from')
    }
    if (toRaw) {
      createdAtFilter.lte = this.parseTimestamp(toRaw, 'to')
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

    if (actorIdFilter && !UUID_REGEX.test(actorIdFilter)) {
      throw new BadRequestException('Invalid "actorId" filter.')
    }

    const cacheKey = this.buildListCacheKey(normalizedOrgId, {
      action: actionFilter,
      entity: entityFilter,
      entityId: entityIdFilter,
      actorId: actorIdFilter,
      from: fromRaw,
      to: toRaw,
      page,
      limit,
    })

    // ---- Cache-aside read ----
    if (this.listCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<AuditListResult>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`)
      }
    }

    this.logger.debug(
      `Cache MISS ${cacheKey} — loading from database${
        this.listCacheTtlMs === 0 ? ' (caching disabled)' : ''
      }`,
    )

    const where: Prisma.AuditLogWhereInput = {
      organizationId: normalizedOrgId,
      ...(actionFilter ? { action: actionFilter } : {}),
      ...(entityFilter ? { entity: entityFilter } : {}),
      ...(entityIdFilter ? { entityId: entityIdFilter } : {}),
      ...(actorIdFilter ? { actorId: actorIdFilter } : {}),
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

    const result: AuditListResult = {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    }

    // ---- Cache write ----
    if (this.listCacheTtlMs > 0) {
      try {
        await this.cache.set(cacheKey, result, this.listCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`)
      }
    }

    return result
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
