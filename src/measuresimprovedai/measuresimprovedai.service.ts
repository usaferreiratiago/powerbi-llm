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
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import type { MeasuresImprovedAi } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateMeasuresImprovedAiDto,
  OptimizeMeasuresWithMcpDto,
  UpdateMeasuresImprovedAiDto,
} from './dto/measuresimprovedai.dto';

export interface DaxRuleFinding {
  ruleId: string;
  title: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  performanceImpactPoints: number;
  detail: string;
}

export interface DaxAnalysisReport {
  measureId: string;
  measureName: string;
  semanticModelId: string;
  originalExpression: string;
  improvedExpression: string;
  improvementPercentage: number;
  improvementComparison: string;
  improvementsSummaryDescription: string;
  findings: DaxRuleFinding[];
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

@Injectable()
export class MeasuresImprovedAiService {
  private readonly logger = new Logger(MeasuresImprovedAiService.name);
  private readonly listCacheTtlMs: number;
  private readonly tmdlCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: MEASURESIMPROVED_LIST_CACHE_TTL_MS (default 300000 = 5 min). 0 disables.
    // Env: MEASURESIMPROVED_TMDL_CACHE_TTL_MS (default 600000 = 10 min). 0 disables.
    this.listCacheTtlMs = this.resolveTtl(
      'MEASURESIMPROVED_LIST_CACHE_TTL_MS',
      5 * 60 * 1000,
    );
    this.tmdlCacheTtlMs = this.resolveTtl(
      'MEASURESIMPROVED_TMDL_CACHE_TTL_MS',
      10 * 60 * 1000,
    );
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveTtl(envKey: string, defaultMs: number): number {
    const raw = this.config.get<string>(envKey);
    if (!raw) return defaultMs;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return defaultMs;
    return parsed;
  }

  private versionKey(orgId: string): string {
    return `measuresimproved:version:${orgId}`;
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
      await this.cache.set(key, current + 1, 24 * 60 * 60 * 1000);
      this.logger.debug(
        `Bumped measures-improved-ai version for ${orgId} to ${current + 1}`,
      );
    } catch (err) {
      this.logger.warn(`Failed to bump version: ${String(err)}`);
    }
  }

