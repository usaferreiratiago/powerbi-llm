import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { AuditService } from '../audit/audit.service'
import { PrismaService } from '../prisma/prisma.service'
import {
  CreateGlossaryTermDto,
  UpdateGlossaryTermDto,
} from './dto/glossary.dto'

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

@Injectable()
export class GlossaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(orgId: string) {
    return this.prisma.glossaryTerm.findMany({
      where: { organizationId: orgId },
      orderBy: { term: 'asc' },
    })
  }

  private async getOwned(orgId: string, id: string) {
    const term = await this.prisma.glossaryTerm.findFirst({
      where: { id, organizationId: orgId },
    })

    if (!term) {
      throw new NotFoundException('Glossary term not found')
    }

    return term
  }

  async create(orgId: string, actorId: string, dto: CreateGlossaryTermDto) {
    try {
      const term = await this.prisma.glossaryTerm.create({
        data: {
          ...dto,
          organizationId: orgId,
        },
      })

      await this.audit.record({
        organizationId: orgId,
        actorId,
        action: 'glossary.create',
        entity: 'glossary_term',
        entityId: term.id,
      })

      return term
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A glossary term named "${dto.term}" already exists in this organization.`,
        )
      }

      throw error
    }
  }

  async update(
    orgId: string,
    actorId: string,
    id: string,
    dto: UpdateGlossaryTermDto,
  ) {
    await this.getOwned(orgId, id)

    try {
      const term = await this.prisma.glossaryTerm.update({
        where: { id },
        data: dto,
      })

      await this.audit.record({
        organizationId: orgId,
        actorId,
        action: 'glossary.update',
        entity: 'glossary_term',
        entityId: id,
      })

      return term
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          'A glossary term with that name already exists in this organization.',
        )
      }

      throw error
    }
  }

  async remove(orgId: string, actorId: string, id: string) {
    await this.getOwned(orgId, id)

    await this.prisma.glossaryTerm.delete({
      where: { id },
    })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'glossary.delete',
      entity: 'glossary_term',
      entityId: id,
    })
  }
}