import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import type { Cache } from 'cache-manager'
import { createHash } from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import type { TmdlDocument } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import {
  DASHBOARD_PAGE_VALUES,
  DashboardQueryDto,
  ExportArtifactFormat,
  ExportDashboardPbipDto,
} from './dto/dashboard.dto'

export type TmdlObjectMetric = {
  documentId: string
  documentName: string
  documentStatus: string
  tableName: string
  kind: 'table' | 'measure' | 'column'
  name: string
  hasDescription: boolean
  hasSynonyms: boolean
  hasEnrichmentStatus: boolean
  completenessScore: number
}

export type DashboardSummaryResponse = {
  organizationId: string
  generatedAtUtc: string
  filters: {
    semanticModelId: string | null
    status: string
    weights: {
      completeness: number
      manualReview: number
      readiness: number
    }
  }
  counts: {
    documents: number
    enrichedDocuments: number
    rawDocuments: number
    glossaryTerms: number
    totalObjects: number
    tables: number
    measures: number
    columns: number
    objectsWithDescription: number
    objectsWithSynonyms: number
  }
  kpis: {
    completenessPct: number
    manualReviewPct: number
    readinessPct: number
    mcpReadyPct: number
    maturityStage: 'Initial' | 'Developing' | 'Advanced' | 'MCP Ready'
  }
  byDocument: Array<{
    id: string
    name: string
    tableName: string | null
    status: string
    objectCount: number
    avgCompletenessPct: number
    updatedAt: Date
  }>
  objects?: TmdlObjectMetric[]
}

export type GeneratedPbipBundle = {
  projectName: string
  artifactFormat: ExportArtifactFormat
  files: Record<string, string>
  summary: DashboardSummaryResponse
}

