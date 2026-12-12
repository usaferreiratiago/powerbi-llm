import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { AuditService } from '../audit/audit.service'
import { PrismaService } from '../prisma/prisma.service'
import { UpsertCompanyDto } from './dto/company.dto'

@Injectable()
export class CompanyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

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

  async getByOrganization(orgId: string) {
    const org = await this.ensureOrganizationExists(orgId)

    const company = await this.prisma.companyProfile.findUnique({
      where: { organizationId: orgId },
    })

    if (!company) {
      return {
        id: null,
        organizationId: orgId,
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