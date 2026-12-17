import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { createHash, randomUUID } from 'node:crypto';
import {
  FABRIC_SCHEMA_URLS,
  FabricBookmarkDefinition,
  FabricDefinitionProperties,
  FabricPageDefinition,
  FabricPagesMetadata,
  FabricVisualContainer,
  GenerateReportLayoutDto,
  GeneratedReportLayoutResponse,
} from './dto/report.dto';

interface ParsedMeasure {
  name: string;
  table: string;
  expression: string | null;
  description: string | null;
}

interface ParsedColumn {
  name: string;
  table: string;
  dataType: string | null;
  description: string | null;
}

interface ParsedTmdlSummary {
  tables: string[];
  measures: ParsedMeasure[];
  columns: ParsedColumn[];
}

interface AiLayoutPlan {
  reportName?: string;
  summary?: string;
  pages?: {
    displayName: string;
    visuals: {
      title: string;
      visualType: FabricVisualContainer['visual']['visualType'];
      table: string;
      measures?: string[];
      categories?: string[];
    }[];
  }[];
}

@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);
  private readonly tmdlCacheTtlMs: number;
  private readonly aiCacheTtlMs: number;

  constructor(
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: REPORT_TMDL_CACHE_TTL_MS (default 1800000 = 30 min). 0 disables.
    // Env: REPORT_AI_CACHE_TTL_MS (default 600000 = 10 min). 0 disables.
    this.tmdlCacheTtlMs = this.resolveTtl(
      'REPORT_TMDL_CACHE_TTL_MS',
      30 * 60_000,
    );
    this.aiCacheTtlMs = this.resolveTtl('REPORT_AI_CACHE_TTL_MS', 10 * 60_000);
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

  private hashString(input: string): string {
    return createHash('sha256').update(input).digest('hex').slice(0, 32);
  }

  /**
   * Deterministic cache key for the TMDL parse result. Files are sorted by
   * name first so the order of the input array doesn't affect the hash.
   */
  private tmdlCacheKey(
    files: { fileName: string; content: string }[],
  ): string {
    const sorted = [...files].sort((a, b) =>
      a.fileName.localeCompare(b.fileName),
    );
    const combined = sorted
      .map((f) => `${f.fileName}\n${f.content}`)
      .join('\n---\n');
    return `report:tmdl-parse:${this.hashString(combined)}`;
  }

  /**
   * Cache key for the AI plan. Includes the prompt, artifactType, and a hash
   * of the parsed TMDL summary — so any change to the TMDL input invalidates
   * the entry automatically.
   */
  private aiCacheKey(
    prompt: string,
    artifactType: 'dashboard' | 'report',
    parsed: ParsedTmdlSummary,
  ): string {
    const parsedHash = this.hashString(JSON.stringify(parsed));
    return `report:ai-plan:${this.hashString(`${prompt}|${artifactType}|${parsedHash}`)}`;
  }

  /**
   * Cache-aside read of the TMDL parse result. Falls back to `parseTmdlFiles`
   * on miss or cache failure — the report generation must never break because
   * the cache is down.
   */
  private async getCachedTmdlParse(
    files: { fileName: string; content: string }[],
  ): Promise<ParsedTmdlSummary> {
    if (files.length === 0) {
      return { tables: [], measures: [], columns: [] };
    }

    const key = this.tmdlCacheKey(files);

    if (this.tmdlCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<ParsedTmdlSummary>(key);
        if (cached) {
          this.logger.debug(`Cache HIT ${key}`);
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
    }

    this.logger.debug(`Cache MISS ${key} — parsing TMDL`);
    const parsed = this.parseTmdlFiles(files);

    if (this.tmdlCacheTtlMs > 0) {
      try {
        await this.cache.set(key, parsed, this.tmdlCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return parsed;
  }

  /**
   * Cache-aside read of the AI layout plan.
   *
   * Returns `null` when:
   *   - No OPENAI_API_KEY is configured (skip cache lookup — no point)
   *   - The AI call failed (do not cache `null` — allow retry)
   *
   * Only successful plans are cached.
   */
  private async getCachedOrGenerateAiPlan(
    prompt: string,
    artifactType: 'dashboard' | 'report',
    parsed: ParsedTmdlSummary,
  ): Promise<AiLayoutPlan | null> {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) return null;

    const key = this.aiCacheKey(prompt, artifactType, parsed);

    if (this.aiCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<AiLayoutPlan>(key);
        if (cached) {
          this.logger.debug(`Cache HIT ${key}`);
          return cached;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }
    }

    this.logger.debug(`Cache MISS ${key} — calling AI`);
    const plan = await this.tryGenerateAiPlan(prompt, artifactType, parsed);

    // Only cache successful AI plans — never cache null (would keep failing).
    if (plan && this.aiCacheTtlMs > 0) {
      try {
        await this.cache.set(key, plan, this.aiCacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return plan;
  }

  /* ---------------------------------------------------------------------- */
  /* Public invalidation hooks                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * Invalidate the cached parse for a specific set of TMDL files. Call this
   * when you know the inputs have changed and want immediate propagation
   * (instead of waiting for the 30-min TTL).
   */
  async invalidateTmdlCache(
    files: { fileName: string; content: string }[],
  ): Promise<void> {
    if (files.length === 0) return;
    const key = this.tmdlCacheKey(files);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  /**
   * Invalidate the cached AI plan for a specific (prompt, artifactType, parsed)
   * combination. Useful when the underlying AI model changes and you want a
   * fresh plan without waiting for the 10-min TTL.
   */
  async invalidateAiPlanCache(
    prompt: string,
    artifactType: 'dashboard' | 'report',
    parsed: ParsedTmdlSummary,
  ): Promise<void> {
    const key = this.aiCacheKey(prompt, artifactType, parsed);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Main entry point                                                       */
  /* ---------------------------------------------------------------------- */

  async generateLayout(
    dto: GenerateReportLayoutDto,
  ): Promise<GeneratedReportLayoutResponse> {
    const promptText = dto.prompt?.trim();
    if (!promptText) {
      throw new BadRequestException(
        'A prompt describing the dashboard or report is required.',
      );
    }

    const artifactType: 'dashboard' | 'report' =
      dto.artifactType ?? this.inferArtifactType(promptText);
    const parsed = await this.getCachedTmdlParse(dto.tmdlFiles ?? []);

    let aiPlan: AiLayoutPlan | null = null;
    let aiUsed = false;

    if (dto.useAi) {
      aiPlan = await this.getCachedOrGenerateAiPlan(
        promptText,
        artifactType,
        parsed,
      );
      aiUsed = Boolean(
        aiPlan && Array.isArray(aiPlan.pages) && aiPlan.pages.length > 0,
      );
    }

    const reportName =
      aiPlan?.reportName?.trim() ||
      dto.reportName?.trim() ||
      this.deriveReportName(promptText, artifactType, parsed);

    const pages =
      aiUsed && aiPlan?.pages
        ? this.buildPagesFromAiPlan(aiPlan.pages, parsed, artifactType)
        : this.buildHeuristicPages(promptText, parsed, artifactType);

    const pageOrder = pages.map((p) => p.name);
    const activePageName = pageOrder[0] ?? 'ReportSection1';

    const pagesMetadata: FabricPagesMetadata = {
      $schema: FABRIC_SCHEMA_URLS.pagesMetadata,
      pageOrder,
      activePageName,
      defaultDisplayOption: 'FitToPage',
    };

    const bookmarks: FabricBookmarkDefinition[] =
      dto.includeBookmarks !== false
        ? this.buildBookmarks(pages, artifactType)
        : [];

    const definitionProperties: FabricDefinitionProperties = {
      $schema: FABRIC_SCHEMA_URLS.reportDefinitionProperties,
      version: '2.0.0',
      reportName,
      artifactType,
      semanticModel: {
        $schema: FABRIC_SCHEMA_URLS.semanticModelDefinitionProperties,
        semanticModelId: dto.semanticModelId ?? null,
        tablesReferenced: parsed.tables,
        measuresReferenced: parsed.measures.map((m) => `${m.table}[${m.name}]`),
        columnsReferenced: parsed.columns.map((c) => `${c.table}[${c.name}]`),
      },
      generatedByAi: aiUsed,
    };

    const summary =
      aiPlan?.summary?.trim() ||
      `Generated ${artifactType} layout "${reportName}" with ${pages.length} page(s) and ${pages.reduce((acc, p) => acc + p.visualContainers.length, 0)} visual container(s) from ${parsed.tables.length} TMDL table(s).`;

    return {
      generatedAt: new Date().toISOString(),
      artifactType,
      reportName,
      organizationId: dto.organizationId ?? null,
      semanticModelId: dto.semanticModelId ?? null,
      aiUsed,
      summary,
      extractedMetadata: parsed,
      definitionProperties,
      pagesMetadata,
      pages,
      bookmarks,
    };
  }

  /* ---------------------------------------------------------------------- */
  /* Unchanged helpers (pure functions — no caching needed)                  */
  /* ---------------------------------------------------------------------- */

  private inferArtifactType(prompt: string): 'dashboard' | 'report' {
    return /\bdashboard\b|\bkpi\b|\bexecutive\b|\boverview\b/i.test(prompt)
      ? 'dashboard'
      : 'report';
  }

  private deriveReportName(
    prompt: string,
    artifactType: 'dashboard' | 'report',
    parsed: ParsedTmdlSummary,
  ): string {
    const primaryTable = parsed.tables[0];
    if (primaryTable) {
      return `${primaryTable} ${artifactType === 'dashboard' ? 'Dashboard' : 'Report'}`;
    }
    const cleaned = prompt.replace(/[^a-zA-Z0-9\s_-]/g, ' ').trim();
    const words = cleaned.split(/\s+/).slice(0, 4).join(' ');
    return words
      ? `${words} ${artifactType === 'dashboard' ? 'Dashboard' : 'Report'}`
      : artifactType === 'dashboard'
        ? 'Executive Dashboard'
        : 'Analytical Report';
  }

  private parseTmdlFiles(
    files: { fileName: string; content: string }[],
  ): ParsedTmdlSummary {
    const tablesSet = new Set<string>();
    const measures: ParsedMeasure[] = [];
    const columns: ParsedColumn[] = [];

    for (const file of files) {
      if (!file.content?.trim()) continue;
      const lines = file.content.replace(/\r\n/g, '\n').split('\n');

      let currentTable = this.inferTableFromFileName(file.fileName) || 'Model';
      let currentObject:
        | { kind: 'measure'; name: string; description: string | null; expr: string[] }
        | { kind: 'column'; name: string; description: string | null; dataType: string | null }
        | null = null;
      let tableDescription: string | null = null;
      let sawTable = false;

      const flushObject = () => {
        if (!currentObject) return;
        if (currentObject.kind === 'measure') {
          measures.push({
            name: currentObject.name,
            table: currentTable,
            expression: currentObject.expr.join('\n').trim() || null,
            description: currentObject.description,
          });
        } else {
          columns.push({
            name: currentObject.name,
            table: currentTable,
            dataType: currentObject.dataType,
            description: currentObject.description,
          });
        }
        currentObject = null;
      };

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;

        const tableMatch = trimmed.match(/^table\s+(.+)$/i);
        if (tableMatch) {
          flushObject();
          currentTable = this.unquote(tableMatch[1].trim());
          tablesSet.add(currentTable);
          sawTable = true;
          continue;
        }

        const measureMatch = trimmed.match(/^measure\s+(.+)$/i);
        if (measureMatch) {
          flushObject();
          const eqIdx = measureMatch[1].indexOf('=');
          const namePart =
            eqIdx >= 0
              ? measureMatch[1].slice(0, eqIdx).trim()
              : measureMatch[1].trim();
          const exprPart =
            eqIdx >= 0 ? measureMatch[1].slice(eqIdx + 1).trim() : '';
          currentObject = {
            kind: 'measure',
            name: this.unquote(namePart),
            description: null,
            expr: exprPart ? [exprPart] : [],
          };
          continue;
        }

        const colMatch = trimmed.match(/^column\s+(.+)$/i);
        if (colMatch) {
          flushObject();
          currentObject = {
            kind: 'column',
            name: this.unquote(colMatch[1].trim()),
            description: null,
            dataType: null,
          };
          continue;
        }

        const descMatch = trimmed.match(/^description\s*[:=]\s*(.+)$/i);
        if (descMatch) {
          const descVal = this.unquote(descMatch[1].trim());
          if (currentObject) {
            currentObject.description = descVal;
          } else {
            tableDescription = descVal;
          }
          continue;
        }

        const dataTypeMatch = trimmed.match(/^dataType\s*[:=]\s*(.+)$/i);
        if (dataTypeMatch && currentObject?.kind === 'column') {
          currentObject.dataType = this.unquote(dataTypeMatch[1].trim());
          continue;
        }

        if (
          currentObject?.kind === 'measure' &&
          !/^[a-zA-Z]+\s*:/.test(trimmed)
        ) {
          currentObject.expr.push(trimmed);
        }
      }

      flushObject();
      if (sawTable) {
        tablesSet.add(currentTable);
      } else if (tableDescription) {
        tablesSet.add(currentTable);
      }
    }

    return {
      tables: Array.from(tablesSet),
      measures,
      columns,
    };
  }

  private buildHeuristicPages(
    prompt: string,
    parsed: ParsedTmdlSummary,
    artifactType: 'dashboard' | 'report',
  ): FabricPageDefinition[] {
    const defaultTable = parsed.tables[0] ?? 'Sales';
    const fallbackMeasures =
      parsed.measures.length > 0
        ? parsed.measures
        : [
            {
              name: 'Total Amount',
              table: defaultTable,
              expression: null,
              description: null,
            },
          ];

    const dimensionCols = parsed.columns.filter((c) =>
      /date|month|year|region|country|category|segment|channel|customer|product|status|tier/i.test(
        c.name,
      ),
    );
    const categoriesPool =
      dimensionCols.length > 0
        ? dimensionCols
        : parsed.columns.length > 0
          ? parsed.columns
          : [
              {
                name: 'Category',
                table: defaultTable,
                dataType: 'string',
                description: null,
              },
            ];

    const overviewContainers: FabricVisualContainer[] = [];
    let zOrder = 0;

    // Top row: KPI / Card visuals for primary measures (up to 4)
    const kpiMeasures = fallbackMeasures.slice(0, 4);
    const kpiWidth = Math.floor(1160 / Math.max(1, kpiMeasures.length)) - 16;

    kpiMeasures.forEach((m, idx) => {
      overviewContainers.push({
        $schema: FABRIC_SCHEMA_URLS.visualContainer,
        name: `visual_kpi_${idx + 1}`,
        position: {
          x: 40 + idx * (kpiWidth + 16),
          y: 32,
          z: zOrder++,
          width: kpiWidth,
          height: 150,
          tabOrder: zOrder,
        },
        visual: {
          visualType: artifactType === 'dashboard' ? 'kpi' : 'card',
          title: m.name,
          ...(m.description ? { subtitle: m.description } : {}),
          queryBindings: {
            measures: [
              {
                table: m.table,
                field: m.name,
                role: artifactType === 'dashboard' ? 'kpiValue' : 'value',
              },
            ],
            categories: [],
          },
        },
        howCreated: 'AI-TMDL-Layout-Generator',
      });
    });

    const primaryMeasure = fallbackMeasures[0];
    const secondaryMeasure = fallbackMeasures[1] ?? primaryMeasure;
    const primaryCategory = categoriesPool[0];
    const secondaryCategory = categoriesPool[1] ?? primaryCategory;

    // Main analytical chart
    overviewContainers.push({
      $schema: FABRIC_SCHEMA_URLS.visualContainer,
      name: 'visual_main_chart',
      position: {
        x: 40,
        y: 204,
        z: zOrder++,
        width: 680,
        height: 270,
        tabOrder: zOrder,
      },
      visual: {
        visualType: /trend|over time|monthly|daily|history/i.test(prompt)
          ? 'lineChart'
          : 'clusteredColumnChart',
        title: `${primaryMeasure.name} by ${primaryCategory.name}`,
        queryBindings: {
          measures: [
            {
              table: primaryMeasure.table,
              field: primaryMeasure.name,
              role: 'value',
            },
          ],
          categories: [
            {
              table: primaryCategory.table,
              field: primaryCategory.name,
              role: 'axis',
            },
          ],
        },
      },
      howCreated: 'AI-TMDL-Layout-Generator',
    });

    // Breakdown chart
    overviewContainers.push({
      $schema: FABRIC_SCHEMA_URLS.visualContainer,
      name: 'visual_breakdown_chart',
      position: {
        x: 736,
        y: 204,
        z: zOrder++,
        width: 504,
        height: 270,
        tabOrder: zOrder,
      },
      visual: {
        visualType: 'clusteredBarChart',
        title: `${secondaryMeasure.name} by ${secondaryCategory.name}`,
        queryBindings: {
          measures: [
            {
              table: secondaryMeasure.table,
              field: secondaryMeasure.name,
              role: 'value',
            },
          ],
          categories: [
            {
              table: secondaryCategory.table,
              field: secondaryCategory.name,
              role: 'axis',
            },
          ],
        },
      },
      howCreated: 'AI-TMDL-Layout-Generator',
    });

    // Detail table visual
    overviewContainers.push({
      $schema: FABRIC_SCHEMA_URLS.visualContainer,
      name: 'visual_detail_table',
      position: {
        x: 40,
        y: 492,
        z: zOrder++,
        width: 1200,
        height: 200,
        tabOrder: zOrder,
      },
      visual: {
        visualType: 'tableEx',
        title: `${defaultTable} Breakdown`,
        queryBindings: {
          measures: fallbackMeasures.slice(0, 4).map((m) => ({
            table: m.table,
            field: m.name,
            role: 'column' as const,
          })),
          categories: categoriesPool.slice(0, 3).map((c) => ({
            table: c.table,
            field: c.name,
            role: 'row' as const,
          })),
        },
      },
      howCreated: 'AI-TMDL-Layout-Generator',
    });

    const pages: FabricPageDefinition[] = [
      {
        $schema: FABRIC_SCHEMA_URLS.page,
        name: 'ReportSection1',
        displayName:
          artifactType === 'dashboard' ? 'Executive Overview' : 'Overview',
        width: 1280,
        height: 720,
        displayOption: 'FitToPage',
        visualContainers: overviewContainers,
      },
    ];

    if (artifactType === 'report' && fallbackMeasures.length > 1) {
      pages.push({
        $schema: FABRIC_SCHEMA_URLS.page,
        name: 'ReportSection2',
        displayName: 'Detailed Metrics',
        width: 1280,
        height: 720,
        displayOption: 'FitToPage',
        visualContainers: [
          {
            $schema: FABRIC_SCHEMA_URLS.visualContainer,
            name: 'visual_metrics_matrix',
            position: {
              x: 40,
              y: 36,
              z: 0,
              width: 1200,
              height: 640,
              tabOrder: 1,
            },
            visual: {
              visualType: 'tableEx',
              title: 'All Semantic Measures',
              queryBindings: {
                measures: fallbackMeasures.slice(0, 8).map((m) => ({
                  table: m.table,
                  field: m.name,
                  role: 'column' as const,
                })),
                categories: categoriesPool.slice(0, 2).map((c) => ({
                  table: c.table,
                  field: c.name,
                  role: 'row' as const,
                })),
              },
            },
            howCreated: 'AI-TMDL-Layout-Generator',
          },
        ],
      });
    }

    return pages;
  }

  private buildPagesFromAiPlan(
    aiPages: NonNullable<AiLayoutPlan['pages']>,
    parsed: ParsedTmdlSummary,
    artifactType: 'dashboard' | 'report',
  ): FabricPageDefinition[] {
    const defaultTable = parsed.tables[0] ?? 'Model';

    return aiPages.map((page, pIdx) => {
      const containers: FabricVisualContainer[] = (page.visuals ?? []).map(
        (vis, vIdx) => {
          const colCount = 2;
          const width = 588;
          const height = 280;
          const colIdx = vIdx % colCount;
          const rowIdx = Math.floor(vIdx / colCount);

          return {
            $schema: FABRIC_SCHEMA_URLS.visualContainer,
            name: `visual_p${pIdx + 1}_${vIdx + 1}`,
            position: {
              x: 40 + colIdx * (width + 24),
              y: 36 + rowIdx * (height + 24),
              z: vIdx,
              width,
              height,
              tabOrder: vIdx + 1,
            },
            visual: {
              visualType: vis.visualType || 'clusteredColumnChart',
              title: vis.title || `${artifactType} Visual ${vIdx + 1}`,
              queryBindings: {
                measures: (vis.measures ?? []).map((mName) => ({
                  table: vis.table || defaultTable,
                  field: this.unquote(mName),
                  role: 'value' as const,
                })),
                categories: (vis.categories ?? []).map((cName) => ({
                  table: vis.table || defaultTable,
                  field: this.unquote(cName),
                  role: 'axis' as const,
                })),
              },
            },
            howCreated: 'AI-TMDL-Layout-Generator',
          };
        },
      );

      return {
        $schema: FABRIC_SCHEMA_URLS.page,
        name: `ReportSection${pIdx + 1}`,
        displayName: page.displayName || `Page ${pIdx + 1}`,
        width: 1280,
        height: 720,
        displayOption: 'FitToPage',
        visualContainers: containers,
      };
    });
  }

  private buildBookmarks(
    pages: FabricPageDefinition[],
    artifactType: 'dashboard' | 'report',
  ): FabricBookmarkDefinition[] {
    const firstPage = pages[0];
    if (!firstPage) return [];

    const visualStates: Record<
      string,
      { singleVisual: { display: { mode: 'visible' | 'hidden' } } }
    > = {};

    for (const vc of firstPage.visualContainers) {
      visualStates[vc.name] = {
        singleVisual: {
          display: { mode: 'visible' },
        },
      };
    }

    return [
      {
        $schema: FABRIC_SCHEMA_URLS.bookmark,
        name: `Bookmark_${randomUUID().slice(0, 8)}`,
        displayName: `${artifactType === 'dashboard' ? 'Dashboard' : 'Report'} Default View`,
        explorationState: {
          activeSection: firstPage.name,
          sections: {
            [firstPage.name]: {
              visualContainers: visualStates,
            },
          },
        },
      },
    ];
  }

  private async tryGenerateAiPlan(
    prompt: string,
    artifactType: 'dashboard' | 'report',
    parsed: ParsedTmdlSummary,
  ): Promise<AiLayoutPlan | null> {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) return null;

    const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4.1-mini';

    try {
      const response = await fetch(
        'https://api.openai.com/v1/chat/completions',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'system',
                content:
                  'You design Microsoft Fabric report and dashboard layouts from TMDL semantic model metadata. Return strictly valid JSON with keys: reportName, summary, pages (array of { displayName, visuals: [{ title, visualType, table, measures, categories }] }). Allowed visualType values: card, kpi, lineChart, clusteredColumnChart, clusteredBarChart, tableEx.',
              },
              {
                role: 'user',
                content: JSON.stringify({
                  artifactType,
                  prompt,
                  tmdlMetadata: parsed,
                }),
              },
            ],
          }),
        },
      );

      if (!response.ok) return null;
      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const rawContent = data.choices?.[0]?.message?.content;
      if (!rawContent) return null;

      return JSON.parse(rawContent) as AiLayoutPlan;
    } catch (err) {
      this.logger.warn(
        `AI layout generation fallback to heuristic layout: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private inferTableFromFileName(fileName: string): string | null {
    const base = fileName.split(/[\\/]/).pop() ?? '';
    const withoutExt = base.replace(/\.tmdl$/i, '').trim();
    return withoutExt || null;
  }

  private unquote(value: string): string {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"'))
    ) {
      return trimmed.slice(1, -1);
    }
    return trimmed;
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
