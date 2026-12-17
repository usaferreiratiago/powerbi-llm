import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateGoldenQuestionDto,
  EvaluateGoldenQuestionDto,
  GoldenQuestionPriorityValue,
  GoldenQuestionQueryDto,
  GoldenQuestionRecord,
  ImportGoldenQuestionsCsvDto,
  UpdateGoldenQuestionDto,
} from './dto/goldenquestions.dto';

export const DEFAULT_GOLDEN_QUESTIONS_CSV = `category,question,expected_answer_hint,target_tables,target_measures,tags,priority
KPIs & Metrics,What is the total Net Revenue for the current fiscal year?,Sum of net revenue after returns and discounts filtered by fiscal year,FactSales,NetRevenue,"kpi,revenue,fiscal-year",HIGH
KPIs & Metrics,How does Gross Margin compare to the prior period?,Compare current vs prior period gross margin percentage and variance,FactSales,GrossMargin,"kpi,margin,comparison",HIGH
Customer Analytics,Who are the top 10 customers by lifetime value?,Rank top 10 customers by LTV measure and show key attributes,DimCustomer,CustomerLTV,"customers,ltv,ranking",MEDIUM
Governance & TMDL,Which measures lack business definitions or descriptions?,List measures missing description or businessDefinition in the semantic model,FactSales,ALL,"governance,tmdl,quality",HIGH
Operations & Trends,What is the monthly trend of active orders over the last 12 months?,Monthly order count time series across the trailing 12 months,FactOrders,OrderCount,"orders,trend,time-series",MEDIUM`;