type ZipEntry = {
  path: string
  content: string | Buffer
}

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name)
  private readonly summaryCacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: DASHBOARD_SUMMARY_CACHE_TTL_MS (default 60000 = 60s). 0 disables.
    this.summaryCacheTtlMs = this.resolveSummaryCacheTtl()
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveSummaryCacheTtl(): number {
    const raw = this.config.get<string>('DASHBOARD_SUMMARY_CACHE_TTL_MS')
    if (!raw) return 60 * 1000
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return 60 * 1000
    return parsed
  }

  private versionKey(orgId: string): string {
    return `dashboard:summary:version:${orgId}`
  }

  private async getVersion(orgId: string): Promise<number> {
    try {
      const v = await this.cache.get<number>(this.versionKey(orgId))
      return typeof v === 'number' ? v : 1
    } catch {
      return 1
    }
  }

  private async bumpVersion(orgId: string): Promise<void> {
    try {
      const key = this.versionKey(orgId)
      const current = (await this.cache.get<number>(key)) ?? 1
      // 1-year TTL so the counter outlives any summary entries that
      // reference older versions. If it expires, the next read resets to 1
      // and old entries expire via their own TTL.
      await this.cache.set(key, current + 1, 365 * 24 * 60 * 60 * 1000)
      this.logger.debug(
        `Bumped dashboard summary version for ${orgId} to ${current + 1}`,
      )
    } catch (err) {
      this.logger.warn(`Failed to bump summary version: ${String(err)}`)
    }
  }

  private async buildSummaryCacheKey(
    orgId: string,
    query: DashboardQueryDto,
  ): Promise<string> {
    const weights = this.resolveWeights(query)
    const normalized = {
      semanticModelId: query.semanticModelId?.trim() || null,
      status: query.status || 'all',
      // Use normalized weights — 0.35/0.35/0.3 and 0.7/0.7/0.6 normalize
      // to the same values and produce identical responses, so they share
      // a cache entry.
      completenessWeight: weights.completeness,
      manualReviewWeight: weights.manualReview,
      readinessWeight: weights.readiness,
      // undefined and true both include objects → same cache entry
      includeObjects: query.includeObjects !== false,
    }
    const hash = createHash('sha256')
      .update(JSON.stringify(normalized))
      .digest('hex')
      .slice(0, 16)
    const version = await this.getVersion(orgId)
    return `dashboard:summary:${orgId}:v${version}:${hash}`
  }

  /**
   * Public hook for cross-module invalidation. Call from TmdlModule /
   * GlossaryModule after mutations to force immediate refresh of every
   * cached summary combination for the organization.
   *
   * Without this call, eventual consistency is provided by the 60s TTL.
   */
  async invalidateSummaryCache(orgId: string): Promise<void> {
    await this.bumpVersion(orgId)
  }

  /* ------------------------------------------------------------------------ */
  /* Existing helpers (unchanged)                                             */
  /* ------------------------------------------------------------------------ */

  resolveArtifactFormat(
    dto?: Pick<ExportDashboardPbipDto, 'format' | 'artifactFormat' | 'target'>,
  ): ExportArtifactFormat {
    const candidate =
      dto?.artifactFormat ?? dto?.target ?? dto?.format ?? 'json'
    const normalized = String(candidate).trim().toLowerCase().replace(/^\./, '')
    if (
      normalized === 'json' ||
      normalized === 'zip' ||
      normalized === 'pbi' ||
      normalized === 'pbir' ||
      normalized === 'pbip' ||
      normalized === 'pbix'
    ) {
      return normalized
    }
    return 'json'
  }

  private async ensureOrganization(orgId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException('Organization not found.')
    }
  }

  private resolveWeights(dto?: {
    completenessWeight?: number
    manualReviewWeight?: number
    readinessWeight?: number
  }): {
    completeness: number
    manualReview: number
    readiness: number
  } {
    const c = dto?.completenessWeight ?? 0.35
    const m = dto?.manualReviewWeight ?? 0.35
    const r = dto?.readinessWeight ?? 0.3
    const sum = c + m + r

    if (sum <= 0) {
      return { completeness: 0.35, manualReview: 0.35, readiness: 0.3 }
    }

    return {
      completeness: Number((c / sum).toFixed(4)),
      manualReview: Number((m / sum).toFixed(4)),
      readiness: Number((r / sum).toFixed(4)),
    }
  }

  private unquoteIdentifier(token: string): string {
    const trimmed = token.trim()
    if (
      trimmed.startsWith("'") &&
      trimmed.endsWith("'") &&
      trimmed.length >= 2
    ) {
      return trimmed.slice(1, -1).replace(/''/g, "'").trim()
    }
    return trimmed
  }

  private escapeTmdlString(value: string): string {
    return value.replace(/"/g, '""').replace(/\r?\n/g, ' ')
  }

  private escapeMString(value: string): string {
    return value.replace(/"/g, '""').replace(/\r?\n/g, ' ')
  }

  private escapeXml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  }

  private parseTmdlObjects(doc: {
    id: string
    name: string
    tableName: string | null
    status: string
    rawContent: string
    enrichedContent: string | null
  }): TmdlObjectMetric[] {
    const content = doc.enrichedContent || doc.rawContent || ''
    const lines = content.split(/\r?\n/)
    const fallbackTable = doc.tableName || doc.name.replace(/\.tmdl$/i, '')

    const items: TmdlObjectMetric[] = []
    let currentTable = fallbackTable
    let current: TmdlObjectMetric | null = null

    const finalize = () => {
      if (!current) return
      const checks = [
        current.hasDescription,
        current.hasSynonyms,
        current.hasEnrichmentStatus,
      ]
      current.completenessScore = Number(
        ((checks.filter(Boolean).length / checks.length) * 100).toFixed(2),
      )
      items.push(current)
      current = null
    }

    for (const line of lines) {
      const trimmed = line.trim()

      const tableMatch = trimmed.match(/^table\s+('(?:''|[^'])+'|\S+)/i)
      const measureMatch = trimmed.match(/^measure\s+('(?:''|[^'])+'|\S+)/i)
      const columnMatch = trimmed.match(/^column\s+('(?:''|[^'])+'|\S+)/i)
      const partitionMatch = trimmed.match(/^partition\s+('(?:''|[^'])+'|\S+)/i)

      if (tableMatch) {
        finalize()
        currentTable = this.unquoteIdentifier(tableMatch[1])
        current = {
          documentId: doc.id,
          documentName: doc.name,
          documentStatus: doc.status,
          tableName: currentTable,
          kind: 'table',
          name: currentTable,
          hasDescription: false,
          hasSynonyms: false,
          hasEnrichmentStatus: false,
          completenessScore: 0,
        }
        continue
      }

      if (measureMatch) {
        finalize()
        current = {
          documentId: doc.id,
          documentName: doc.name,
          documentStatus: doc.status,
          tableName: currentTable,
          kind: 'measure',
          name: this.unquoteIdentifier(measureMatch[1]),
          hasDescription: false,
          hasSynonyms: false,
          hasEnrichmentStatus: false,
          completenessScore: 0,
        }
        continue
      }

      if (columnMatch) {
        finalize()
        current = {
          documentId: doc.id,
          documentName: doc.name,
          documentStatus: doc.status,
          tableName: currentTable,
          kind: 'column',
          name: this.unquoteIdentifier(columnMatch[1]),
          hasDescription: false,
          hasSynonyms: false,
          hasEnrichmentStatus: false,
          completenessScore: 0,
        }
        continue
      }

      if (partitionMatch) {
        finalize()
        continue
      }

      if (current) {
        if (/^annotation\s+['"]?Description['"]?\s*=/i.test(trimmed)) {
          current.hasDescription = true
        } else if (/^annotation\s+['"]?Synonyms['"]?\s*=/i.test(trimmed)) {
          current.hasSynonyms = true
        } else if (
          /^annotation\s+['"]?EnrichmentStatus['"]?\s*=/i.test(trimmed)
        ) {
          current.hasEnrichmentStatus = true
        }
      }
    }

    finalize()
    return items
  }

  private getMaturityStage(
    score: number,
  ): 'Initial' | 'Developing' | 'Advanced' | 'MCP Ready' {
    if (score < 40) return 'Initial'
    if (score < 70) return 'Developing'
    if (score < 90) return 'Advanced'
    return 'MCP Ready'
  }

  /* ------------------------------------------------------------------------ */
  /* Read path (cache-aware)                                                  */
  /* ------------------------------------------------------------------------ */

  async getSummary(
    orgId: string,
    query: DashboardQueryDto = {},
  ): Promise<DashboardSummaryResponse> {
    // Always verify org existence — guard, not cacheable data.
    await this.ensureOrganization(orgId)

    // ---- Cache-aside read ----
    let cacheKey: string | null = null
    if (this.summaryCacheTtlMs > 0) {
      cacheKey = await this.buildSummaryCacheKey(orgId, query)
      try {
        const cached = await this.cache.get<DashboardSummaryResponse>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`)
      }

      this.logger.debug(`Cache MISS ${cacheKey} — loading from database`)
    }

    // ---- Compute from DB ----
    const whereClause: {
      organizationId: string
      semanticModelId?: string
      status?: string
    } = {
      organizationId: orgId,
    }

    if (query.semanticModelId?.trim()) {
      whereClause.semanticModelId = query.semanticModelId.trim()
    }

    if (query.status && query.status !== 'all') {
      whereClause.status = query.status
    }

    const [docs, glossaryCount]: [TmdlDocument[], number] = await Promise.all([
      this.prisma.tmdlDocument.findMany({
        where: whereClause,
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.glossaryTerm.count({
        where: { organizationId: orgId },
      }),
    ])

    const weights = this.resolveWeights(query)
    const allObjects: TmdlObjectMetric[] = []
    const byDocument: DashboardSummaryResponse['byDocument'] = []

    for (const doc of docs) {
      const docObjects = this.parseTmdlObjects(doc)
      allObjects.push(...docObjects)

      const avgDocScore =
        docObjects.length > 0
          ? Number(
              (
                docObjects.reduce((acc, o) => acc + o.completenessScore, 0) /
                docObjects.length
              ).toFixed(2),
            )
          : 0

      byDocument.push({
        id: doc.id,
        name: doc.name,
        tableName: doc.tableName,
        status: doc.status,
        objectCount: docObjects.length,
        avgCompletenessPct: avgDocScore,
        updatedAt: doc.updatedAt,
      })
    }

    const totalObjects = allObjects.length
    const tablesCount = allObjects.filter((o) => o.kind === 'table').length
    const measuresCount = allObjects.filter((o) => o.kind === 'measure').length
    const columnsCount = allObjects.filter((o) => o.kind === 'column').length

    const describedCount = allObjects.filter((o) => o.hasDescription).length
    const synonymsCount = allObjects.filter((o) => o.hasSynonyms).length

    const completenessPct =
      totalObjects > 0
        ? Number(((describedCount / totalObjects) * 100).toFixed(2))
        : 0

    const manualReviewPct = 0

    const readinessPct =
      totalObjects > 0
        ? Number(
            (
              allObjects.reduce((acc, o) => acc + o.completenessScore, 0) /
              totalObjects
            ).toFixed(2),
          )
        : 0

    const mcpReadyPct = Number(
      (
        completenessPct * weights.completeness +
        manualReviewPct * weights.manualReview +
        readinessPct * weights.readiness
      ).toFixed(2),
    )

    const response: DashboardSummaryResponse = {
      organizationId: orgId,
      generatedAtUtc: new Date().toISOString(),
      filters: {
        semanticModelId: query.semanticModelId?.trim() || null,
        status: query.status || 'all',
        weights,
      },
      counts: {
        documents: docs.length,
        enrichedDocuments: docs.filter((d) => d.status === 'ENRICHED').length,
        rawDocuments: docs.filter((d) => d.status === 'RAW').length,
        glossaryTerms: glossaryCount,
        totalObjects,
        tables: tablesCount,
        measures: measuresCount,
        columns: columnsCount,
        objectsWithDescription: describedCount,
        objectsWithSynonyms: synonymsCount,
      },
      kpis: {
        completenessPct,
        manualReviewPct,
        readinessPct,
        mcpReadyPct,
        maturityStage: this.getMaturityStage(mcpReadyPct),
      },
      byDocument,
    }

    if (query.includeObjects !== false) {
      response.objects = allObjects
    }

    // ---- Cache write ----
    if (this.summaryCacheTtlMs > 0 && cacheKey) {
      try {
        await this.cache.set(cacheKey, response, this.summaryCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`)
      }
    }

    return response
  }

  /* ------------------------------------------------------------------------ */
  /* Write path — not cached, benefits from cached getSummary internally      */
  /* ------------------------------------------------------------------------ */

  async generateDefaultPbip(
    orgId: string,
    actorId: string,
    dto: ExportDashboardPbipDto = {},
  ): Promise<GeneratedPbipBundle> {
    // Uses cached summary when the filter combination matches a prior query.
    const summary = await this.getSummary(orgId, {
      semanticModelId: dto.semanticModelId,
      completenessWeight: dto.completenessWeight,
      manualReviewWeight: dto.manualReviewWeight,
      readinessWeight: dto.readinessWeight,
      includeObjects: true,
    })

    const artifactFormat = this.resolveArtifactFormat(dto)
    const rawTitle = dto.title?.trim() || 'Semantic Model Monitor'
    const projectName =
      rawTitle.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') ||
      'Semantic_Model_Monitor'

    const pages =
      Array.isArray(dto.pages) && dto.pages.length > 0
        ? dto.pages.map((p) => p.trim()).filter(Boolean)
        : [...DASHBOARD_PAGE_VALUES]

    const files: Record<string, string> = {}

    // .pbip root project & .pbi local project metadata
    files[`${projectName}.pbip`] = JSON.stringify(
      {
        $schema:
          'https://developer.microsoft.com/json-schemas/fabric/pbip/pbipProperties/1.0.0/schema.json',
        version: '1.0',
        artifacts: [{ report: { path: `${projectName}.Report` } }],
        settings: { enableAutoRecovery: true },
      },
      null,
      2,
    )

    files['.pbi/localSettings.json'] = JSON.stringify(
      {
        version: '1.0',
        artifactFormat,
        organizationId: orgId,
        generatedAtUtc: summary.generatedAtUtc,
      },
      null,
      2,
    )

    files['.pbi/editorSettings.json'] = JSON.stringify(
      {
        version: '1.0',
        modelSettings: {
          enableDirectQueryWarning: true,
          liveConnectRefreshWarning: true,
        },
      },
      null,
      2,
    )

    // .pbir report reference & PBIR definition files
    files[`${projectName}.Report/definition.pbir`] = JSON.stringify(
      {
        $schema:
          'https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/1.0.0/schema.json',
        version: '4.0',
        datasetReference: {
          byPath: { path: `../${projectName}.SemanticModel` },
        },
      },
      null,
      2,
    )

    files[`${projectName}.Report/definition/version.json`] = JSON.stringify(
      {
        $schema:
          'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/versionMetadata/1.0.0/schema.json',
        version: '2.0.0',
      },
      null,
      2,
    )

    files[`${projectName}.Report/definition/report.json`] = JSON.stringify(
      {
        $schema:
          'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/1.1.0/schema.json',
        title: rawTitle,
        pages: pages.map((displayName, idx) => ({
          name: `page_${idx + 1}`,
          displayName,
        })),
        summary,
      },
      null,
      2,
    )

    files[`${projectName}.Report/definition/pages/pages.json`] = JSON.stringify(
      {
        $schema:
          'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.0.0/schema.json',
        pageOrder: pages.map((_, idx) => `page_${idx + 1}`),
        activePageName: 'page_1',
      },
      null,
      2,
    )

    pages.forEach((displayName, idx) => {
      const pageId = `page_${idx + 1}`
      files[`${projectName}.Report/definition/pages/${pageId}/page.json`] =
        JSON.stringify(
          {
            $schema:
              'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/1.0.0/schema.json',
            name: pageId,
            displayName,
            displayOption: 'FitToPage',
            width: 1280,
            height: 720,
          },
          null,
          2,
        )
    })

    // SemanticModel + TMDL definition
    files[`${projectName}.SemanticModel/definition.pbism`] = JSON.stringify(
      {
        $schema:
          'https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json',
        version: '4.2',
        settings: {},
      },
      null,
      2,
    )

    files[`${projectName}.SemanticModel/definition/database.tmdl`] =
      'database\n\tcompatibilityLevel: 1606\n'

    const safeTitleTmdl = this.escapeTmdlString(rawTitle)
    const safeMaturityStage = this.escapeMString(summary.kpis.maturityStage)
    const safeGeneratedAt = this.escapeMString(summary.generatedAtUtc)

    const docRowsM =
      summary.byDocument.length > 0
        ? summary.byDocument
            .map((doc) => {
              const docName = this.escapeMString(doc.name)
              const tableName = this.escapeMString(doc.tableName ?? '')
              const status = this.escapeMString(doc.status)
              const updatedAt = this.escapeMString(
                doc.updatedAt instanceof Date
                  ? doc.updatedAt.toISOString()
                  : String(doc.updatedAt),
              )
              return `            {"${docName}", "${tableName}", "${status}", ${doc.objectCount}, ${doc.avgCompletenessPct}, "${updatedAt}"}`
            })
            .join(',\n')
        : '            {"No Documents", "", "NONE", 0, 0, ""}'

    const tmdlContent = [
      'model SemanticModelGovernance',
      '\tculture: en-US',
      '\tdefaultPowerBIDataSourceVersion: powerBI_V3',
      `\t/// Default semantic model generated for "${safeTitleTmdl}"`,
      '',
      'table GovernanceMetrics',
      '\tlineageTag: 9f4f20c4-4d89-4c5c-9c8b-7a9b6f0d1001',
      '',
      '\tcolumn MetricName',
      '\t\tdataType: string',
      '\t\tsourceColumn: MetricName',
      '',
      '\tcolumn MetricValue',
      '\t\tdataType: double',
      '\t\tsourceColumn: MetricValue',
      '\t\tformatString: 0.00',
      '',
      '\tcolumn MaturityStage',
      '\t\tdataType: string',
      '\t\tsourceColumn: MaturityStage',
      '',
      '\tcolumn GeneratedAtUtc',
      '\t\tdataType: string',
      '\t\tsourceColumn: GeneratedAtUtc',
      '',
      '\tmeasure \'MCP Ready %\' = CALCULATE(AVERAGE(GovernanceMetrics[MetricValue]), GovernanceMetrics[MetricName] = "McpReadyPct")',
      '\t\tformatString: 0.00"%"',
      '',
      '\tmeasure \'Metadata Completeness %\' = CALCULATE(AVERAGE(GovernanceMetrics[MetricValue]), GovernanceMetrics[MetricName] = "CompletenessPct")',
      '\t\tformatString: 0.00"%"',
      '',
      '\tmeasure \'Object Readiness %\' = CALCULATE(AVERAGE(GovernanceMetrics[MetricValue]), GovernanceMetrics[MetricName] = "ReadinessPct")',
      '\t\tformatString: 0.00"%"',
      '',
      '\tmeasure \'Manual Review %\' = CALCULATE(AVERAGE(GovernanceMetrics[MetricValue]), GovernanceMetrics[MetricName] = "ManualReviewPct")',
      '\t\tformatString: 0.00"%"',
      '',
      '\tpartition GovernanceMetrics-partition = m',
      '\t\tmode: import',
      '\t\tsource =',
      '\t\t\t\tlet',
      '\t\t\t\t    Source = #table(',
      '\t\t\t\t        {"MetricName", "MetricValue", "MaturityStage", "GeneratedAtUtc"},',
      '\t\t\t\t        {',
      `\t\t\t\t            {"CompletenessPct", ${summary.kpis.completenessPct}, "${safeMaturityStage}", "${safeGeneratedAt}"},`,
      `\t\t\t\t            {"ManualReviewPct", ${summary.kpis.manualReviewPct}, "${safeMaturityStage}", "${safeGeneratedAt}"},`,
      `\t\t\t\t            {"ReadinessPct", ${summary.kpis.readinessPct}, "${safeMaturityStage}", "${safeGeneratedAt}"},`,
      `\t\t\t\t            {"McpReadyPct", ${summary.kpis.mcpReadyPct}, "${safeMaturityStage}", "${safeGeneratedAt}"}`,
      '\t\t\t\t        }',
      '\t\t\t\t    )',
      '\t\t\t\tin',
      '\t\t\t\t    Source',
      '',
      'table DocumentsSummary',
      '\tlineageTag: 9f4f20c4-4d89-4c5c-9c8b-7a9b6f0d1002',
      '',
      '\tcolumn DocumentName',
      '\t\tdataType: string',
      '\t\tsourceColumn: DocumentName',
      '',
      '\tcolumn TableName',
      '\t\tdataType: string',
      '\t\tsourceColumn: TableName',
      '',
      '\tcolumn Status',
      '\t\tdataType: string',
      '\t\tsourceColumn: Status',
      '',
      '\tcolumn ObjectCount',
      '\t\tdataType: int64',
      '\t\tsourceColumn: ObjectCount',
      '',
      '\tcolumn AvgCompletenessPct',
      '\t\tdataType: double',
      '\t\tsourceColumn: AvgCompletenessPct',
      '\t\tformatString: 0.00"%"',
      '',
      '\tcolumn UpdatedAt',
      '\t\tdataType: string',
      '\t\tsourceColumn: UpdatedAt',
      '',
      "\tmeasure 'Total Objects' = SUM(DocumentsSummary[ObjectCount])",
      '\t\tformatString: #,0',
      '',
      "\tmeasure 'Avg Document Completeness %' = AVERAGE(DocumentsSummary[AvgCompletenessPct])",
      '\t\tformatString: 0.00"%"',
      '',
      '\tpartition DocumentsSummary-partition = m',
      '\t\tmode: import',
      '\t\tsource =',
      '\t\t\t\tlet',
      '\t\t\t\t    Source = #table(',
      '\t\t\t\t        {"DocumentName", "TableName", "Status", "ObjectCount", "AvgCompletenessPct", "UpdatedAt"},',
      '\t\t\t\t        {',
      docRowsM,
      '\t\t\t\t        }',
      '\t\t\t\t    )',
      '\t\t\t\tin',
      '\t\t\t\t    Source',
    ].join('\n')

    files[`${projectName}.SemanticModel/definition/model.tmdl`] = tmdlContent
    files['data/summary.json'] = JSON.stringify(summary, null, 2)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'dashboard.export_pbip',
      entity: 'dashboard',
      entityId: orgId,
      metadata: {
        projectName,
        artifactFormat,
        pagesCount: pages.length,
        mcpReadyPct: summary.kpis.mcpReadyPct,
      },
    })

    return {
      projectName,
      artifactFormat,
      files,
      summary,
    }
  }

  /* ------------------------------------------------------------------------ */
  /* ZIP / PBIX builders (pure, unchanged)                                    */
  /* ------------------------------------------------------------------------ */

  private createZipArchive(entries: ZipEntry[]): Buffer {
    const crcTable = new Uint32Array(256)
    for (let i = 0; i < 256; i += 1) {
      let c = i
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      crcTable[i] = c >>> 0
    }

    const crc32 = (buf: Buffer): number => {
      let crc = 0xffffffff
      for (let i = 0; i < buf.length; i += 1) {
        crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
      }
      return (crc ^ 0xffffffff) >>> 0
    }

    const localParts: Buffer[] = []
    const centralParts: Buffer[] = []
    let offset = 0

    for (const entry of entries) {
      const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
      const nameBuf = Buffer.from(normalizedPath, 'utf8')
      const dataBuf = Buffer.isBuffer(entry.content)
        ? entry.content
        : Buffer.from(entry.content, 'utf8')
      const checksum = crc32(dataBuf)

      const localHeader = Buffer.alloc(30)
      localHeader.writeUInt32LE(0x04034b50, 0)
      localHeader.writeUInt16LE(20, 4)
      localHeader.writeUInt16LE(0x0800, 6)
      localHeader.writeUInt16LE(0, 8)
      localHeader.writeUInt16LE(0, 10)
      localHeader.writeUInt16LE(0x0021, 12)
      localHeader.writeUInt32LE(checksum, 14)
      localHeader.writeUInt32LE(dataBuf.length, 18)
      localHeader.writeUInt32LE(dataBuf.length, 22)
      localHeader.writeUInt16LE(nameBuf.length, 26)
      localHeader.writeUInt16LE(0, 28)

      localParts.push(localHeader, nameBuf, dataBuf)

      const centralHeader = Buffer.alloc(46)
      centralHeader.writeUInt32LE(0x02014b50, 0)
      centralHeader.writeUInt16LE(20, 4)
      centralHeader.writeUInt16LE(20, 6)
      centralHeader.writeUInt16LE(0x0800, 8)
      centralHeader.writeUInt16LE(0, 10)
      centralHeader.writeUInt16LE(0, 12)
      centralHeader.writeUInt16LE(0x0021, 14)
      centralHeader.writeUInt32LE(checksum, 16)
      centralHeader.writeUInt32LE(dataBuf.length, 20)
      centralHeader.writeUInt32LE(dataBuf.length, 24)
      centralHeader.writeUInt16LE(nameBuf.length, 28)
      centralHeader.writeUInt16LE(0, 30)
      centralHeader.writeUInt16LE(0, 32)
      centralHeader.writeUInt16LE(0, 34)
      centralHeader.writeUInt16LE(0, 36)
      centralHeader.writeUInt32LE(0, 38)
      centralHeader.writeUInt32LE(offset, 42)

      centralParts.push(centralHeader, nameBuf)
      offset += localHeader.length + nameBuf.length + dataBuf.length
    }

    const centralDir = Buffer.concat(centralParts)
    const entryCount = entries.length

    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(entryCount, 8)
    eocd.writeUInt16LE(entryCount, 10)
    eocd.writeUInt32LE(centralDir.length, 12)
    eocd.writeUInt32LE(offset, 16)
    eocd.writeUInt16LE(0, 20)

    return Buffer.concat([...localParts, centralDir, eocd])
  }

  buildZipBuffer(
    bundle: GeneratedPbipBundle,
    mode: 'zip' | 'pbip' | 'pbi' | 'pbir' = 'zip',
  ): Buffer {
    const entries: ZipEntry[] = []

    for (const [relativePath, content] of Object.entries(bundle.files)) {
      if (mode === 'pbi') {
        if (
          relativePath.endsWith('.pbip') ||
          relativePath.startsWith('.pbi/')
        ) {
          entries.push({
            path: `${bundle.projectName}/${relativePath}`,
            content,
          })
        }
        continue
      }

      if (mode === 'pbir') {
        if (
          relativePath.includes('.Report/') ||
          relativePath.endsWith('.pbir')
        ) {
          entries.push({
            path: `${bundle.projectName}/${relativePath}`,
            content,
          })
        }
        continue
      }

      entries.push({
        path: `${bundle.projectName}/${relativePath}`,
        content,
      })
    }

    if (entries.length === 0) {
      for (const [relativePath, content] of Object.entries(bundle.files)) {
        entries.push({
          path: `${bundle.projectName}/${relativePath}`,
          content,
        })
      }
    }

    return this.createZipArchive(entries)
  }

  buildPbixBuffer(bundle: GeneratedPbipBundle): Buffer {
    const safeProjectName = this.escapeXml(bundle.projectName)
    const tmdlEntry =
      bundle.files[`${bundle.projectName}.SemanticModel/definition/model.tmdl`] ??
      ''
    const reportJsonEntry =
      bundle.files[`${bundle.projectName}.Report/definition/report.json`] ?? '{}'

    const contentTypesXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '  <Default Extension="json" ContentType="application/json" />',
      '  <Default Extension="tmdl" ContentType="text/plain; charset=utf-8" />',
      '  <Default Extension="xml" ContentType="application/xml" />',
      '  <Override PartName="/Version" ContentType="text/plain; charset=utf-8" />',
      '  <Override PartName="/Report/Layout" ContentType="application/json" />',
      '  <Override PartName="/DataModelSchema" ContentType="application/json" />',
      '</Types>',
    ].join('\n')

    const reportLayoutJson = JSON.stringify(
      {
        id: 0,
        reportId: bundle.summary.organizationId,
        name: safeProjectName,
        generatedAtUtc: bundle.summary.generatedAtUtc,
        config: JSON.stringify({
          version: '5.55',
          themeCollection: {
            baseTheme: {
              name: 'CY26SU07',
              version: '5.55',
              type: 2,
            },
          },
          activeSectionIndex: 0,
          defaultDrillFilterOtherVisuals: true,
        }),
        sections: (
          bundle.summary as DashboardSummaryResponse & {
            pages?: string[]
          }
        ).byDocument
          ? [
              {
                id: 0,
                name: 'ReportSection1',
                displayName: 'Semantic Model',
                width: 1280,
                height: 720,
                displayOption: 1,
                visualContainers: [],
              },
            ]
          : [],
        sourceReportDefinition: JSON.parse(reportJsonEntry),
      },
      null,
      2,
    )

    const dataModelSchemaJson = JSON.stringify(
      {
        name: safeProjectName,
        compatibilityLevel: 1606,
        generatedAtUtc: bundle.summary.generatedAtUtc,
        kpis: bundle.summary.kpis,
        counts: bundle.summary.counts,
        tmdlDefinition: tmdlEntry,
      },
      null,
      2,
    )

    const pbixEntries: ZipEntry[] = [
      { path: '[Content_Types].xml', content: contentTypesXml },
      { path: 'Version', content: '1.0' },
      { path: 'Report/Layout', content: reportLayoutJson },
      { path: 'DataModelSchema', content: dataModelSchemaJson },
      {
        path: 'SemanticModel/definition/model.tmdl',
        content: tmdlEntry,
      },
      {
        path: 'Metadata/summary.json',
        content: JSON.stringify(bundle.summary, null, 2),
      },
    ]

    return this.createZipArchive(pbixEntries)
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */