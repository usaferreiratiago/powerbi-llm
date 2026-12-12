import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSemanticModelDto, UpdateSemanticModelDto } from './dto/semantic-model.dto';

@Injectable()
export class SemanticModelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, { page, limit }: PaginationDto) {
    const where = { organizationId: orgId };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.semanticModel.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      }),
      this.prisma.semanticModel.count({ where }),
    ]);
    return { items, total, page, limit };
  }

  /** Every lookup is scoped by organizationId — the core tenant-isolation rule. */
  async get(orgId: string, id: string) {
    const model = await this.prisma.semanticModel.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!model) throw new NotFoundException('Semantic model not found');
    return model;
  }

  async create(orgId: string, actorId: string, dto: CreateSemanticModelDto) {
    const model = await this.prisma.semanticModel.create({
      data: { ...dto, organizationId: orgId },
    });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'semantic_model.create',
      entity: 'semantic_model', entityId: model.id,
    });
    return model;
  }

  async update(orgId: string, actorId: string, id: string, dto: UpdateSemanticModelDto) {
    await this.get(orgId, id);
    const model = await this.prisma.semanticModel.update({ where: { id }, data: dto });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'semantic_model.update',
      entity: 'semantic_model', entityId: id, metadata: { ...dto },
    });
    return model;
  }

  async approve(orgId: string, actorId: string, id: string) {
    await this.get(orgId, id);
    const model = await this.prisma.semanticModel.update({
      where: { id },
      data: { status: 'APPROVED', version: { increment: 1 } },
    });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'semantic_model.approve',
      entity: 'semantic_model', entityId: id,
    });
    return model;
  }

  async remove(orgId: string, actorId: string, id: string) {
    await this.get(orgId, id);
    await this.prisma.semanticModel.delete({ where: { id } });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'semantic_model.delete',
      entity: 'semantic_model', entityId: id,
    });
  }

  /**
   * LLM-ready view: ONLY approved measures + the org glossary.
   * This is what the MCP layer will consume (approved-measures-only guardrail).
   */
  async llmContext(orgId: string, id: string) {
    const model = await this.get(orgId, id);
    const [measures, glossary] = await Promise.all([
      this.prisma.measure.findMany({
        where: { semanticModelId: id, organizationId: orgId, approved: true },
        select: { name: true, expression: true, description: true, businessDefinition: true, synonyms: true },
      }),
      this.prisma.glossaryTerm.findMany({
        where: { organizationId: orgId },
        select: { term: true, definition: true, synonyms: true },
      }),
    ]);
    return { model: { id: model.id, name: model.name, version: model.version }, measures, glossary };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
