import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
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

const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_TX_MAX_WAIT_MS = 10_000;
const DEFAULT_TX_TIMEOUT_MS = 30_000;

function chunkArray<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, size);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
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
  private readonly importBatchSize: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: MEASURES_LIST_CACHE_TTL_MS (default 300000 = 5 min). 0 disables caching.
    this.listCacheTtlMs = this.resolveListCacheTtl();
    // Env: TMDL_IMPORT_BATCH_SIZE (default 25).
    this.importBatchSize = this.resolveImportBatchSize();
  }

  /* ---------------------------------------------------------------------- */
  /* Cache & batch config helpers                                           */
  /* ---------------------------------------------------------------------- */

  private resolveListCacheTtl(): number {
    const raw = this.config.get<string>('MEASURES_LIST_CACHE_TTL_MS');
    if (!raw) return 5 * 60 * 1000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000;
    return parsed;
  }

  private resolveImportBatchSize(): number {
    const raw = this.config.get<string>('TMDL_IMPORT_BATCH_SIZE');
    if (!raw) return DEFAULT_BATCH_SIZE;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_BATCH_SIZE;
    return Math.min(Math.floor(parsed), 200);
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

    // Deduplicate measures within the same TMDL payload (case-insensitive).
    const dedupedParsed: ParsedTmdlMeasure[] = [];
    const seenKeys = new Set<string>();
    for (const parsed of parsedTable.measures) {
      const key = parsed.name.trim().toLowerCase();
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        dedupedParsed.push(parsed);
      } else if (overwriteExisting) {
        const idx = dedupedParsed.findIndex(
          (item) => item.name.trim().toLowerCase() === key,
        );
        if (idx >= 0) {
          dedupedParsed[idx] = parsed;
        }
      }
    }

    const existingMeasures: ExistingMeasureRecord[] =
      await this.prisma.measure.findMany({
        where: { semanticModelId: modelId, organizationId: orgId },
        select: { id: true, name: true },
      });

    const byName = new Map<string, ExistingMeasureRecord>(
      existingMeasures.map((item) => [item.name.toLowerCase(), item]),
    );

    const toCreate: ParsedTmdlMeasure[] = [];
    const toUpdate: { id: string; parsed: ParsedTmdlMeasure }[] = [];
    const skipped: ExistingMeasureRecord[] = [];

    for (const parsed of dedupedParsed) {
      const matched = byName.get(parsed.name.toLowerCase());
      if (!matched) {
        toCreate.push(parsed);
        continue;
      }
      if (!overwriteExisting) {
        skipped.push(matched);
        continue;
      }
      toUpdate.push({ id: matched.id, parsed });
    }

    const items: ImportedMeasureSummary[] = [];
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const item of skipped) {
      skippedCount += 1;
      items.push({ id: item.id, name: item.name, action: 'skipped' });
    }

    const createChunks = chunkArray(toCreate, this.importBatchSize);
    const updateChunks = chunkArray(toUpdate, this.importBatchSize);

    try {
      // Batch inserts in bounded transactions to prevent serverless & Neon timeouts.
      for (const chunk of createChunks) {
        const createdRows = await this.prisma.$transaction(
          async (tx: PrismaTx) => {
            const measureDelegate = (
              tx as unknown as { measure: MeasureDelegate }
            ).measure;

            const createData = chunk.map((parsed) =>
              buildMeasureCreateData(orgId, modelId, parsed),
            );

            await measureDelegate.createMany({
              data: createData,
              skipDuplicates: true,
            });

            const names = chunk.map((p) => p.name);
            return measureDelegate.findMany({
              where: {
                organizationId: orgId,
                semanticModelId: modelId,
                name: { in: names },
              },
              select: { id: true, name: true },
            });
          },
          {
            maxWait: DEFAULT_TX_MAX_WAIT_MS,
            timeout: DEFAULT_TX_TIMEOUT_MS,
          },
        );

        const createdByLower = new Map(
          createdRows.map((row) => [row.name.toLowerCase(), row.id]),
        );

        for (const parsed of chunk) {
          const id = createdByLower.get(parsed.name.toLowerCase()) ?? '';
          createdCount += 1;
          items.push({ id, name: parsed.name, action: 'created' });
        }
      }

      // Batch updates in bounded transactions with controlled concurrency.
      for (const chunk of updateChunks) {
        await this.prisma.$transaction(
          async (tx: PrismaTx) => {
            const measureDelegate = (
              tx as unknown as { measure: MeasureDelegate }
            ).measure;

            await Promise.all(
              chunk.map(({ id, parsed }) =>
                measureDelegate.update({
                  where: { id },
                  data: buildMeasureUpdateData(parsed),
                }),
              ),
            );
          },
          {
            maxWait: DEFAULT_TX_MAX_WAIT_MS,
            timeout: DEFAULT_TX_TIMEOUT_MS,
          },
        );

        for (const { id, parsed } of chunk) {
          updatedCount += 1;
          items.push({ id, name: parsed.name, action: 'updated' });
        }
      }
    } catch (err) {
      const prismaErr = err as { code?: string; meta?: unknown; message?: string };
      this.logger.error(
        `TMDL import failed for org=${orgId} model=${modelId} batchSize=${this.importBatchSize} code=${prismaErr?.code ?? 'UNKNOWN'}: ${prismaErr?.message ?? String(err)}`,
        err instanceof Error ? err.stack : undefined,
      );
      throw new InternalServerErrorException(
        `Failed to import TMDL measures (${prismaErr?.code ?? 'DB_ERROR'})`,
      );
    }

    // Invalidate AFTER all batches commit.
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
