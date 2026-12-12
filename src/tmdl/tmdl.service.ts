import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { AiService } from '../ai/ai.service'
import { AuditService } from '../audit/audit.service'
import type { GlossaryTerm } from '../generated/prisma/client'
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
  term: string
  definition: string
  synonyms: string[]
}

@Injectable()
export class TmdlService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly audit: AuditService,
  ) {}

  private extractTableName(rawContent: string): string | null {
    const match = rawContent.match(/^\s*table\s+('[^']+'|\S+)/im)
    if (!match?.[1]) {
      return null
    }
    return match[1].replace(/^'|'$/g, '').trim()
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
    return value.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim()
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
    const rows: GlossaryTerm[] = await this.prisma.glossaryTerm.findMany({
      where: { organizationId: orgId },
      orderBy: { term: 'asc' },
    })

    return rows.map((row: GlossaryTerm): GlossaryEntry => {
      const rawSynonyms: unknown[] = Array.isArray(row.synonyms)
        ? row.synonyms
        : []
      const synonyms: string[] = rawSynonyms
        .filter((s: unknown): s is string => typeof s === 'string')
        .map((s: string) => s.trim())
        .filter(Boolean)

      return {
        term: row.term.trim(),
        definition: row.definition.trim(),
        synonyms,
      }
    })
  }

  private findGlossaryMatch(
    targetName: string,
    glossary: GlossaryEntry[],
  ): GlossaryEntry | undefined {
    const normalizedTarget = targetName
      .toLowerCase()
      .replace(/[_\s-]+/g, ' ')
      .trim()
    if (!normalizedTarget) {
      return undefined
    }

    return glossary.find((entry) => {
      const normalizedTerm = entry.term
        .toLowerCase()
        .replace(/[_\s-]+/g, ' ')
        .trim()
      if (normalizedTerm === normalizedTarget) {
        return true
      }

      return entry.synonyms.some((syn) => {
        const normalizedSyn = syn
          .toLowerCase()
          .replace(/[_\s-]+/g, ' ')
          .trim()
        return normalizedSyn === normalizedTarget
      })
    })
  }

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

      const cleaned = result.output
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim()

      const parsed = JSON.parse(cleaned) as AiEnrichmentPayload
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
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
            .map((s) => s.trim())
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

  async list(orgId: string) {
    await this.ensureOrganization(orgId)

    return this.prisma.tmdlDocument.findMany({
      where: { organizationId: orgId },
      orderBy: { updatedAt: 'desc' },
    })
  }

  async getById(orgId: string, id: string) {
    await this.ensureOrganization(orgId)

    const doc = await this.prisma.tmdlDocument.findFirst({
      where: { id, organizationId: orgId },
    })

    if (!doc) {
      throw new NotFoundException('TMDL document not found.')
    }

    return doc
  }

  async create(orgId: string, actorId: string, dto: CreateTmdlDto) {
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
  ) {
    const existing = await this.getById(orgId, id)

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
    const doc = await this.getById(orgId, id)
    const glossary = await this.loadGlossaryEntries(orgId)
    const aiPayload = await this.generateAiEnrichment(
      orgId,
      actorId,
      doc.rawContent,
      glossary,
      dto,
    )

    const enrichmentStatus =
      dto.enrichmentStatus?.trim() || 'Enriched - AI + Glossary'

    const enrichedContent = this.buildEnrichedTmdl(
      doc.rawContent,
      glossary,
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

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'tmdl.enrich',
      entity: 'tmdl_document',
      entityId: updated.id,
      metadata: {
        name: updated.name,
        tableName: updated.tableName,
        glossaryTermsCount: glossary.length,
        useAi: dto.useAi !== false,
      },
    })

    return updated
  }

  async remove(orgId: string, id: string, actorId: string) {
    const existing = await this.getById(orgId, id)

    await this.prisma.tmdlDocument.delete({
      where: { id: existing.id },
    })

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