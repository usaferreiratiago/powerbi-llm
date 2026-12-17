import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import type { Cache } from 'cache-manager'
import { createHash } from 'node:crypto'
import { AiService } from '../ai/ai.service'
import { AuditService } from '../audit/audit.service'
import type {
  GlossaryTerm,
  Prisma,
  TmdlDocument,
} from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { CreateTmdlDto, EnrichTmdlDto, UpdateTmdlDto } from './dto/tmdl.dto'

type MemberAnnotations = {
  description?: string
  synonyms?: string[]
}

type AiEnrichmentPayload = {
  table?: MemberAnnotations
  measures?: Record<string, MemberAnnotations>
  columns?: Record<string, MemberAnnotations>
}

type GlossaryEntry = {
  id?: string
  term: string
  definition: string
  synonyms: string[]
}

type CandidateGlossaryTerm = {
  term: string
  definition: string
  synonyms: string[]
  sourceType: 'table' | 'measure' | 'column'
}

@Injectable()
export class TmdlService {
  private readonly logger = new Logger(TmdlService.name)
  private readonly listCacheTtlMs: number
  private readonly getCacheTtlMs: number
  private readonly aiCacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: TMDL_LIST_CACHE_TTL_MS       (default 300000 = 5 min). 0 disables.
    // Env: TMDL_GET_CACHE_TTL_MS        (default 600000 = 10 min). 0 disables.
    // Env: TMDL_AI_ENRICH_CACHE_TTL_MS  (default 1800000 = 30 min). 0 disables.
    this.listCacheTtlMs = this.resolveTtl('TMDL_LIST_CACHE_TTL_MS', 5 * 60_000)
    this.getCacheTtlMs = this.resolveTtl('TMDL_GET_CACHE_TTL_MS', 10 * 60_000)
    this.aiCacheTtlMs = this.resolveTtl(
      'TMDL_AI_ENRICH_CACHE_TTL_MS',
      30 * 60_000,
    )
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveTtl(envKey: string, defaultMs: number): number {
    const raw = this.config.get<string>(envKey)
    if (!raw) return defaultMs
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return defaultMs
    return parsed
  }

  private listCacheKey(orgId: string): string {
    return `tmdl:list:${orgId}`
  }

  private getCacheKey(orgId: string, id: string): string {
    return `tmdl:get:${orgId}:${id}`
  }

  private glossaryCacheKey(orgId: string): string {
    // Matches GlossaryService's key — shared cache entry across both services
    return `glossary:terms:${orgId}`
  }

