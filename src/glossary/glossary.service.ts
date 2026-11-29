import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateGlossaryTermDto, UpdateGlossaryTermDto } from './dto/glossary.dto';

@Injectable()
export class GlossaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(orgId: string) {
    return this.prisma.glossaryTerm.findMany({ where: { organizationId: orgId }, orderBy: { term: 'asc' } });
  }

  private async getOwned(orgId: string, id: string) {
    const t = await this.prisma.glossaryTerm.findFirst({ where: { id, organizationId: orgId } });
    if (!t) throw new NotFoundException('Glossary term not found');
    return t;
  }

  async create(orgId: string, actorId: string, dto: CreateGlossaryTermDto) {
    const t = await this.prisma.glossaryTerm.create({ data: { ...dto, organizationId: orgId } });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'glossary.create', entity: 'glossary_term', entityId: t.id,
    });
    return t;
  }

  async update(orgId: string, actorId: string, id: string, dto: UpdateGlossaryTermDto) {
    await this.getOwned(orgId, id);
    const t = await this.prisma.glossaryTerm.update({ where: { id }, data: dto });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'glossary.update', entity: 'glossary_term', entityId: id,
    });
    return t;
  }

  async remove(orgId: string, actorId: string, id: string) {
    await this.getOwned(orgId, id);
    await this.prisma.glossaryTerm.delete({ where: { id } });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'glossary.delete', entity: 'glossary_term', entityId: id,
    });
  }
}
