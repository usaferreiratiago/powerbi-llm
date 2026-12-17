import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { AuditService } from '../audit/audit.service';
import { PaginationDto } from '../common/dto/pagination.dto';
import type { SemanticModel } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateSemanticModelDto,
  UpdateSemanticModelDto,
} from './dto/semantic-model.dto';

interface LlmContextResponse {
  model: { id: string; name: string; version: number };
  measures: {
    name: string;
    expression: string;
    description: string | null;
    businessDefinition: string | null;
    synonyms: unknown;
  }[];
  glossary: {
    term: string;
    definition: string;
    synonyms: unknown;
  }[];
}

@Injectable()
export class SemanticModelsService {
  private readonly logger = new Logger(SemanticModelsService.name);
  private readonly listCacheTtlMs: number;
  private readonly getCacheTtlMs: number;
  private readonly llmContextCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: SEMANTIC_MODELS_LIST_CACHE_TTL_MS (default 300000 = 5 min). 0 disables.
    // Env: SEMANTIC_MODELS_GET_CACHE_TTL_MS (default 600000 = 10 min). 0 disables.
    // Env: SEMANTIC_MODELS_LLM_CONTEXT_CACHE_TTL_MS (default 300000 = 5 min). 0 disables.
    this.listCacheTtlMs = this.resolveTtl(
      'SEMANTIC_MODELS_LIST_CACHE_TTL_MS',
      5 * 60_000,
    );
    this.getCacheTtlMs = this.resolveTtl(
      'SEMANTIC_MODELS_GET_CACHE_TTL_MS',
      10 * 60_000,
    );
    this.llmContextCacheTtlMs = this.resolveTtl(
      'SEMANTIC_MODELS_LLM_CONTEXT_CACHE_TTL_MS',
      5 * 60_000,
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveTtl(envKey: string, defaultMs: number): number {
    const raw = this.config.get<string>(envKey);
    if (!raw) return defaultMs;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return defaultMs;
    return parsed;
  }

  private versionKey(orgId: string): string {
    return `semanticmodels:version:${orgId}`;
  }

  private getCacheKey(orgId: string, id: string): string {
    return `semanticmodels:get:${orgId}:${id}`;
  }

  private llmContextCacheKey(orgId: string, id: string): string {
    return `semanticmodels:llm-context:${orgId}:${id}`;
  }

  private listCacheKey(
    orgId: string,
    page: number,
    limit: number,
    version: number,
  ): string {
    return `semanticmodels:list:${orgId}:v${version}:p${page}:l${limit}`;
  }

  private async getVersion(orgId: string): Promise<number> {
    try {
      const v = await this.cache.get<number>(this.versionKey(orgId));
      return typeof v === 'number' ? v : 1;
    } catch {
      return 1;
    }
  }

  private async bumpVersion(orgId: string): Promise<void> {
    try {
      const key = this.versionKey(orgId);
      const current = (await this.cache.get<number>(key)) ?? 1;
      // 24h TTL — safely within Node's setTimeout 32-bit limit (~24.8 days).
      // A 365-day TTL would overflow and cause immediate expiry, silently
      // breaking version invalidation.
      await this.cache.set(key, current + 1, 24 * 60 * 60 * 1000);
      this.logger.debug(
        `Bumped semantic-models version for ${orgId} to ${current + 1}`,
      );
    } catch (err) {
      this.logger.warn(`Failed to bump version: ${String(err)}`);
    }
  }

  private async invalidateGetCache(orgId: string, id: string): Promise<void> {
    const key = this.getCacheKey(orgId, id);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  private async invalidateLlmContextCache(
    orgId: string,
    id: string,
  ): Promise<void> {
    const key = this.llmContextCacheKey(orgId, id);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Public invalidation hook — for cross-module use                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Invalidate the llmContext cache for a specific model. Call this from
   * MeasuresService when a measure is created/approved/revoked/updated for
   * that model (approved-measures-only context changes).
   *
   * For glossary changes affecting the whole org, either loop over models
   * or rely on the 5-min TTL.
   */
  async invalidateLlmContext(orgId: string, modelId: string): Promise<void> {
    await this.invalidateLlmContextCache(orgId, modelId);
  }

  /* ---------------------------------------------------------------------- */
  /* Direct DB read — for mutations and cache misses                        */
  /* ---------------------------------------------------------------------- */

  private async getDirect(orgId: string, id: string): Promise<SemanticModel> {
    const model = await this.prisma.semanticModel.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!model) throw new NotFoundException('Semantic model not found');
    return model;
  }

  /* ---------------------------------------------------------------------- */
  /* Read paths — cache-aside                                                */
  /* ---------------------------------------------------------------------- */

  async list(orgId: string, { page, limit }: PaginationDto) {
    // Normalize pagination to guard against NaN from non-numeric input.
    // Same values are used for the cache key and for the DB query — so
    // cache key → DB query mapping stays consistent.
    const normalizedPage = Math.max(1, Number(page) || 1);
    const normalizedLimit = Math.min(100, Math.max(1, Number(limit) || 25));

    let cacheKey: string | null = null;
    if (this.listCacheTtlMs > 0) {
      const version = await this.getVersion(orgId);
      cacheKey = this.listCacheKey(
        orgId,
        normalizedPage,
        normalizedLimit,
        version,
      );
      try {
        const cached = await this.cache.get<{
          items: SemanticModel[];
          total: number;
          page: number;
          limit: number;
        }>(cacheKey);
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`);
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${cacheKey} — loading from database`);
    }

    const where = { organizationId: orgId };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.semanticModel.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (normalizedPage - 1) * normalizedLimit,
        take: normalizedLimit,
      }),
      this.prisma.semanticModel.count({ where }),
    ]);

    const result = {
      items,
      total,
      page: normalizedPage,
      limit: normalizedLimit,
    };

    if (this.listCacheTtlMs > 0 && cacheKey) {
      try {
        await this.cache.set(cacheKey, result, this.listCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`);
      }
    }

    return result;
  }

  async get(orgId: string, id: string): Promise<SemanticModel> {
    if (this.getCacheTtlMs > 0) {
      const key = this.getCacheKey(orgId, id);
      try {
        const cached = await this.cache.get<SemanticModel>(key);
        if (cached) {
          this.logger.debug(`Cache HIT ${key}`);
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    const model = await this.getDirect(orgId, id);

    if (this.getCacheTtlMs > 0) {
      const key = this.getCacheKey(orgId, id);
      try {
        await this.cache.set(key, model, this.getCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return model;
  }

  /* ---------------------------------------------------------------------- */
  /* Write paths — mutations + cache invalidation                           */
  /* ---------------------------------------------------------------------- */

  async create(
    orgId: string,
    actorId: string,
    dto: CreateSemanticModelDto,
  ) {
    const model = await this.prisma.semanticModel.create({
      data: { ...dto, organizationId: orgId },
    });

    await this.bumpVersion(orgId);

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'semantic_model.create',
      entity: 'semantic_model',
      entityId: model.id,
    });
    return model;
  }

  async update(
    orgId: string,
    actorId: string,
    id: string,
    dto: UpdateSemanticModelDto,
  ) {
    // Direct DB read for the guard — do not use cached `get` here to avoid
    // acting on a stale row after concurrent modification/deletion.
    await this.getDirect(orgId, id);

    const model = await this.prisma.semanticModel.update({
      where: { id },
      data: dto,
    });

    await Promise.all([
      this.bumpVersion(orgId),
      this.invalidateGetCache(orgId, id),
      this.invalidateLlmContextCache(orgId, id),
    ]);

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'semantic_model.update',
      entity: 'semantic_model',
      entityId: id,
      metadata: { ...dto },
    });
    return model;
  }

  async approve(orgId: string, actorId: string, id: string) {
    await this.getDirect(orgId, id);

    const model = await this.prisma.semanticModel.update({
      where: { id },
      data: { status: 'APPROVED', version: { increment: 1 } },
    });

    await Promise.all([
      this.bumpVersion(orgId),
      this.invalidateGetCache(orgId, id),
      this.invalidateLlmContextCache(orgId, id),
    ]);

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'semantic_model.approve',
      entity: 'semantic_model',
      entityId: id,
    });
    return model;
  }

  async remove(orgId: string, actorId: string, id: string) {
    await this.getDirect(orgId, id);

    await this.prisma.semanticModel.delete({ where: { id } });

    await Promise.all([
      this.bumpVersion(orgId),
      this.invalidateGetCache(orgId, id),
      this.invalidateLlmContextCache(orgId, id),
    ]);

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'semantic_model.delete',
      entity: 'semantic_model',
      entityId: id,
    });
  }

  /**
   * LLM-ready view: ONLY approved measures + the org glossary.
   * This is what the MCP layer will consume (approved-measures-only guardrail).
   *
   * Cached with 5-min TTL. Cross-module changes (measure approve/revoke,
   * glossary edit) rely on TTL for consistency — or call
   * `invalidateLlmContext(orgId, modelId)` from the relevant service.
   */
  async llmContext(orgId: string, id: string): Promise<LlmContextResponse> {
    if (this.llmContextCacheTtlMs > 0) {
      const key = this.llmContextCacheKey(orgId, id);
      try {
        const cached = await this.cache.get<LlmContextResponse>(key);
        if (cached) {
          this.logger.debug(`Cache HIT ${key}`);
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    const model = await this.getDirect(orgId, id);

    const [measures, glossary] = await Promise.all([
      this.prisma.measure.findMany({
        where: {
          semanticModelId: id,
          organizationId: orgId,
          approved: true,
        },
        select: {
          name: true,
          expression: true,
          description: true,
          businessDefinition: true,
          synonyms: true,
        },
      }),
      this.prisma.glossaryTerm.findMany({
        where: { organizationId: orgId },
        select: { term: true, definition: true, synonyms: true },
      }),
    ]);

    const response: LlmContextResponse = {
      model: { id: model.id, name: model.name, version: model.version },
      measures,
      glossary,
    };

    if (this.llmContextCacheTtlMs > 0) {
      const key = this.llmContextCacheKey(orgId, id);
      try {
        await this.cache.set(key, response, this.llmContextCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return response;
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