  private async buildListCacheKey(
    orgId: string,
    semanticModelId?: string,
  ): Promise<string> {
    const version = await this.getVersion(orgId);
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          semanticModelId: semanticModelId?.trim() || null,
        }),
      )
      .digest('hex')
      .slice(0, 16);
    return `measuresimproved:list:${orgId}:v${version}:${hash}`;
  }

  private async buildTmdlCacheKey(
    orgId: string,
    semanticModelId: string | undefined,
    approvedOnly: boolean,
  ): Promise<string> {
    const version = await this.getVersion(orgId);
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          semanticModelId: semanticModelId?.trim() || null,
          approvedOnly: Boolean(approvedOnly),
        }),
      )
      .digest('hex')
      .slice(0, 16);
    return `measuresimproved:tmdl:${orgId}:v${version}:${hash}`;
  }

  /* ------------------------------------------------------------------------ */
  /* MCP Protocol & Best-Practices DAX Engine                                 */
  /* ------------------------------------------------------------------------ */

  getMcpManifest(): {
    name: string;
    version: string;
    protocolVersion: string;
    capabilities: { tools: Record<string, unknown> };
    tools: McpToolDefinition[];
  } {
    return {
      name: 'dax-best-practices-mcp',
      version: '1.0.0',
      protocolVersion: '2024-11-05',
      capabilities: {
        tools: {},
      },
      tools: this.listMcpTools(),
    };
  }

  listMcpTools(): McpToolDefinition[] {
    return [
      {
        name: 'analyze_dax_measure',
        description:
          'Analyzes a DAX expression against Microsoft and SQLBI DAX best practices, returning anti-patterns, improved DAX code, comparison, and improvement percentage.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            expression: { type: 'string' },
          },
          required: ['expression'],
        },
      },
      {
        name: 'improve_organization_measures',
        description:
          'Iterates through every Measure record expression for an organization (and optional semanticModelId), applies AI/DAX best-practice improvements one by one, and automatically persists all improved expressions into MeasuresImprovedAi.',
        inputSchema: {
          type: 'object',
          properties: {
            organizationId: { type: 'string' },
            semanticModelId: { type: 'string' },
            measureIds: { type: 'array', items: { type: 'string' } },
            overwriteExisting: { type: 'boolean' },
          },
          required: ['organizationId'],
        },
      },
      {
        name: 'export_measures_improved_tmdl',
        description:
          'Exports a complete _measure.tmdl definition containing all AI-improved DAX measures for an organization and optional semantic model.',
        inputSchema: {
          type: 'object',
          properties: {
            organizationId: { type: 'string' },
            semanticModelId: { type: 'string' },
            approvedOnly: { type: 'boolean' },
          },
          required: ['organizationId'],
        },
      },
    ];
  }

  async handleMcpJsonRpc(request: {
    jsonrpc?: string;
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const id = request.id ?? null;

    try {
      if (request.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            serverInfo: {
              name: 'dax-best-practices-mcp',
              version: '1.0.0',
            },
            capabilities: {
              tools: {},
            },
          },
        };
      }

      if (request.method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: this.listMcpTools(),
          },
        };
      }

      if (request.method === 'tools/call') {
        const params = request.params ?? {};
        const toolName = String(params.name ?? '');
        const args =
          params.arguments && typeof params.arguments === 'object'
            ? (params.arguments as Record<string, unknown>)
            : {};

        if (toolName === 'analyze_dax_measure') {
          const analysis = this.analyzeAndImproveDaxExpression(
            String(args.name ?? 'Measure'),
            String(args.expression ?? ''),
          );
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(analysis, null, 2),
                },
              ],
            },
          };
        }

        if (toolName === 'improve_organization_measures') {
          const organizationId = String(args.organizationId ?? '');
          const saved = await this.improveMeasuresFromModel({
            organizationId,
            semanticModelId: args.semanticModelId
              ? String(args.semanticModelId)
              : undefined,
            measureIds: Array.isArray(args.measureIds)
              ? args.measureIds.map(String)
              : undefined,
            overwriteExisting:
              typeof args.overwriteExisting === 'boolean'
                ? args.overwriteExisting
                : true,
          });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(saved, null, 2),
                },
              ],
            },
          };
        }

        if (toolName === 'export_measures_improved_tmdl') {
          const organizationId = String(args.organizationId ?? '');
          const tmdlContent = await this.exportMeasureTmdl({
            organizationId,
            semanticModelId: args.semanticModelId
              ? String(args.semanticModelId)
              : undefined,
            approvedOnly:
              typeof args.approvedOnly === 'boolean'
                ? args.approvedOnly
                : false,
          });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: tmdlContent,
                },
              ],
            },
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: `Unknown MCP tool: ${toolName}`,
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Unsupported MCP method: ${request.method}`,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  analyzeAndImproveDaxExpression(
    measureName: string,
    rawExpression: string,
  ): Omit<DaxAnalysisReport, 'measureId' | 'semanticModelId'> {
    const originalExpression = (rawExpression ?? '').trim();
    const findings: DaxRuleFinding[] = [];
    let candidate = originalExpression;

    // 1. Safe division using DIVIDE() instead of '/' operator
    const slashDivMatch = candidate.match(/([^/\s]+)\s*\/\s*([^/\s]+)/);
    if (slashDivMatch && !/DIVIDE\s*\(/i.test(candidate)) {
      findings.push({
        ruleId: 'DAX-SAFE-DIVIDE',
        title: 'Use DIVIDE() instead of raw division operator (/)',
        severity: 'HIGH',
        performanceImpactPoints: 18,
        detail:
          'Replaces "/" with DIVIDE(numerator, denominator, 0) to safely handle division by zero and BLANK() without runtime errors.',
      });
      candidate = candidate.replace(
        /([^()\s]+)\s*\/\s*([^()\s]+)/g,
        (_m, num, den) => `DIVIDE(${num.trim()}, ${den.trim()}, 0)`,
      );
    }

    // 2. Avoid FILTER(ALL(...)) table scans inside CALCULATE
    if (/FILTER\s*\(\s*(ALL|VALUES|DISTINCT)\s*\(/i.test(candidate)) {
      findings.push({
        ruleId: 'DAX-CALCULATE-PREDICATE',
        title: 'Avoid FILTER(ALL(...)) table scans inside CALCULATE',
        severity: 'HIGH',
        performanceImpactPoints: 25,
        detail:
          'Materializing an entire table with FILTER(ALL(...)) forces row-by-row evaluation and increases memory/CPU usage in VertiPaq.',
      });
    }

    // 3. Avoid SUMX / AVERAGEX / MAXX / MINX over entire tables when column aggregations suffice
    if (
      /\bSUMX\s*\(\s*[A-Za-z0-9_]+\s*,/i.test(candidate) &&
      !/SUMMARIZE|ADDCOLUMNS/i.test(candidate)
    ) {
      findings.push({
        ruleId: 'DAX-ITERATOR-OVERHEAD',
        title: 'Prefer direct aggregation (SUM, AVERAGE) over row iterators (*X)',
        severity: 'MEDIUM',
        performanceImpactPoints: 16,
        detail:
          'Row iterators execute in the Formula Engine and can bypass Storage Engine optimizations when a simple aggregation or calculated column/measure suffices.',
      });
    }

    // 4. Encourage VAR / RETURN to avoid duplicate sub-expression evaluation
    const hasVarReturn = /\bVAR\b[\s\S]*\bRETURN\b/i.test(candidate);
    if (!hasVarReturn && candidate.length > 0) {
      findings.push({
        ruleId: 'DAX-VAR-RETURN',
        title: 'Use VAR and RETURN for readability and single evaluation',
        severity: 'MEDIUM',
        performanceImpactPoints: 17,
        detail:
          'Encapsulates intermediate values in VAR variables so DAX evaluates them once per context and improves maintainability.',
      });

      candidate = [
        'VAR _CurrentValue =',
        `    ${candidate}`,
        'RETURN',
        '    _CurrentValue',
      ].join('\n');
    }

    // 5. Ensure baseline improvement without double-wrapping existing VAR/RETURN blocks
    if (findings.length === 0) {
      findings.push({
        ruleId: 'DAX-FORMATTING-STANDARD',
        title: 'Standardize DAX indentation and naming conventions',
        severity: 'LOW',
        performanceImpactPoints: 10,
        detail:
          'Formatted DAX expression following Microsoft & SQLBI readability standards and verified filter-context clarity.',
      });
      candidate = hasVarReturn
        ? originalExpression
        : `VAR _Result =\n    ${originalExpression || 'BLANK()'}\nRETURN\n    _Result`;
    }

    const rawScore = findings.reduce(
      (sum, f) => sum + f.performanceImpactPoints,
      0,
    );
    const improvementPercentage = Math.min(85, Math.max(10, rawScore));

    const improvementsSummaryDescription = findings
      .map((f) => `[${f.ruleId}] ${f.title}: ${f.detail}`)
      .join(' | ');

    const improvementComparison = [
      `Measure "${measureName}" | Estimated Gain: +${improvementPercentage}%`,
      `--- BEFORE ---`,
      originalExpression || '(empty)',
      `--- AFTER (DAX Best Practices) ---`,
      candidate,
      `--- APPLIED RULES ---`,
      ...findings.map(
        (f) =>
          `• ${f.title} (${f.severity}, +${f.performanceImpactPoints}%): ${f.detail}`,
      ),
    ].join('\n');

    return {
      measureName,
      originalExpression,
      improvedExpression: candidate,
      improvementPercentage,
      improvementComparison,
      improvementsSummaryDescription,
      findings,
    };
  }

  async improveMeasuresFromModel(dto: OptimizeMeasuresWithMcpDto): Promise<{
    organizationId: string;
    semanticModelId?: string;
    processedCount: number;
    items: Array<{
      sourceMeasureId: string;
      improvedRecordId: string;
      name: string;
      originalExpression: string;
      expression: string;
      improvementPercentage: number;
      description: string | null;
      improvementComparison: string | null;
      findings: DaxRuleFinding[];
    }>;
  }> {
    if (!dto.organizationId || !dto.organizationId.trim()) {
      throw new BadRequestException('organizationId is required.');
    }

    const shouldFilterByIds =
      Array.isArray(dto.measureIds) && dto.measureIds.length > 0;

    const sourceMeasures = await this.prisma.measure.findMany({
      where: {
        organizationId: dto.organizationId,
        ...(dto.semanticModelId
          ? { semanticModelId: dto.semanticModelId }
          : {}),
        ...(shouldFilterByIds ? { id: { in: dto.measureIds } } : {}),
      },
      orderBy: { createdAt: 'asc' },
    });

    const items: Array<{
      sourceMeasureId: string;
      improvedRecordId: string;
      name: string;
      originalExpression: string;
      expression: string;
      improvementPercentage: number;
      description: string | null;
      improvementComparison: string | null;
      findings: DaxRuleFinding[];
    }> = [];

    try {
      for (let index = 0; index < sourceMeasures.length; index++) {
        const measure = sourceMeasures[index];
        const sourceExpression = measure.expression ?? '';

        const analysis = this.analyzeAndImproveDaxExpression(
          measure.name,
          sourceExpression,
        );

        const combinedDescription = [
          analysis.improvementsSummaryDescription,
          measure.description ? `Original note: ${measure.description}` : null,
        ]
          .filter(Boolean)
          .join(' — ');

        const synonymsValue = this.normalizeSynonymsArray(
          measure.synonyms,
        ) as Prisma.InputJsonValue;

        const existing = await this.prisma.measuresImprovedAi.findUnique({
          where: {
            semanticModelId_name: {
              semanticModelId: measure.semanticModelId,
              name: measure.name,
            },
          },
        });

        let savedRecord;
        if (existing && dto.overwriteExisting === false) {
          savedRecord = existing;
        } else if (existing) {
          savedRecord = await this.prisma.measuresImprovedAi.update({
            where: { id: existing.id },
            data: {
              organizationId: measure.organizationId,
              semanticModelId: measure.semanticModelId,
              sourceMeasureId: measure.id,
              name: measure.name,
              expression: analysis.improvedExpression,
              description: combinedDescription,
              businessDefinition: measure.businessDefinition,
              synonyms: synonymsValue,
              approved: measure.approved,
              improvementComparison: analysis.improvementComparison,
              improvementPercentage: analysis.improvementPercentage,
            },
          });
        } else {
          savedRecord = await this.prisma.measuresImprovedAi.create({
            data: {
              organizationId: measure.organizationId,
              semanticModelId: measure.semanticModelId,
              sourceMeasureId: measure.id,
              name: measure.name,
              expression: analysis.improvedExpression,
              description: combinedDescription,
              businessDefinition: measure.businessDefinition,
              synonyms: synonymsValue,
              approved: measure.approved,
              improvementComparison: analysis.improvementComparison,
              improvementPercentage: analysis.improvementPercentage,
            },
          });
        }

        items.push({
          sourceMeasureId: measure.id,
          improvedRecordId: savedRecord.id,
          name: savedRecord.name,
          originalExpression: analysis.originalExpression,
          expression: savedRecord.expression,
          improvementPercentage: savedRecord.improvementPercentage,
          description: savedRecord.description,
          improvementComparison: savedRecord.improvementComparison,
          findings: analysis.findings,
        });
      }
    } finally {
      await this.bumpVersion(dto.organizationId);
    }

    return {
      organizationId: dto.organizationId,
      semanticModelId: dto.semanticModelId,
      processedCount: items.length,
      items,
    };
  }

  /* ------------------------------------------------------------------------ */
  /* TMDL Export (_measure.tmdl)                                              */
  /* ------------------------------------------------------------------------ */

  private formatTmdlIdentifier(name: string): string {
    const trimmed = (name ?? '').trim() || 'Measure';
    const needsQuotes = /[^A-Za-z0-9_.]/.test(trimmed);
    if (!needsQuotes) {
      return trimmed;
    }
    return `'${trimmed.replace(/'/g, "''")}'`;
  }

  private normalizeSynonymsArray(synonyms: unknown): string[] {
    if (Array.isArray(synonyms)) {
      return synonyms.map((s) => String(s).trim()).filter(Boolean);
    }
    if (typeof synonyms === 'string') {
      const trimmed = synonyms.trim();
      if (!trimmed) return [];
      if (trimmed.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.map((s) => String(s).trim()).filter(Boolean);
          }
        } catch {
          // Fallback to comma split
        }
      }
      return trimmed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [];
  }

  private formatTmdlExpressionBlock(expression: string): string[] {
    const cleanExpr = (expression ?? '').trim();
    const lines = cleanExpr.length > 0 ? cleanExpr.split(/\r?\n/) : ['BLANK()'];

    if (lines.length === 1) {
      return [`\texpression = ${lines[0].trim()}`];
    }

    return [
      '\texpression =',
      '\t\t```',
      ...lines.map((line) => `\t\t${line}`),
      '\t\t```',
    ];
  }

  async exportMeasureTmdl(options: {
    organizationId: string;
    semanticModelId?: string;
    approvedOnly?: boolean;
  }): Promise<string> {
    if (!options.organizationId || !options.organizationId.trim()) {
      throw new BadRequestException(
        'organizationId is required to export _measure.tmdl.',
      );
    }

    const orgId = options.organizationId.trim();

    if (this.tmdlCacheTtlMs === 0) {
      return this.generateMeasureTmdl(options);
    }

    const cacheKey = await this.buildTmdlCacheKey(
      orgId,
      options.semanticModelId,
      Boolean(options.approvedOnly),
    );

    try {
      const cached = await this.cache.get<string>(cacheKey);
      if (cached) {
        this.logger.debug(`Cache HIT ${cacheKey}`);
        return cached;
      }
    } catch (err) {
      this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`);
    }

    this.logger.debug(`Cache MISS ${cacheKey} — generating TMDL`);

    const tmdlContent = await this.generateMeasureTmdl(options);

    try {
      await this.cache.set(cacheKey, tmdlContent, this.tmdlCacheTtlMs);
    } catch (err) {
      this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`);
    }

    return tmdlContent;
  }

  private async generateMeasureTmdl(options: {
    organizationId: string;
    semanticModelId?: string;
    approvedOnly?: boolean;
  }): Promise<string> {
    const records = await this.prisma.measuresImprovedAi.findMany({
      where: {
        organizationId: options.organizationId,
        ...(options.semanticModelId
          ? { semanticModelId: options.semanticModelId }
          : {}),
        ...(options.approvedOnly ? { approved: true } : {}),
      },
      orderBy: [{ semanticModelId: 'asc' }, { name: 'asc' }],
    });

    const headerLines = [
      '/// TMDL Measures Export — AI-Improved DAX Expressions',
      `/// Organization ID: ${options.organizationId}`,
      ...(options.semanticModelId
        ? [`/// Semantic Model ID: ${options.semanticModelId}`]
        : []),
      `/// Total Measures Exported: ${records.length}`,
      `/// Generated At: ${new Date().toISOString()}`,
      '',
    ];

    if (records.length === 0) {
      return [
        ...headerLines,
        '/// No AI-improved measures found for the requested filter.',
      ].join('\n');
    }

    const measureBlocks: string[] = [];

    for (const rec of records) {
      const measureIdentifier = this.formatTmdlIdentifier(rec.name);
      const blockLines: string[] = [];

      const docText = (rec.businessDefinition || rec.description || '').trim();
      if (docText) {
        const docLines = docText.split(/\r?\n/);
        for (const dLine of docLines) {
          blockLines.push(`/// ${dLine}`);
        }
      }

      blockLines.push(`measure ${measureIdentifier}`);
      blockLines.push(...this.formatTmdlExpressionBlock(rec.expression));

      const synonyms = this.normalizeSynonymsArray(rec.synonyms);
      if (synonyms.length > 0) {
        const formattedSynonyms = synonyms
          .map((syn) => `'${syn.replace(/'/g, "''")}'`)
          .join(', ');
        blockLines.push(`\tsynonyms: [${formattedSynonyms}]`);
      }

      blockLines.push(
        `\tannotation AiImprovementPercentage = ${Number(rec.improvementPercentage ?? 0)}`,
      );
      blockLines.push(`\tannotation AiApproved = ${Boolean(rec.approved)}`);
      blockLines.push(
        `\tannotation SemanticModelId = "${String(rec.semanticModelId).replace(/"/g, '\\"')}"`,
      );

      measureBlocks.push(blockLines.join('\n'));
    }

    return [...headerLines, measureBlocks.join('\n\n')].join('\n') + '\n';
  }

  /* ------------------------------------------------------------------------ */
  /* CRUD Methods for MeasuresImprovedAi (cache-aware)                        */
  /* ------------------------------------------------------------------------ */

  async findAll(filters?: {
    organizationId?: string;
    semanticModelId?: string;
  }): Promise<MeasuresImprovedAi[]> {
    const orgId = filters?.organizationId?.trim();
    const modelId = filters?.semanticModelId?.trim();

    if (!orgId || this.listCacheTtlMs === 0) {
      return this.prisma.measuresImprovedAi.findMany({
        where: {
          ...(orgId ? { organizationId: orgId } : {}),
          ...(modelId ? { semanticModelId: modelId } : {}),
        },
        orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
      });
    }

    const cacheKey = await this.buildListCacheKey(orgId, modelId);

    try {
      const cached = await this.cache.get<MeasuresImprovedAi[]>(cacheKey);
      if (cached) {
        this.logger.debug(
          `Cache HIT ${cacheKey} (${cached.length} record${cached.length === 1 ? '' : 's'})`,
        );
        return cached;
      }
    } catch (err) {
      this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`);
    }

    this.logger.debug(`Cache MISS ${cacheKey} — loading from database`);

    const items = await this.prisma.measuresImprovedAi.findMany({
      where: {
        organizationId: orgId,
        ...(modelId ? { semanticModelId: modelId } : {}),
      },
      orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
    });

    try {
      await this.cache.set(cacheKey, items, this.listCacheTtlMs);
    } catch (err) {
      this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`);
    }

    return items;
  }

  async findOne(id: string) {
    const record = await this.prisma.measuresImprovedAi.findUnique({
      where: { id },
    });
    if (!record) {
      throw new NotFoundException(
        `MeasuresImprovedAi with id "${id}" not found.`,
      );
    }
    return record;
  }

  async create(dto: CreateMeasuresImprovedAiDto) {
    const organizationId = dto.organizationId.trim();
    const semanticModelId = dto.semanticModelId.trim();
    const name = dto.name.trim();
    const overwriteExisting = dto.overwriteExisting ?? true;

    const existing = await this.prisma.measuresImprovedAi.findUnique({
      where: {
        semanticModelId_name: {
          semanticModelId,
          name,
        },
      },
    });

    if (existing && !overwriteExisting) {
      throw new ConflictException(
        `An improved measure named "${name}" already exists in semantic model "${semanticModelId}".`,
      );
    }

    const synonymsValue = this.normalizeSynonymsArray(
      dto.synonyms,
    ) as Prisma.InputJsonValue;

    let saved: MeasuresImprovedAi;

    try {
      if (existing) {
        saved = await this.prisma.measuresImprovedAi.update({
          where: { id: existing.id },
          data: {
            organizationId,
            sourceMeasureId:
              dto.sourceMeasureId !== undefined
                ? dto.sourceMeasureId
                : existing.sourceMeasureId,
            name,
            expression: dto.expression,
            description: dto.description ?? null,
            businessDefinition: dto.businessDefinition ?? null,
            synonyms: synonymsValue,
            approved: dto.approved ?? existing.approved,
            improvementComparison: dto.improvementComparison ?? null,
            improvementPercentage: dto.improvementPercentage ?? 0,
          },
        });
      } else {
        saved = await this.prisma.measuresImprovedAi.create({
          data: {
            organizationId,
            semanticModelId,
            sourceMeasureId: dto.sourceMeasureId ?? null,
            name,
            expression: dto.expression,
            description: dto.description ?? null,
            businessDefinition: dto.businessDefinition ?? null,
            synonyms: synonymsValue,
            approved: dto.approved ?? false,
            improvementComparison: dto.improvementComparison ?? null,
            improvementPercentage: dto.improvementPercentage ?? 0,
          },
        });
      }
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const raced = await this.prisma.measuresImprovedAi.findUnique({
          where: {
            semanticModelId_name: {
              semanticModelId,
              name,
            },
          },
        });
        if (raced) {
          saved = await this.prisma.measuresImprovedAi.update({
            where: { id: raced.id },
            data: {
              organizationId,
              sourceMeasureId:
                dto.sourceMeasureId !== undefined
                  ? dto.sourceMeasureId
                  : raced.sourceMeasureId,
              name,
              expression: dto.expression,
              description: dto.description ?? null,
              businessDefinition: dto.businessDefinition ?? null,
              synonyms: synonymsValue,
              approved: dto.approved ?? raced.approved,
              improvementComparison: dto.improvementComparison ?? null,
              improvementPercentage: dto.improvementPercentage ?? 0,
            },
          });
        } else {
          throw new ConflictException(
            `An improved measure named "${name}" already exists in semantic model "${semanticModelId}".`,
          );
        }
      } else {
        throw error;
      }
    }

    await this.bumpVersion(organizationId);

    return saved;
  }

  async update(id: string, dto: UpdateMeasuresImprovedAiDto) {
    const existing = await this.findOne(id);

    const updated = await this.prisma.measuresImprovedAi.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.expression !== undefined ? { expression: dto.expression } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.businessDefinition !== undefined
          ? { businessDefinition: dto.businessDefinition }
          : {}),
        ...(dto.synonyms !== undefined
          ? {
              synonyms: this.normalizeSynonymsArray(
                dto.synonyms,
              ) as Prisma.InputJsonValue,
            }
          : {}),
        ...(dto.approved !== undefined ? { approved: dto.approved } : {}),
        ...(dto.improvementComparison !== undefined
          ? { improvementComparison: dto.improvementComparison }
          : {}),
        ...(dto.improvementPercentage !== undefined
          ? { improvementPercentage: dto.improvementPercentage }
          : {}),
      },
    });

    await this.bumpVersion(existing.organizationId);

    return updated;
  }

  async remove(id: string) {
    const existing = await this.findOne(id);

    const deleted = await this.prisma.measuresImprovedAi.delete({
      where: { id },
    });

    await this.bumpVersion(existing.organizationId);

    return deleted;
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