type GoldenQuestionRow = {
  id: string;
  organizationId: string;
  semanticModelId: string | null;
  category: string;
  question: string;
  expectedAnswerHint: string | null;
  targetTables: unknown;
  targetMeasures: unknown;
  tags: unknown;
  priority: string;
  lastAiAnswer: string | null;
  lastAiProvider: string | null;
  lastAiEvaluatedAt: Date | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class GoldenQuestionsService {
  private readonly logger = new Logger(GoldenQuestionsService.name);
  private readonly listCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: GOLDENQ_LIST_CACHE_TTL_MS (default 300000 = 5 min). 0 disables caching.
    this.listCacheTtlMs = this.resolveListCacheTtl();
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveListCacheTtl(): number {
    const raw = this.config.get<string>('GOLDENQ_LIST_CACHE_TTL_MS');
    if (!raw) return 5 * 60 * 1000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000;
    return parsed;
  }

  private listCacheKey(orgId: string): string {
    return `goldenq:list:${orgId}`;
  }

  private async invalidateListCache(orgId: string): Promise<void> {
    const key = this.listCacheKey(orgId);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Read path                                                              */
  /* ---------------------------------------------------------------------- */

  async list(
    organizationId: string,
    query?: GoldenQuestionQueryDto,
  ): Promise<GoldenQuestionRecord[]> {
    await this.ensureOrganizationExists(organizationId);

    const shouldSeed = query?.seedDefaults ?? true;

    // seedDefaults: false — bypass cache entirely. This is the rare path
    // where the caller explicitly opts out of auto-seeding; the DB state
    // as-is may legitimately differ from a previously cached seeded view.
    if (!shouldSeed) {
      const rows = (await this.prisma.goldenQuestion.findMany({
        where: { organizationId },
        orderBy: [{ createdAt: 'asc' }],
      })) as GoldenQuestionRow[];
      const records = rows.map((row) => this.mapRow(row));
      return this.applyFilters(records, query);
    }

    const key = this.listCacheKey(organizationId);

    // Cache-aside read
    if (this.listCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<GoldenQuestionRecord[]>(key);
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (${cached.length} question${cached.length === 1 ? '' : 's'})`,
          );
          return this.applyFilters(cached, query);
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    // Seeding is idempotent (only creates default questions that don't exist)
    await this.seedFromCsvContent(
      organizationId,
      DEFAULT_GOLDEN_QUESTIONS_CSV,
      undefined,
      false,
    );

    const rows = (await this.prisma.goldenQuestion.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: 'asc' }],
    })) as GoldenQuestionRow[];

    const records = rows.map((row) => this.mapRow(row));

    if (this.listCacheTtlMs > 0) {
      try {
        await this.cache.set(key, records, this.listCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return this.applyFilters(records, query);
  }

  private applyFilters(
    records: GoldenQuestionRecord[],
    query?: GoldenQuestionQueryDto,
  ): GoldenQuestionRecord[] {
    let filtered = records;

    if (query?.category) {
      filtered = filtered.filter((item) => item.category === query.category);
    }
    if (query?.priority) {
      filtered = filtered.filter((item) => item.priority === query.priority);
    }

    const search = query?.search?.trim().toLowerCase();
    if (!search) return filtered;

    return filtered.filter((item) =>
      [
        item.question,
        item.category,
        item.expectedAnswerHint ?? '',
        item.tags.join(' '),
        item.targetTables.join(' '),
        item.targetMeasures.join(' '),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search),
    );
  }

  async getById(
    organizationId: string,
    id: string,
  ): Promise<GoldenQuestionRecord> {
    await this.ensureOrganizationExists(organizationId);

    // Try cached list first (read-only; no seeding side effect)
    const key = this.listCacheKey(organizationId);
    if (this.listCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<GoldenQuestionRecord[]>(key);
        if (cached) {
          const found = cached.find((q) => q.id === id);
          if (found) {
            this.logger.debug(`Cache HIT ${key} for id=${id}`);
            return found;
          }
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
    }

    // Fallback: direct DB read (cache miss, or ID not in cached list)
    const row = await this.findRowDirect(organizationId, id);
    if (!row) {
      throw new NotFoundException(`Golden question "${id}" was not found.`);
    }
    return this.mapRow(row);
  }

  /**
   * Direct DB read used by mutation methods. Bypasses cache to guarantee the
   * "existing" snapshot reflects the current DB state — critical for
   * partial-update merges and conflict checks.
   */
  private async findRowDirect(
    organizationId: string,
    id: string,
  ): Promise<GoldenQuestionRow | null> {
    return (await this.prisma.goldenQuestion.findFirst({
      where: { id, organizationId },
    })) as GoldenQuestionRow | null;
  }

  /* ---------------------------------------------------------------------- */
  /* Write path                                                             */
  /* ---------------------------------------------------------------------- */

  async create(
    organizationId: string,
    dto: CreateGoldenQuestionDto,
    actorId?: string,
  ): Promise<GoldenQuestionRecord> {
    await this.ensureOrganizationExists(organizationId);

    const normalizedQuestion = dto.question.trim();
    if (!normalizedQuestion) {
      throw new BadRequestException('Question text is required.');
    }

    const existing = await this.prisma.goldenQuestion.findUnique({
      where: {
        organizationId_question: {
          organizationId,
          question: normalizedQuestion,
        },
      },
    });

    if (existing) {
      throw new ConflictException(
        `A golden question with text "${normalizedQuestion}" already exists in this organization.`,
      );
    }

    const created = (await this.prisma.goldenQuestion.create({
      data: {
        organizationId,
        semanticModelId: dto.semanticModelId ?? null,
        category: dto.category?.trim() || 'General',
        question: normalizedQuestion,
        expectedAnswerHint: dto.expectedAnswerHint?.trim() || null,
        targetTables: dto.targetTables ?? [],
        targetMeasures: dto.targetMeasures ?? [],
        tags: dto.tags ?? [],
        priority: dto.priority ?? 'MEDIUM',
        isActive: dto.isActive ?? true,
      },
    })) as GoldenQuestionRow;

    await this.invalidateListCache(organizationId);

    await this.writeAuditLog(
      organizationId,
      actorId,
      'golden_question.create',
      created.id,
      { question: created.question, category: created.category },
    );

    return this.mapRow(created);
  }

  async update(
    organizationId: string,
    id: string,
    dto: UpdateGoldenQuestionDto,
    actorId?: string,
  ): Promise<GoldenQuestionRecord> {
    await this.ensureOrganizationExists(organizationId);

    // Direct DB read — do NOT use getById (which may serve a stale cached
    // row). The `existing.question` value drives the conflict-check skip
    // condition below; a stale value could silently bypass the check.
    const existing = await this.findRowDirect(organizationId, id);
    if (!existing) {
      throw new NotFoundException(`Golden question "${id}" was not found.`);
    }

    const nextQuestion =
      dto.question !== undefined ? dto.question.trim() : existing.question;
    if (!nextQuestion) {
      throw new BadRequestException('Question text cannot be empty.');
    }

    if (nextQuestion !== existing.question) {
      const duplicate = await this.prisma.goldenQuestion.findUnique({
        where: {
          organizationId_question: {
            organizationId,
            question: nextQuestion,
          },
        },
      });
      if (duplicate && duplicate.id !== id) {
        throw new ConflictException(
          `A golden question with text "${nextQuestion}" already exists in this organization.`,
        );
      }
    }

    const updated = (await this.prisma.goldenQuestion.update({
      where: { id },
      data: {
        ...(dto.semanticModelId !== undefined
          ? { semanticModelId: dto.semanticModelId }
          : {}),
        ...(dto.category !== undefined
          ? { category: dto.category.trim() || 'General' }
          : {}),
        question: nextQuestion,
        ...(dto.expectedAnswerHint !== undefined
          ? { expectedAnswerHint: dto.expectedAnswerHint?.trim() || null }
          : {}),
        ...(dto.targetTables !== undefined
          ? { targetTables: dto.targetTables }
          : {}),
        ...(dto.targetMeasures !== undefined
          ? { targetMeasures: dto.targetMeasures }
          : {}),
        ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    })) as GoldenQuestionRow;

    await this.invalidateListCache(organizationId);

    await this.writeAuditLog(
      organizationId,
      actorId,
      'golden_question.update',
      updated.id,
      { question: updated.question, priority: updated.priority },
    );

    return this.mapRow(updated);
  }

  async remove(
    organizationId: string,
    id: string,
    actorId?: string,
  ): Promise<void> {
    await this.ensureOrganizationExists(organizationId);

    const existing = await this.findRowDirect(organizationId, id);
    if (!existing) {
      throw new NotFoundException(`Golden question "${id}" was not found.`);
    }

    await this.prisma.goldenQuestion.delete({ where: { id } });

    await this.invalidateListCache(organizationId);

    await this.writeAuditLog(
      organizationId,
      actorId,
      'golden_question.delete',
      id,
      { question: existing.question },
    );
  }

  async importCsv(
    organizationId: string,
    dto: ImportGoldenQuestionsCsvDto,
    actorId?: string,
  ): Promise<{ importedCount: number; items: GoldenQuestionRecord[] }> {
    await this.ensureOrganizationExists(organizationId);
    const items = await this.seedFromCsvContent(
      organizationId,
      dto.csvContent,
      dto.semanticModelId ?? null,
      true,
    );

    await this.invalidateListCache(organizationId);

    await this.writeAuditLog(
      organizationId,
      actorId,
      'golden_question.import_csv',
      null,
      { importedCount: items.length },
    );

    return { importedCount: items.length, items };
  }

  async evaluateWithAi(
    organizationId: string,
    id: string,
    dto: EvaluateGoldenQuestionDto,
    actorId?: string,
  ): Promise<GoldenQuestionRecord> {
    await this.ensureOrganizationExists(organizationId);

    // Direct DB read — the AI evaluation is expensive; correctness (using
    // the current question text) matters more than the ~5ms DB read cost.
    const existingRow = await this.findRowDirect(organizationId, id);
    if (!existingRow) {
      throw new NotFoundException(`Golden question "${id}" was not found.`);
    }
    const questionRecord = this.mapRow(existingRow);

    const [glossaryTerms, measures, tmdlDocs, activeAiConfig] =
      (await Promise.all([
        this.prisma.glossaryTerm.findMany({ where: { organizationId } }),
        this.prisma.measure.findMany({
          where: {
            organizationId,
            ...(questionRecord.semanticModelId
              ? { semanticModelId: questionRecord.semanticModelId }
              : {}),
          },
          take: 30,
        }),
        this.prisma.tmdlDocument.findMany({
          where: { organizationId },
          take: 10,
        }),
        this.prisma.aiProviderConfig.findFirst({
          where: { organizationId, isActive: true },
          orderBy: { updatedAt: 'desc' },
        }),
      ])) as [
        { term: string; definition: string }[],
        { name: string; expression: string }[],
        { tableName: string | null; name: string }[],
        {
          provider: string;
          model: string;
          keyHint: string | null;
          temperature: number;
        } | null,
      ];

    const contextSummary = [
      `Target Tables: ${questionRecord.targetTables.join(', ') || 'Any'}`,
      `Target Measures: ${questionRecord.targetMeasures.join(', ') || 'Any'}`,
      `Expected Answer Hint: ${questionRecord.expectedAnswerHint || 'None'}`,
      glossaryTerms.length > 0
        ? `Glossary Terms: ${glossaryTerms
            .map((g) => `${g.term} (${g.definition})`)
            .join('; ')}`
        : null,
      measures.length > 0
        ? `Semantic Measures: ${measures
            .map((m) => `${m.name} = ${m.expression}`)
            .join(' | ')}`
        : null,
      tmdlDocs.length > 0
        ? `TMDL Tables: ${tmdlDocs
            .map((d) => d.tableName || d.name)
            .join(', ')}`
        : null,
      dto.additionalContext ? `Extra Context: ${dto.additionalContext}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    let answerText: string | null = null;
    let providerLabel = 'HEURISTIC_SEMANTIC_EVALUATOR';

    const shouldCallOpenAi =
      (dto.useAi ?? true) &&
      (process.env.OPENAI_API_KEY?.trim() ||
        (activeAiConfig?.provider === 'OPENAI' && activeAiConfig?.keyHint));

    if (shouldCallOpenAi && process.env.OPENAI_API_KEY?.trim()) {
      const aiResponse = await this.tryOpenAiAnswer(
        questionRecord.question,
        contextSummary,
        activeAiConfig?.model || process.env.OPENAI_MODEL || 'gpt-4.1-mini',
        activeAiConfig?.temperature ?? 0.2,
      );
      if (aiResponse) {
        answerText = aiResponse;
        providerLabel = `OPENAI:${activeAiConfig?.model || process.env.OPENAI_MODEL || 'gpt-4.1-mini'}`;
      }
    }

    if (!answerText) {
      answerText = this.buildHeuristicEvaluation(
        questionRecord,
        contextSummary,
      );
    }

    const updated = (await this.prisma.goldenQuestion.update({
      where: { id },
      data: {
        lastAiAnswer: answerText,
        lastAiProvider: providerLabel,
        lastAiEvaluatedAt: new Date(),
      },
    })) as GoldenQuestionRow;

    await this.invalidateListCache(organizationId);

    await this.writeAuditLog(
      organizationId,
      actorId,
      'golden_question.evaluate',
      updated.id,
      { provider: providerLabel },
    );

    return this.mapRow(updated);
  }

  /* ---------------------------------------------------------------------- */
  /* Unchanged helpers                                                      */
  /* ---------------------------------------------------------------------- */

  private async tryOpenAiAnswer(
    question: string,
    contextSummary: string,
    model: string,
    temperature: number,
  ): Promise<string | null> {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) return null;

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature,
          messages: [
            {
              role: 'system',
              content:
                'You are a Microsoft Fabric and Power BI semantic modeling governance assistant. Provide a clear, concise, actionable evaluation and DAX/TMDL guidance for the golden question.',
            },
            {
              role: 'user',
              content: `Question: ${question}\n\nSemantic Context:\n${contextSummary}`,
            },
          ],
        }),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return json.choices?.[0]?.message?.content?.trim() || null;
    } catch (err) {
      this.logger.warn(
        `Golden question AI evaluation fallback: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private buildHeuristicEvaluation(
    item: GoldenQuestionRecord,
    contextSummary: string,
  ): string {
    const tablesText =
      item.targetTables.length > 0
        ? item.targetTables.join(', ')
        : 'semantic tables';
    const measuresText =
      item.targetMeasures.length > 0
        ? item.targetMeasures.join(', ')
        : 'relevant semantic measures';
    const hintText =
      item.expectedAnswerHint ||
      'Verify measure definitions, filter context, and glossary alignment.';

    return [
      `Evaluation for "${item.question}" [${item.category} | ${item.priority}]:`,
      `- Expected guidance: ${hintText}`,
      `- Grounded targets: tables (${tablesText}), measures (${measuresText}).`,
      `- Context evaluated:\n${contextSummary}`,
    ].join('\n');
  }

  private async seedFromCsvContent(
    organizationId: string,
    csvContent: string,
    semanticModelId: string | null | undefined,
    overwriteExisting: boolean,
  ): Promise<GoldenQuestionRecord[]> {
    const rows = this.parseCsvRows(csvContent);
    if (rows.length === 0) {
      throw new BadRequestException('CSV content has no valid rows.');
    }

    const results: GoldenQuestionRecord[] = [];

    for (const row of rows) {
      const question = row.question?.trim();
      if (!question) continue;

      const category = row.category?.trim() || 'General';
      const expectedAnswerHint = row.expected_answer_hint?.trim() || null;
      const targetTables = this.splitPipeOrComma(row.target_tables);
      const targetMeasures = this.splitPipeOrComma(row.target_measures);
      const tags = this.splitPipeOrComma(row.tags);
      const priority = this.normalizePriority(row.priority);

      const existing = (await this.prisma.goldenQuestion.findUnique({
        where: {
          organizationId_question: {
            organizationId,
            question,
          },
        },
      })) as GoldenQuestionRow | null;

      if (!existing) {
        const created = (await this.prisma.goldenQuestion.create({
          data: {
            organizationId,
            ...(semanticModelId ? { semanticModelId } : {}),
            category,
            question,
            expectedAnswerHint,
            targetTables,
            targetMeasures,
            tags,
            priority,
            isActive: true,
          },
        })) as GoldenQuestionRow;
        results.push(this.mapRow(created));
      } else if (overwriteExisting) {
        const updated = (await this.prisma.goldenQuestion.update({
          where: { id: existing.id },
          data: {
            ...(semanticModelId !== undefined ? { semanticModelId } : {}),
            category,
            expectedAnswerHint,
            targetTables,
            targetMeasures,
            tags,
            priority,
          },
        })) as GoldenQuestionRow;
        results.push(this.mapRow(updated));
      } else {
        results.push(this.mapRow(existing));
      }
    }

    return results;
  }

  private parseCsvRows(csvContent: string): Record<string, string>[] {
    const lines: string[] = [];
    let current = '';
    let inQuotes = false;

    const normalized = csvContent.replace(/\r\n/g, '\n');
    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized[i];
      if (ch === '"') {
        if (inQuotes && normalized[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === '\n' && !inQuotes) {
        if (current.trim()) lines.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) lines.push(current);
    if (lines.length < 2) return [];

    const headers = this.splitCsvLine(lines[0]).map((h) => h.trim());
    const parsedRows: Record<string, string>[] = [];

    for (let i = 1; i < lines.length; i += 1) {
      const cells = this.splitCsvLine(lines[i]);
      const obj: Record<string, string> = {};
      headers.forEach((header, idx) => {
        obj[header] = (cells[idx] ?? '').trim();
      });
      parsedRows.push(obj);
    }

    return parsedRows;
  }

  private splitCsvLine(line: string): string[] {
    const out: string[] = [];
    let buf = '';
    let quoted = false;

    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') {
          buf += '"';
          i += 1;
        } else {
          quoted = !quoted;
        }
      } else if (ch === ',' && !quoted) {
        out.push(buf);
        buf = '';
      } else {
        buf += ch;
      }
    }
    out.push(buf);
    return out;
  }

  private splitPipeOrComma(raw?: string): string[] {
    if (!raw?.trim()) return [];
    return raw
      .split(/[|,]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  private normalizePriority(raw?: string): GoldenQuestionPriorityValue {
    const upper = (raw ?? '').trim().toUpperCase();
    if (
      upper === 'LOW' ||
      upper === 'MEDIUM' ||
      upper === 'HIGH' ||
      upper === 'CRITICAL'
    ) {
      return upper;
    }
    return 'MEDIUM';
  }

  private async ensureOrganizationExists(
    organizationId: string,
  ): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!org) {
      throw new NotFoundException(
        `Organization "${organizationId}" was not found.`,
      );
    }
  }

  private async writeAuditLog(
    organizationId: string,
    actorId: string | undefined,
    action: string,
    entityId: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        actorId: actorId ?? null,
        action,
        entity: 'golden_question',
        entityId,
        metadata: metadata as object,
      },
    });
  }

  private mapRow(row: GoldenQuestionRow): GoldenQuestionRecord {
    return {
      id: row.id,
      organizationId: row.organizationId,
      semanticModelId: row.semanticModelId,
      category: row.category,
      question: row.question,
      expectedAnswerHint: row.expectedAnswerHint,
      targetTables: Array.isArray(row.targetTables)
        ? (row.targetTables as string[])
        : [],
      targetMeasures: Array.isArray(row.targetMeasures)
        ? (row.targetMeasures as string[])
        : [],
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      priority: this.normalizePriority(row.priority),
      lastAiAnswer: row.lastAiAnswer,
      lastAiProvider: row.lastAiProvider,
      lastAiEvaluatedAt: row.lastAiEvaluatedAt
        ? row.lastAiEvaluatedAt.toISOString()
        : null,
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
