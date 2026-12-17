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
import type { CompanyProfile } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { UpsertCompanyDto } from './dto/company.dto'

/**
 * Cached shape wraps the CompanyProfile so that the "no profile yet" state
 * can be represented by `{ company: null }`. This keeps a single stable
 * cache key per organization regardless of whether the row exists — no
 * cache miss storm on the initial page load before the user fills the form.
 */
type CachedCompanyProfile = {
  company: CompanyProfile | null
}

@Injectable()
export class CompanyService {
  private readonly logger = new Logger(CompanyService.name)
  private readonly cacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: COMPANY_CACHE_TTL_MS (default 600000 = 10 min). 0 disables caching.
    this.cacheTtlMs = this.resolveCacheTtl()
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveCacheTtl(): number {
    const raw = this.config.get<string>('COMPANY_CACHE_TTL_MS')
    if (!raw) return 10 * 60 * 1000
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return 10 * 60 * 1000
    return parsed
  }

  private cacheKey(orgId: string): string {
    return `company:profile:${orgId}`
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

  /* ------------------------------------------------------------------------ */
  /* Normalization helpers (unchanged)                                        */
  /* ------------------------------------------------------------------------ */

  private normalizeOptionalText(value?: string | null): string | null {
    if (value === undefined || value === null) {
      return null
    }
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }

  private normalizeWebsite(value?: string | null): string | null {
    const normalized = this.normalizeOptionalText(value)
    if (!normalized) {
      return null
    }

    const withScheme = /^https?:\/\//i.test(normalized)
      ? normalized
      : `https://${normalized}`

    try {
      const parsed = new URL(withScheme)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Invalid protocol')
      }
      return parsed.toString()
    } catch {
      throw new BadRequestException('website must be a valid HTTP or HTTPS URL.')
    }
  }

  private async ensureOrganizationExists(orgId: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true, name: true },
    })

    if (!org) {
      throw new NotFoundException('Organization not found.')
    }

    return org
  }

  /* ------------------------------------------------------------------------ */
  /* Read path                                                                */
  /* ------------------------------------------------------------------------ */

  async getByOrganization(orgId: string) {
    // Always verify org existence — this is a guard, not cacheable data.
    const org = await this.ensureOrganizationExists(orgId)

    const cacheKey = this.cacheKey(orgId)

    // ---- Cache-aside read ----
    if (this.cacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<CachedCompanyProfile>(cacheKey)
        if (cached) {
          this.logger.debug(
            `Cache HIT ${cacheKey} (company=${cached.company ? 'present' : 'none'})`,
          )
          return this.buildResponse(org, cached.company)
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`)
      }

      this.logger.debug(`Cache MISS ${cacheKey} — loading from database`)
    }

    const company = await this.prisma.companyProfile.findUnique({
      where: { organizationId: orgId },
    })

    // ---- Cache write ----
    if (this.cacheTtlMs > 0) {
      try {
        await this.cache.set<CachedCompanyProfile>(
          cacheKey,
          { company },
          this.cacheTtlMs,
        )
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`)
      }
    }

    return this.buildResponse(org, company)
  }

  /**
   * Shapes the response: returns the persisted CompanyProfile row when it
   * exists, or a null-filled default that falls back to the organization
   * name for the "no profile yet" state. The `name` in the fallback reflects
   * `org.name` at cache time — see the service docblock for the trade-off.
   */
  private buildResponse(
    org: { id: string; name: string },
    company: CompanyProfile | null,
  ) {
    if (!company) {
      return {
        id: null,
        organizationId: org.id,
        name: org.name,
        logoUrl: null,
        legalName: null,
        website: null,
        industry: null,
        taxId: null,
        description: null,
        createdAt: null,
        updatedAt: null,
      }
    }
    return company
  }

  /* ------------------------------------------------------------------------ */
  /* Write path                                                               */
  /* ------------------------------------------------------------------------ */

  async upsertByOrganization(
    orgId: string,
    actorId: string,
    dto: UpsertCompanyDto,
  ) {
    await this.ensureOrganizationExists(orgId)

    const name = dto.name.trim()
    if (!name) {
      throw new BadRequestException('Company name is required.')
    }

    const logoUrl = this.normalizeOptionalText(dto.logoUrl)
    const legalName = this.normalizeOptionalText(dto.legalName)
    const website = this.normalizeWebsite(dto.website)
    const industry = this.normalizeOptionalText(dto.industry)
    const taxId = this.normalizeOptionalText(dto.taxId)
    const description = this.normalizeOptionalText(dto.description)

    const existing = await this.prisma.companyProfile.findUnique({
      where: { organizationId: orgId },
    })

    const saved = await this.prisma.companyProfile.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId,
        name,
        logoUrl,
        legalName,
        website,
        industry,
        taxId,
        description,
      },
      update: {
        name,
        logoUrl,
        legalName,
        website,
        industry,
        taxId,
        description,
      },
    })

    // Invalidate AFTER the DB write commits so a failed upsert doesn't
    // leave the cache in a state that diverges from the DB.
    await this.invalidateCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: existing ? 'company.update' : 'company.create',
      entity: 'company_profile',
      entityId: saved.id,
      metadata: {
        name: saved.name,
        hasLogo: Boolean(saved.logoUrl),
        website: saved.website,
        industry: saved.industry,
      },
    })

    return saved
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */