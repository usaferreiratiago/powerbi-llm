import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { AuditService } from '../audit/audit.service'
import { PrismaService } from '../prisma/prisma.service'
import { CreateGlossaryTermDto, UpdateGlossaryTermDto } from './dto/glossary.dto'

@Injectable()
export class GlossaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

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

  async list(orgId: string) {
    await this.ensureOrganization(orgId)

    return this.prisma.glossaryTerm.findMany({
      where: { organizationId: orgId },
      orderBy: { term: 'asc' },
    })
  }

  async getById(orgId: string, id: string) {
    await this.ensureOrganization(orgId)

    const item = await this.prisma.glossaryTerm.findFirst({
      where: { id, organizationId: orgId },
    })

    if (!item) {
      throw new NotFoundException('Glossary term not found.')
    }

    return item
  }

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
    const existing = await this.getById(orgId, id)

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
    const existing = await this.getById(orgId, id)

    await this.prisma.glossaryTerm.delete({
      where: { id: existing.id },
    })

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