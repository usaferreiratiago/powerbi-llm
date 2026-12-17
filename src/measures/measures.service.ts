import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Prisma } from '../generated/prisma/client';
import type { Measure } from '../generated/prisma/client';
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

function buildMeasureUpdateData(
  parsed: ParsedTmdlMeasure,
): Prisma.MeasureUncheckedUpdateInput {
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
  private readonly logger = new Logger(MeasuresService.name);
  private readonly listCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: MEASURES_LIST_CACHE_TTL_MS (default 300000 = 5 min). 0 disables caching.
    this.listCacheTtlMs = this.resolveListCacheTtl();
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveListCacheTtl(): number {
    const raw = this.config.get<string>('MEASURES_LIST_CACHE_TTL_MS');
    if (!raw) return 5 * 60 * 1000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000;
    return parsed;
  }

  private listCacheKey(orgId: string, modelId: string): string {
    return `measures:list:${orgId}:${modelId}`;
  }

  private async invalidateListCache(
    orgId: string,
    modelId: string,
  ): Promise<void> {
    const key = this.listCacheKey(orgId, modelId);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Guards (unchanged — must stay direct)                                  */
  /* ---------------------------------------------------------------------- */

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

  /* ---------------------------------------------------------------------- */
  /* Read path (cache-aware)                                                */
  /* ---------------------------------------------------------------------- */

  async list(orgId: string, modelId: string): Promise<Measure[]> {
    await this.assertModel(orgId, modelId);

    if (this.listCacheTtlMs > 0) {
      const key = this.listCacheKey(orgId, modelId);
      try {
        const cached = await this.cache.get<Measure[]>(key);
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (${cached.length} measure${cached.length === 1 ? '' : 's'})`,
          );
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    const items = await this.prisma.measure.findMany({
      where: { semanticModelId: modelId, organizationId: orgId },
      orderBy: { name: 'asc' },
    });

    if (this.listCacheTtlMs > 0) {
      const key = this.listCacheKey(orgId, modelId);
      try {
        await this.cache.set(key, items, this.listCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return items;
  }

  /* ---------------------------------------------------------------------- */
  /* Write path (invalidates list cache after DB commit)                    */
  /* ---------------------------------------------------------------------- */

  async create(
    orgId: string,
    actorId: string,
    modelId: string,
    dto: CreateMeasureDto,
  ): Promise<Measure> {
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

    await this.invalidateListCache(orgId, modelId);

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

    const existingMeasures: ExistingMeasureRecord[] =
      await this.prisma.measure.findMany({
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
      const measureDelegate = (tx as unknown as { measure: MeasureDelegate })
        .measure;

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

    // Invalidate AFTER the transaction commits — a rolled-back transaction
    // leaves the DB unchanged, so cache is still valid; invalidation happens
    // only after a successful commit.
    await this.invalidateListCache(orgId, modelId);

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

  async update(
    orgId: string,
    actorId: string,
    modelId: string,
    id: string,
    dto: UpdateMeasureDto,
  ): Promise<Measure> {
    await this.getOwned(orgId, modelId, id);

    const m = await this.prisma.measure.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.expression !== undefined ? { expression: dto.expression } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.businessDefinition !== undefined
          ? { businessDefinition: dto.businessDefinition }
          : {}),
        ...(dto.synonyms !== undefined ? { synonyms: dto.synonyms } : {}),
        approved: false,
      },
    });

    await this.invalidateListCache(orgId, modelId);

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
  ): Promise<Measure> {
    await this.getOwned(orgId, modelId, id);

    const m = await this.prisma.measure.update({
      where: { id },
      data: { approved },
    });

    await this.invalidateListCache(orgId, modelId);

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: approved ? 'measure.approve' : 'measure.revoke',
      entity: 'measure',
      entityId: id,
    });

    return m;
  }

  async remove(
    orgId: string,
    actorId: string,
    modelId: string,
    id: string,
  ): Promise<void> {
    await this.getOwned(orgId, modelId, id);

    await this.prisma.measure.delete({ where: { id } });

    await this.invalidateListCache(orgId, modelId);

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
