import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateMeasureDto,
  ImportTmdlDto,
  ImportedMeasureSummary,
  ImportTmdlResult,
  UpdateMeasureDto,
} from './dto/measure.dto';
import { parseMeasureTmdl, ParsedTmdlMeasure } from './tmdl-measure.parser';

type PrismaTx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];
type MeasureDelegate = PrismaService['measure'];

interface ExistingMeasureRecord {
  id: string;
  name: string;
}

function buildDescriptionWithTmdlMeta(parsed: ParsedTmdlMeasure): string | null {
  const metaLines: string[] = [];

  if (parsed.formatString) metaLines.push(`Format: ${parsed.formatString}`);
  if (parsed.displayFolder) metaLines.push(`Folder: ${parsed.displayFolder}`);
  if (parsed.unit) metaLines.push(`Unit: ${parsed.unit}`);
  if (parsed.family) metaLines.push(`Family: ${parsed.family}`);
  if (parsed.timeBasis) metaLines.push(`Time Basis: ${parsed.timeBasis}`);
  if (parsed.comparison) metaLines.push(`Comparison: ${parsed.comparison}`);
  if (parsed.priority) metaLines.push(`Priority: ${parsed.priority}`);
  if (parsed.lineageTag) metaLines.push(`LineageTag: ${parsed.lineageTag}`);

  const base = parsed.description?.trim() || '';
  if (!base && metaLines.length === 0) {
    return null;
  }
  if (metaLines.length === 0) {
    return base;
  }
  return base ? `${base}\n\n[${metaLines.join(' | ')}]` : `[${metaLines.join(' | ')}]`;
}

function buildMeasureCreateData(
  orgId: string,
  modelId: string,
  parsed: ParsedTmdlMeasure,
): Prisma.MeasureUncheckedCreateInput {
  const enrichedDescription = buildDescriptionWithTmdlMeta(parsed);
  return {
    organizationId: orgId,
    semanticModelId: modelId,
    name: parsed.name,
    expression: parsed.expression,
    description: enrichedDescription,
    businessDefinition: parsed.businessDefinition ?? enrichedDescription,
    synonyms: parsed.synonyms,
  };
}

function buildMeasureUpdateData(parsed: ParsedTmdlMeasure): Prisma.MeasureUncheckedUpdateInput {
  const enrichedDescription = buildDescriptionWithTmdlMeta(parsed);
  return {
    name: parsed.name,
    expression: parsed.expression,
    description: enrichedDescription,
    businessDefinition: parsed.businessDefinition ?? enrichedDescription,
    synonyms: parsed.synonyms,
    approved: false,
  };
}

@Injectable()
export class MeasuresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async assertModel(orgId: string, modelId: string) {
    const m = await this.prisma.semanticModel.findFirst({
      where: { id: modelId, organizationId: orgId },
    });
    if (!m) {
      throw new NotFoundException('Semantic model not found');
    }
    return m;
  }

  private async getOwned(orgId: string, modelId: string, id: string) {
    const m = await this.prisma.measure.findFirst({
      where: { id, semanticModelId: modelId, organizationId: orgId },
    });
    if (!m) {
      throw new NotFoundException('Measure not found');
    }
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
      data: {
        organizationId: orgId,
        semanticModelId: modelId,
        name: dto.name,
        expression: dto.expression,
        description: dto.description ?? null,
        businessDefinition: dto.businessDefinition ?? null,
        synonyms: dto.synonyms ?? [],
      },
    });
    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'measure.create',
      entity: 'measure',
      entityId: m.id,
    });
    return m;
  }

  async importTmdl(
    orgId: string,
    actorId: string,
    modelId: string,
    dto: ImportTmdlDto,
    uploadedFile?: { buffer?: Buffer; originalname?: string },
  ): Promise<ImportTmdlResult> {
    await this.assertModel(orgId, modelId);

    const rawContent = uploadedFile?.buffer
      ? uploadedFile.buffer.toString('utf8')
      : dto.tmdlContent;

    if (!rawContent || !rawContent.trim()) {
      throw new BadRequestException(
        'Provide either a TMDL file upload or a non-empty tmdlContent payload',
      );
    }

    const expectedTable = dto.targetTable?.trim() || '_measure';
    const overwriteExisting = dto.overwriteExisting ?? true;
    const parsedTable = parseMeasureTmdl(rawContent, expectedTable);

    const existingMeasures: ExistingMeasureRecord[] = await this.prisma.measure.findMany({
      where: { semanticModelId: modelId, organizationId: orgId },
      select: { id: true, name: true },
    });

    const byName = new Map<string, ExistingMeasureRecord>(
      existingMeasures.map((item) => [item.name.toLowerCase(), item]),
    );

    const items: ImportedMeasureSummary[] = [];
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    await this.prisma.$transaction(async (tx: PrismaTx) => {
      const measureDelegate = (tx as unknown as { measure: MeasureDelegate }).measure;

      for (const parsed of parsedTable.measures) {
        const matched = byName.get(parsed.name.toLowerCase());

        if (!matched) {
          const created = await measureDelegate.create({
            data: buildMeasureCreateData(orgId, modelId, parsed),
          });
          createdCount += 1;
          items.push({ id: created.id, name: created.name, action: 'created' });
          continue;
        }

        if (!overwriteExisting) {
          skippedCount += 1;
          items.push({ id: matched.id, name: matched.name, action: 'skipped' });
          continue;
        }

        const updated = await measureDelegate.update({
          where: { id: matched.id },
          data: buildMeasureUpdateData(parsed),
        });
        updatedCount += 1;
        items.push({ id: updated.id, name: updated.name, action: 'updated' });
      }
    });

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'measure.import_tmdl',
      entity: 'semantic_model',
      entityId: modelId,
    });

    return {
      tableName: parsedTable.tableName,
      totalParsed: parsedTable.measures.length,
      createdCount,
      updatedCount,
      skippedCount,
      items,
    };
  }

  async update(orgId: string, actorId: string, modelId: string, id: string, dto: UpdateMeasureDto) {
    await this.getOwned(orgId, modelId, id);
    const m = await this.prisma.measure.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.expression !== undefined ? { expression: dto.expression } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.businessDefinition !== undefined
          ? { businessDefinition: dto.businessDefinition }
          : {}),
        ...(dto.synonyms !== undefined ? { synonyms: dto.synonyms } : {}),
        approved: false,
      },
    });
    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'measure.update',
      entity: 'measure',
      entityId: id,
    });
    return m;
  }

  async setApproval(
    orgId: string,
    actorId: string,
    modelId: string,
    id: string,
    approved: boolean,
  ) {
    await this.getOwned(orgId, modelId, id);
    const m = await this.prisma.measure.update({
      where: { id },
      data: { approved },
    });
    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: approved ? 'measure.approve' : 'measure.revoke',
      entity: 'measure',
      entityId: id,
    });
    return m;
  }

  async remove(orgId: string, actorId: string, modelId: string, id: string) {
    await this.getOwned(orgId, modelId, id);
    await this.prisma.measure.delete({ where: { id } });
    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'measure.delete',
      entity: 'measure',
      entityId: id,
    });
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