  private aiCacheKey(
    rawContent: string,
    instructions: string | undefined,
    provider: string | undefined,
    model: string | undefined,
    glossary: GlossaryEntry[],
  ): string {
    const glossaryHash = createHash('sha256')
      .update(
        JSON.stringify(
          glossary.map((g) => ({ term: g.term, definition: g.definition })),
        ),
      )
      .digest('hex')
      .slice(0, 16)

    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          rawContent,
          instructions: instructions ?? null,
          provider: provider ?? null,
          model: model ?? null,
          glossaryHash,
        }),
      )
      .digest('hex')
      .slice(0, 32)

    return `tmdl:ai-enrich:${hash}`
  }

  private async invalidateListCache(orgId: string): Promise<void> {
    const key = this.listCacheKey(orgId)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated cache ${key}`)
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`)
    }
  }

  private async invalidateGetCache(orgId: string, id: string): Promise<void> {
    const key = this.getCacheKey(orgId, id)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated cache ${key}`)
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`)
    }
  }

  private async invalidateGlossaryCache(orgId: string): Promise<void> {
    const key = this.glossaryCacheKey(orgId)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated shared glossary cache ${key}`)
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`)
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Unchanged helpers                                                      */
  /* ---------------------------------------------------------------------- */

  private extractTableName(rawContent: string): string | null {
    const match = rawContent.match(/^\s*table\s+('[^']+'|\S+)/im)
    if (!match?.[1]) {
      return null
    }
    return this.unquoteIdentifier(match[1])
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

  private normalizeTermKey(value: string): string {
    return value
      .toLowerCase()
      .replace(/[_\s-]+/g, ' ')
      .trim()
  }

  private escapeTmdlString(value: string): string {
    return value.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim()
  }

  private extractSynonyms(rawSynonyms: Prisma.JsonValue | unknown): string[] {
    if (!Array.isArray(rawSynonyms)) {
      return []
    }

    return rawSynonyms
      .filter((item: unknown): item is string => typeof item === 'string')
      .map((item: string) => item.trim())
      .filter(Boolean)
  }

  private async ensureOrganization(orgId: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException('Organization not found.')
    }
  }

  private async loadGlossaryEntries(orgId: string): Promise<GlossaryEntry[]> {
    // Direct DB read — enrichment is rare (AI call dominates), and we want
    // the freshest glossary for AI context + term matching.
    const rows: GlossaryTerm[] = await this.prisma.glossaryTerm.findMany({
      where: { organizationId: orgId },
      orderBy: { term: 'asc' },
    })

    return rows.map(
      (row: GlossaryTerm): GlossaryEntry => ({
        id: row.id,
        term: row.term.trim(),
        definition: row.definition.trim(),
        synonyms: this.extractSynonyms(row.synonyms),
      }),
    )
  }

  private findGlossaryMatch(
    targetName: string,
    glossary: GlossaryEntry[],
  ): GlossaryEntry | undefined {
    const normalizedTarget = this.normalizeTermKey(targetName)
    if (!normalizedTarget) {
      return undefined
    }

    return glossary.find((entry) => {
      const normalizedTerm = this.normalizeTermKey(entry.term)
      if (normalizedTerm === normalizedTarget) {
        return true
      }

      return entry.synonyms.some(
        (syn: string) => this.normalizeTermKey(syn) === normalizedTarget,
      )
    })
  }

  private parseAiJsonResponse(rawOutput: string): AiEnrichmentPayload {
    const stripped = rawOutput
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim()

    try {
      const parsed = JSON.parse(stripped) as AiEnrichmentPayload
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      const firstBrace = stripped.indexOf('{')
      const lastBrace = stripped.lastIndexOf('}')
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          const sliced = stripped.slice(firstBrace, lastBrace + 1)
          const parsed = JSON.parse(sliced) as AiEnrichmentPayload
          return parsed && typeof parsed === 'object' ? parsed : {}
        } catch {
          return {}
        }
      }
      return {}
    }
  }

  /* ---------------------------------------------------------------------- */
  /* AI enrichment (cache-aware)                                            */
  /* ---------------------------------------------------------------------- */

  /**
   * Generates the AI enrichment plan, or returns a cached one.
   *
   * Only successful (non-empty) plans are cached — a failed AI call returns
   * `{}` and would keep failing if cached. The cache key includes a hash of
   * the glossary, so adding/changing glossary terms invalidates the plan and
   * forces a fresh AI call on the next enrich.
   *
   * Skips cache lookup entirely when `useAi === false` — no AI call, no cache.
   */
  private async generateAiEnrichment(
    orgId: string,
    actorId: string,
    rawContent: string,
    glossary: GlossaryEntry[],
    dto: EnrichTmdlDto,
  ): Promise<AiEnrichmentPayload> {
    if (dto.useAi === false) {
      return {}
    }

    const cacheKey = this.aiCacheKey(
      rawContent,
      dto.instructions,
      dto.provider,
      dto.model,
      glossary,
    )

    // ---- Cache-aside read ----
    if (this.aiCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<AiEnrichmentPayload>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`)
      }
      this.logger.debug(`Cache MISS ${cacheKey} — calling AI`)
    }

    // ---- Call AI ----
    let aiPayload: AiEnrichmentPayload = {}
    try {
      const glossaryContext =
        glossary.length > 0
          ? glossary
              .map(
                (g) =>
                  `- Term: "${g.term}" | Definition: "${g.definition}" | Synonyms: [${g.synonyms.join(', ')}]`,
              )
              .join('\n')
          : 'No glossary terms provided.'

      const prompt = [
        'Analyze this Power BI TMDL table definition and return ONLY a valid JSON object (no markdown fences, no commentary).',
        'Provide clear business-friendly descriptions and business synonyms in English for the table, measures, and columns so new terms can be registered in the enterprise business glossary.',
        'JSON schema:',
        '{',
        '  "table": { "description": "string", "synonyms": ["string"] },',
        '  "measures": { "<measureName>": { "description": "string", "synonyms": ["string"] } },',
        '  "columns": { "<columnName>": { "description": "string", "synonyms": ["string"] } }',
        '}',
        dto.instructions ? `Additional instructions: ${dto.instructions}` : '',
        'Organization Glossary:',
        glossaryContext,
        'TMDL Definition:',
        rawContent.slice(0, 24000),
      ]
        .filter(Boolean)
        .join('\n\n')

      const result = await this.aiService.generate(orgId, actorId, {
        provider: dto.provider,
        model: dto.model,
        prompt,
        temperature: 0.1,
        maxTokens: 2048,
      })

      aiPayload = this.parseAiJsonResponse(result.output)
    } catch (err) {
      this.logger.warn(
        `AI enrichment failed, using empty payload: ${err instanceof Error ? err.message : String(err)}`,
      )
      aiPayload = {}
    }

    // ---- Cache write (only successful/non-empty plans) ----
    const hasContent =
      Boolean(aiPayload.table) ||
      Object.keys(aiPayload.measures ?? {}).length > 0 ||
      Object.keys(aiPayload.columns ?? {}).length > 0

    if (hasContent && this.aiCacheTtlMs > 0) {
      try {
        await this.cache.set(cacheKey, aiPayload, this.aiCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`)
      }
    }

    return aiPayload
  }

  /* ---------------------------------------------------------------------- */
  /* Unchanged enrichment helpers                                           */
  /* ---------------------------------------------------------------------- */

  private collectCandidateTerms(
    rawContent: string,
    aiPayload: AiEnrichmentPayload,
  ): CandidateGlossaryTerm[] {
    const candidates: CandidateGlossaryTerm[] = []

    const pushCandidate = (
      rawName: string,
      annotations: MemberAnnotations | undefined,
      sourceType: 'table' | 'measure' | 'column',
    ) => {
      const cleanName = this.unquoteIdentifier(rawName)
      const description = annotations?.description?.trim()
      if (!cleanName || !description) {
        return
      }

      const rawSynonyms = Array.isArray(annotations?.synonyms)
        ? annotations.synonyms
        : []

      const synonyms = Array.from(
        new Set(
          rawSynonyms
            .filter((item: unknown): item is string => typeof item === 'string')
            .map((item: string) => item.trim())
            .filter(
              (item: string) =>
                Boolean(item) &&
                this.normalizeTermKey(item) !== this.normalizeTermKey(cleanName),
            ),
        ),
      ).slice(0, 20)

      candidates.push({
        term: cleanName.slice(0, 160),
        definition: description.slice(0, 4000),
        synonyms,
        sourceType,
      })
    }

    const tableName = this.extractTableName(rawContent)
    if (tableName && aiPayload.table) {
      pushCandidate(tableName, aiPayload.table, 'table')
    }

    if (aiPayload.measures && typeof aiPayload.measures === 'object') {
      for (const [measureName, annotations] of Object.entries(
        aiPayload.measures,
      )) {
        pushCandidate(measureName, annotations, 'measure')
      }
    }

    if (aiPayload.columns && typeof aiPayload.columns === 'object') {
      for (const [columnName, annotations] of Object.entries(
        aiPayload.columns,
      )) {
        pushCandidate(columnName, annotations, 'column')
      }
    }

    return candidates
  }

  private async syncAiTermsToGlossary(
    orgId: string,
    actorId: string,
    tmdlDocId: string,
    tmdlDocName: string,
    rawContent: string,
    existingGlossary: GlossaryEntry[],
    aiPayload: AiEnrichmentPayload,
  ): Promise<GlossaryTerm[]> {
    const candidates = this.collectCandidateTerms(rawContent, aiPayload)
    if (candidates.length === 0) {
      return []
    }

    const knownKeys = new Set<string>()
    for (const entry of existingGlossary) {
      knownKeys.add(this.normalizeTermKey(entry.term))
      for (const syn of entry.synonyms) {
        knownKeys.add(this.normalizeTermKey(syn))
      }
    }

    const toCreate: CandidateGlossaryTerm[] = []
    for (const candidate of candidates) {
      const normalized = this.normalizeTermKey(candidate.term)
      if (!normalized || knownKeys.has(normalized)) {
        continue
      }

      knownKeys.add(normalized)
      for (const syn of candidate.synonyms) {
        knownKeys.add(this.normalizeTermKey(syn))
      }
      toCreate.push(candidate)
    }

    if (toCreate.length === 0) {
      return []
    }

    const createdTerms: GlossaryTerm[] = await this.prisma.$transaction(
      toCreate.map((item) =>
        this.prisma.glossaryTerm.create({
          data: {
            organizationId: orgId,
            term: item.term,
            definition: item.definition,
            synonyms: item.synonyms,
          },
        }),
      ),
    )

    // Invalidate the shared glossary cache so the next GlossaryService.list()
    // (and the next TmdlService.enrich()) sees the newly created terms.
    await this.invalidateGlossaryCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'glossary.auto_created_from_tmdl',
      entity: 'glossary_term',
      entityId: tmdlDocId,
      metadata: {
        tmdlDocumentId: tmdlDocId,
        tmdlDocumentName: tmdlDocName,
        createdCount: createdTerms.length,
        terms: createdTerms.map((t: GlossaryTerm) => t.term),
      },
    })

    return createdTerms
  }

  private buildEnrichedTmdl(
    rawContent: string,
    glossary: GlossaryEntry[],
    aiPayload: AiEnrichmentPayload,
    enrichmentStatus: string,
  ): string {
    const lines = rawContent.split(/\r?\n/)
    const output: string[] = []

    type BlockKind = 'table' | 'measure' | 'column' | 'partition'
    let currentKind: BlockKind = 'table'
    let currentName = this.extractTableName(rawContent) ?? ''
    let currentIndent = ''
    let blockStartIndex = 0

    const flushBlockAnnotations = (
      kind: BlockKind,
      name: string,
      indent: string,
      startIdx: number,
    ) => {
      if (kind === 'partition') {
        return
      }

      const glossaryMatch = this.findGlossaryMatch(name, glossary)
      const aiData =
        kind === 'table'
          ? aiPayload.table
          : kind === 'measure'
            ? aiPayload.measures?.[name]
            : aiPayload.columns?.[name]

      const description =
        glossaryMatch?.definition || aiData?.description?.trim() || ''

      const combinedSynonyms = Array.from(
        new Set(
          [
            ...(glossaryMatch?.synonyms ?? []),
            ...(glossaryMatch ? [glossaryMatch.term] : []),
            ...(Array.isArray(aiData?.synonyms) ? aiData.synonyms : []),
          ]
            .map((item: unknown) => (typeof item === 'string' ? item.trim() : ''))
            .filter(Boolean),
        ),
      )

      const currentBlockText = output.slice(startIdx).join('\n')
      const annotationIndent = indent ? `${indent}\t` : '\t'

      if (
        description &&
        !/annotation\s+Description\s*=/i.test(currentBlockText)
      ) {
        output.push(
          `${annotationIndent}annotation Description = "${this.escapeTmdlString(description)}"`,
        )
      }

      if (
        combinedSynonyms.length > 0 &&
        !/annotation\s+Synonyms\s*=/i.test(currentBlockText)
      ) {
        output.push(
          `${annotationIndent}annotation Synonyms = "${this.escapeTmdlString(combinedSynonyms.join(', '))}"`,
        )
      }

      if (!/annotation\s+EnrichmentStatus\s*=/i.test(currentBlockText)) {
        output.push(
          `${annotationIndent}annotation EnrichmentStatus = "${this.escapeTmdlString(enrichmentStatus)}"`,
        )
      }
    }

    for (const line of lines) {
      const trimmed = line.trim()
      const indentMatch = line.match(/^(\s*)/)
      const indent = indentMatch?.[1] ?? ''

      const measureMatch = trimmed.match(/^measure\s+('[^']+'|\S+)/i)
      const columnMatch = trimmed.match(/^column\s+('[^']+'|\S+)/i)
      const partitionMatch = trimmed.match(/^partition\s+('[^']+'|\S+)/i)
      const tableMatch = trimmed.match(/^table\s+('[^']+'|\S+)/i)

      if (measureMatch || columnMatch || partitionMatch || tableMatch) {
        if (output.length > 0) {
          flushBlockAnnotations(
            currentKind,
            currentName,
            currentIndent,
            blockStartIndex,
          )
        }

        blockStartIndex = output.length

        if (measureMatch) {
          currentKind = 'measure'
          currentName = this.unquoteIdentifier(measureMatch[1])
          currentIndent = indent
        } else if (columnMatch) {
          currentKind = 'column'
          currentName = this.unquoteIdentifier(columnMatch[1])
          currentIndent = indent
        } else if (partitionMatch) {
          currentKind = 'partition'
          currentName = this.unquoteIdentifier(partitionMatch[1])
          currentIndent = indent
        } else if (tableMatch) {
          currentKind = 'table'
          currentName = this.unquoteIdentifier(tableMatch[1])
          currentIndent = indent
        }
      }

      output.push(line)
    }

    flushBlockAnnotations(
      currentKind,
      currentName,
      currentIndent,
      blockStartIndex,
    )

    return output.join('\n')
  }

  /* ---------------------------------------------------------------------- */
  /* Direct DB read — for mutations (bypasses cache)                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Direct DB read used by mutation methods (update, enrich, remove). Using
   * the cached `getById` here could return a stale row after a concurrent
   * write — the mutation would then act on outdated assumptions.
   */
  private async getDocDirect(
    orgId: string,
    id: string,
  ): Promise<TmdlDocument> {
    const doc = await this.prisma.tmdlDocument.findFirst({
      where: { id, organizationId: orgId },
    })

    if (!doc) {
      throw new NotFoundException('TMDL document not found.')
    }

    return doc
  }

  /* ---------------------------------------------------------------------- */
  /* Read paths — cache-aside                                                */
  /* ---------------------------------------------------------------------- */

  async list(orgId: string): Promise<TmdlDocument[]> {
    await this.ensureOrganization(orgId)

    if (this.listCacheTtlMs > 0) {
      const key = this.listCacheKey(orgId)
      try {
        const cached = await this.cache.get<TmdlDocument[]>(key)
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (${cached.length} doc${cached.length === 1 ? '' : 's'})`,
          )
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`)
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`)
    }

    const items = await this.prisma.tmdlDocument.findMany({
      where: { organizationId: orgId },
      orderBy: { updatedAt: 'desc' },
    })

    if (this.listCacheTtlMs > 0) {
      const key = this.listCacheKey(orgId)
      try {
        await this.cache.set(key, items, this.listCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`)
      }
    }

    return items
  }

  async getById(orgId: string, id: string): Promise<TmdlDocument> {
    await this.ensureOrganization(orgId)

    if (this.getCacheTtlMs > 0) {
      const key = this.getCacheKey(orgId, id)
      try {
        const cached = await this.cache.get<TmdlDocument>(key)
        if (cached) {
          this.logger.debug(`Cache HIT ${key}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`)
      }
      this.logger.debug(`Cache MISS ${key} — loading from database`)
    }

    const doc = await this.getDocDirect(orgId, id)

    if (this.getCacheTtlMs > 0) {
      const key = this.getCacheKey(orgId, id)
      try {
        await this.cache.set(key, doc, this.getCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`)
      }
    }

    return doc
  }

  /* ---------------------------------------------------------------------- */
  /* Write paths — mutations + cache invalidation                           */
  /* ---------------------------------------------------------------------- */

  async create(
    orgId: string,
    actorId: string,
    dto: CreateTmdlDto,
  ): Promise<TmdlDocument> {
    await this.ensureOrganization(orgId)

    const name = dto.name.trim()
    const rawContent = dto.rawContent.trim()
    if (!name || !rawContent) {
      throw new BadRequestException('Name and rawContent are required.')
    }

    const existing = await this.prisma.tmdlDocument.findUnique({
      where: {
        organizationId_name: {
          organizationId: orgId,
          name,
        },
      },
    })

    if (existing) {
      throw new BadRequestException(
        `A TMDL document named "${name}" already exists in this organization.`,
      )
    }

    const tableName = this.extractTableName(rawContent)

    const created = await this.prisma.tmdlDocument.create({
      data: {
        organizationId: orgId,
        semanticModelId: dto.semanticModelId ?? null,
        name,
        tableName,
        rawContent,
        enrichedContent: null,
        status: 'RAW',
      },
    })

    await this.invalidateListCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'tmdl.create',
      entity: 'tmdl_document',
      entityId: created.id,
      metadata: {
        name: created.name,
        tableName: created.tableName,
      },
    })

    return created
  }

  async update(
    orgId: string,
    id: string,
    actorId: string,
    dto: UpdateTmdlDto,
  ): Promise<TmdlDocument> {
    // Direct DB read for the guard — see getDocDirect docblock
    const existing = await this.getDocDirect(orgId, id)

    const nextName = dto.name ? dto.name.trim() : existing.name
    const nextRawContent = dto.rawContent
      ? dto.rawContent.trim()
      : existing.rawContent

    if (!nextName || !nextRawContent) {
      throw new BadRequestException('Name and rawContent cannot be empty.')
    }

    const updated = await this.prisma.tmdlDocument.update({
      where: { id: existing.id },
      data: {
        name: nextName,
        rawContent: nextRawContent,
        tableName: this.extractTableName(nextRawContent),
        semanticModelId:
          dto.semanticModelId !== undefined
            ? dto.semanticModelId
            : existing.semanticModelId,
      },
    })

    await Promise.all([
      this.invalidateListCache(orgId),
      this.invalidateGetCache(orgId, id),
    ])

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'tmdl.update',
      entity: 'tmdl_document',
      entityId: updated.id,
      metadata: {
        name: updated.name,
        tableName: updated.tableName,
      },
    })

    return updated
  }

  async enrich(
    orgId: string,
    id: string,
    actorId: string,
    dto: EnrichTmdlDto,
  ) {
    // Direct DB read — enrichment depends on the latest rawContent
    const doc = await this.getDocDirect(orgId, id)
    const existingGlossary = await this.loadGlossaryEntries(orgId)
    const useAi = dto.useAi !== false
    const syncToGlossary = dto.syncToGlossary !== false

    const aiPayload = await this.generateAiEnrichment(
      orgId,
      actorId,
      doc.rawContent,
      existingGlossary,
      dto,
    )

    const createdGlossaryTerms =
      useAi && syncToGlossary
        ? await this.syncAiTermsToGlossary(
            orgId,
            actorId,
            doc.id,
            doc.name,
            doc.rawContent,
            existingGlossary,
            aiPayload,
          )
        : []

    const combinedGlossary: GlossaryEntry[] = [
      ...existingGlossary,
      ...createdGlossaryTerms.map(
        (row: GlossaryTerm): GlossaryEntry => ({
          id: row.id,
          term: row.term.trim(),
          definition: row.definition.trim(),
          synonyms: this.extractSynonyms(row.synonyms),
        }),
      ),
    ]

    const enrichmentStatus =
      dto.enrichmentStatus?.trim() || 'Enriched - AI + Glossary'

    const enrichedContent = this.buildEnrichedTmdl(
      doc.rawContent,
      combinedGlossary,
      aiPayload,
      enrichmentStatus,
    )

    const updated = await this.prisma.tmdlDocument.update({
      where: { id: doc.id },
      data: {
        enrichedContent,
        status: 'ENRICHED',
      },
    })

    await Promise.all([
      this.invalidateListCache(orgId),
      this.invalidateGetCache(orgId, id),
    ])

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'tmdl.enrich',
      entity: 'tmdl_document',
      entityId: updated.id,
      metadata: {
        name: updated.name,
        tableName: updated.tableName,
        glossaryTermsCount: existingGlossary.length,
        createdGlossaryTermsCount: createdGlossaryTerms.length,
        createdGlossaryTerms: createdGlossaryTerms.map(
          (t: GlossaryTerm) => t.term,
        ),
        useAi,
        syncToGlossary,
      },
    })

    return {
      ...updated,
      createdGlossaryTermsCount: createdGlossaryTerms.length,
      createdGlossaryTerms: createdGlossaryTerms.map((t: GlossaryTerm) => ({
        id: t.id,
        term: t.term,
        definition: t.definition,
        synonyms: this.extractSynonyms(t.synonyms),
      })),
    }
  }

  async remove(orgId: string, id: string, actorId: string): Promise<void> {
    const existing = await this.getDocDirect(orgId, id)

    await this.prisma.tmdlDocument.delete({
      where: { id: existing.id },
    })

    await Promise.all([
      this.invalidateListCache(orgId),
      this.invalidateGetCache(orgId, id),
    ])

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'tmdl.delete',
      entity: 'tmdl_document',
      entityId: existing.id,
      metadata: {
        name: existing.name,
      },
    })
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */