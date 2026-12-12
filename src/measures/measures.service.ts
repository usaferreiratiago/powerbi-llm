import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMeasureDto, UpdateMeasureDto } from './dto/measure.dto';

@Injectable()
export class MeasuresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async assertModel(orgId: string, modelId: string) {
    const m = await this.prisma.semanticModel.findFirst({ where: { id: modelId, organizationId: orgId } });
    if (!m) throw new NotFoundException('Semantic model not found');
  }

  private async getOwned(orgId: string, modelId: string, id: string) {
    const m = await this.prisma.measure.findFirst({
      where: { id, semanticModelId: modelId, organizationId: orgId },
    });
    if (!m) throw new NotFoundException('Measure not found');
    return m;
  }

  async list(orgId: string, modelId: string) {
    await this.assertModel(orgId, modelId);
    return this.prisma.measure.findMany({
      where: { semanticModelId: modelId, organizationId: orgId },
      orderBy: { name: 'asc' },
    });
  }

  async create(orgId: string, actorId: string, modelId: string, dto: CreateMeasureDto) {
    await this.assertModel(orgId, modelId);
    const m = await this.prisma.measure.create({
      data: { ...dto, organizationId: orgId, semanticModelId: modelId },
    });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'measure.create', entity: 'measure', entityId: m.id,
    });
    return m;
  }

  async update(orgId: string, actorId: string, modelId: string, id: string, dto: UpdateMeasureDto) {
    await this.getOwned(orgId, modelId, id);
    // Any content change invalidates a previous approval.
    const m = await this.prisma.measure.update({ where: { id }, data: { ...dto, approved: false } });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'measure.update', entity: 'measure', entityId: id,
    });
    return m;
  }

  async setApproval(orgId: string, actorId: string, modelId: string, id: string, approved: boolean) {
    await this.getOwned(orgId, modelId, id);
    const m = await this.prisma.measure.update({ where: { id }, data: { approved } });
    await this.audit.record({
      organizationId: orgId, actorId, action: approved ? 'measure.approve' : 'measure.revoke',
      entity: 'measure', entityId: id,
    });
    return m;
  }

  async remove(orgId: string, actorId: string, modelId: string, id: string) {
    await this.getOwned(orgId, modelId, id);
    await this.prisma.measure.delete({ where: { id } });
    await this.audit.record({
      organizationId: orgId, actorId, action: 'measure.delete', entity: 'measure', entityId: id,
    });
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
