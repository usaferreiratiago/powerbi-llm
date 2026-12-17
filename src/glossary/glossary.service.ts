import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import type { Cache } from 'cache-manager'
import { AuditService } from '../audit/audit.service'
import type { GlossaryTerm } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { CreateGlossaryTermDto, UpdateGlossaryTermDto } from './dto/glossary.dto'

@Injectable()
export class GlossaryService {
  private readonly logger = new Logger(GlossaryService.name)
  private readonly cacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: GLOSSARY_CACHE_TTL_MS (default 300000 = 5 min). 0 disables caching.
    this.cacheTtlMs = this.resolveCacheTtl()
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveCacheTtl(): number {
    const raw = this.config.get<string>('GLOSSARY_CACHE_TTL_MS')
    if (!raw) return 5 * 60 * 1000
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000
    return parsed
  }

  private cacheKey(orgId: string): string {
    return `glossary:terms:${orgId}`
  }

  private async invalidateCache(orgId: string): Promise<void> {
    const key = this.cacheKey(orgId)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated cache ${key}`)
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`)
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Helpers (unchanged)                                                    */
  /* ---------------------------------------------------------------------- */

  private normalizeSynonyms(synonyms?: string[]): string[] {
    if (!Array.isArray(synonyms)) {
      return []
    }
    return Array.from(
      new Set(synonyms.map((item) => item.trim()).filter(Boolean)),
    )
  }

  private async ensureOrganization(orgId: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException('Organization not found.')
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Read path (cache-aware)                                                */
  /* ---------------------------------------------------------------------- */

  async list(orgId: string): Promise<GlossaryTerm[]> {
    await this.ensureOrganization(orgId)

    if (this.cacheTtlMs > 0) {
      const key = this.cacheKey(orgId)
      try {
        const cached = await this.cache.get<GlossaryTerm[]>(key)
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (${cached.length} term${cached.length === 1 ? '' : 's'})`,
          )
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`)
      }

      this.logger.debug(`Cache MISS ${key} — loading from database`)
    }

    const items = await this.prisma.glossaryTerm.findMany({
      where: { organizationId: orgId },
      orderBy: { term: 'asc' },
    })

    if (this.cacheTtlMs > 0) {
      const key = this.cacheKey(orgId)
      try {
        await this.cache.set(key, items, this.cacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`)
      }
    }

    return items
  }

  /**
   * Derives from the cached list — no extra DB round-trip. The list is small
   * (tens to low hundreds of terms per org), so O(n) lookup is negligible
   * compared to a DB query.
   */
  async getById(orgId: string, id: string): Promise<GlossaryTerm> {
    const all = await this.list(orgId)
    const found = all.find((t) => t.id === id)
    if (!found) {
      throw new NotFoundException('Glossary term not found.')
    }
    return found
  }

  /* ---------------------------------------------------------------------- */
  /* Write path (invalidates cache)                                         */
  /* ---------------------------------------------------------------------- */

  async create(orgId: string, actorId: string, dto: CreateGlossaryTermDto) {
    await this.ensureOrganization(orgId)

    const term = dto.term.trim()
    const definition = dto.definition.trim()
    if (!term || !definition) {
      throw new BadRequestException('Term and definition are required.')
    }

    const existing = await this.prisma.glossaryTerm.findUnique({
      where: {
        organizationId_term: {
          organizationId: orgId,
          term,
        },
      },
    })

    if (existing) {
      throw new BadRequestException(
        `Glossary term "${term}" already exists in this organization.`,
      )
    }

    const synonyms = this.normalizeSynonyms(dto.synonyms)

    const created = await this.prisma.glossaryTerm.create({
      data: {
        organizationId: orgId,
        term,
        definition,
        synonyms,
      },
    })

    await this.invalidateCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'glossary.create',
      entity: 'glossary_term',
      entityId: created.id,
      metadata: {
        term: created.term,
        synonymsCount: synonyms.length,
      },
    })

    return created
  }

  async update(
    orgId: string,
    id: string,
    actorId: string,
    dto: UpdateGlossaryTermDto,
  ) {
    await this.ensureOrganization(orgId)

    // Direct DB read for the mutation source of truth — do NOT use getById
    // (which derives from the possibly-stale cache) because `update` needs
    // the current `synonyms` to preserve them when `dto.synonyms` is omitted.
    const existing = await this.prisma.glossaryTerm.findFirst({
      where: { id, organizationId: orgId },
    })

    if (!existing) {
      throw new NotFoundException('Glossary term not found.')
    }

    const nextTerm = dto.term ? dto.term.trim() : existing.term
    const nextDefinition = dto.definition
      ? dto.definition.trim()
      : existing.definition
    const nextSynonyms =
      dto.synonyms !== undefined
        ? this.normalizeSynonyms(dto.synonyms)
        : Array.isArray(existing.synonyms)
          ? (existing.synonyms as string[])
          : []

    if (!nextTerm || !nextDefinition) {
      throw new BadRequestException('Term and definition cannot be empty.')
    }

    const updated = await this.prisma.glossaryTerm.update({
      where: { id: existing.id },
      data: {
        term: nextTerm,
        definition: nextDefinition,
        synonyms: nextSynonyms,
      },
    })

    await this.invalidateCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'glossary.update',
      entity: 'glossary_term',
      entityId: updated.id,
      metadata: {
        term: updated.term,
      },
    })

    return updated
  }

  async remove(orgId: string, id: string, actorId: string) {
    await this.ensureOrganization(orgId)

    const existing = await this.prisma.glossaryTerm.findFirst({
      where: { id, organizationId: orgId },
    })

    if (!existing) {
      throw new NotFoundException('Glossary term not found.')
    }

    await this.prisma.glossaryTerm.delete({
      where: { id: existing.id },
    })

    await this.invalidateCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'glossary.delete',
      entity: 'glossary_term',
      entityId: existing.id,
      metadata: {
        term: existing.term,
      },
    })
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */