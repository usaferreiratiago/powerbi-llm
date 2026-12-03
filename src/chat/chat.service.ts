import { Injectable, NotFoundException } from '@nestjs/common'
import { AuditService } from '../audit/audit.service'
import type { GlossaryTerm, TmdlDocument } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { AskTmdlChatDto, ChatProvider } from './dto/chat.dto'

export type TmdlSourceReference = {
  documentId: string
  documentName: string
  tableName: string | null
  status: string
  relevanceScore: number
  matchedObjects: string[]
}

export type TmdlChatResponse = {
  organizationId: string
  question: string
  providerUsed: 'gemini' | 'claude' | 'openai' | 'local-context'
  modelUsed: string
  answer: string
  sources: TmdlSourceReference[]
  generatedAtUtc: string
}

type RankedTmdlDoc = {
  id: string
  name: string
  tableName: string | null
  status: string
  content: string
  score: number
  matchedObjects: string[]
}

type NormalizedGlossaryItem = {
  term: string
  definition: string
  synonyms: string[]
}

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async ensureOrganization(orgId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException('Organization not found.')
    }
  }

  private normalizeSynonyms(synonyms: unknown): string[] {
    if (!Array.isArray(synonyms)) {
      return []
    }
    return synonyms
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item): item is string => item.length > 0)
  }

  private extractObjectNames(content: string): string[] {
    const names: string[] = []
    const lines = content.split(/\r?\n/)

    for (const line of lines) {
      const match = line
        .trim()
        .match(/^(?:table|measure|column)\s+('(?:''|[^'])+'|\S+)/i)
      if (!match) continue
      const raw = match[1].trim()
      const cleaned =
        raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2
          ? raw.slice(1, -1).replace(/''/g, "'").trim()
          : raw
      if (cleaned && !names.includes(cleaned)) {
        names.push(cleaned)
      }
    }

    return names
  }

  private scoreRelevance(
    question: string,
    docText: string,
    objects: string[],
  ): {
    score: number
    matchedObjects: string[]
  } {
    const terms = question
      .toLowerCase()
      .split(/[^a-z0-9_à-ÿ]+/i)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)

    const lowerText = docText.toLowerCase()
    const matchedObjects = objects.filter((obj) => {
      const lowerObj = obj.toLowerCase()
      return terms.some((term) => lowerObj.includes(term))
    })

    if (terms.length === 0) {
      return { score: 1, matchedObjects: objects.slice(0, 8) }
    }

    let hits = 0
    for (const term of terms) {
      if (lowerText.includes(term)) {
        hits += 1
      }
    }

    const score =
      Number((hits / terms.length).toFixed(3)) + matchedObjects.length * 0.25

    return {
      score: Number(score.toFixed(3)),
      matchedObjects: matchedObjects.slice(0, 12),
    }
  }

  private buildContextPrompt(
    question: string,
    rankedDocs: RankedTmdlDoc[],
    glossaryTerms: NormalizedGlossaryItem[],
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
  ): string {
    const tmdlSections = rankedDocs
      .map((doc, idx) => {
        const clippedContent = doc.content.slice(0, 12000)
        return [
          `--- TMDL SOURCE #${idx + 1}: ${doc.name} (id=${doc.id}, table=${doc.tableName ?? 'N/A'}, status=${doc.status}) ---`,
          clippedContent,
        ].join('\n')
      })
      .join('\n\n')

    const glossarySection =
      glossaryTerms.length > 0
        ? glossaryTerms
            .slice(0, 40)
            .map(
              (g) =>
                `- ${g.term}: ${g.definition}${
                  g.synonyms.length > 0
                    ? ` [Synonyms: ${g.synonyms.join(', ')}]`
                    : ''
                }`,
            )
            .join('\n')
        : 'No glossary terms registered.'

    const historySection =
      history.length > 0
        ? history
            .slice(-6)
            .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
            .join('\n')
        : 'No prior messages.'

    return [
      'You are an AI assistant specialized in Power BI TMDL semantic models, DAX measures, columns, relationships, and metadata governance.',
      'Answer the user question strictly using the provided TMDL sources and glossary context.',
      'If something is not present in the provided TMDL files, state clearly that it is not found in the loaded TMDL documents.',
      'Be accurate, concise, and helpful.',
      '',
      '=== BUSINESS GLOSSARY ===',
      glossarySection,
      '',
      '=== TMDL DOCUMENTS ===',
      tmdlSections || 'No TMDL documents available.',
      '',
      '=== CONVERSATION HISTORY ===',
      historySection,
      '',
      '=== USER QUESTION ===',
      question,
    ].join('\n')
  }

  private async callGemini(
    prompt: string,
    model?: string,
  ): Promise<{
    provider: 'gemini'
    model: string
    text: string
  } | null> {
    const apiKey = process.env.GEMINI_API_KEY?.trim()
    if (!apiKey) return null

    const targetModel =
      model?.trim() || process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash'
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      }),
    })

    if (!res.ok) {
      throw new Error(`Gemini API failed with status ${res.status}`)
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> }
      }>
    }
    const text =
      data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('')
        .trim() || ''

    if (!text) return null
    return { provider: 'gemini', model: targetModel, text }
  }

  private async callClaude(
    prompt: string,
    model?: string,
  ): Promise<{
    provider: 'claude'
    model: string
    text: string
  } | null> {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim()
    if (!apiKey) return null

    const targetModel =
      model?.trim() ||
      process.env.ANTHROPIC_MODEL?.trim() ||
      'claude-sonnet-4-5'

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: targetModel,
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
      }),
    })

    if (!res.ok) {
      throw new Error(`Claude API failed with status ${res.status}`)
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>
    }
    const text =
      data.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('')
        .trim() || ''

    if (!text) return null
    return { provider: 'claude', model: targetModel, text }
  }

  private async callOpenAi(
    prompt: string,
    model?: string,
  ): Promise<{
    provider: 'openai'
    model: string
    text: string
  } | null> {
    const apiKey = process.env.OPENAI_API_KEY?.trim()
    if (!apiKey) return null

    const targetModel =
      model?.trim() || process.env.OPENAI_MODEL?.trim() || 'gpt-4.1-mini'

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: targetModel,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
      }),
    })

    if (!res.ok) {
      throw new Error(`OpenAI API failed with status ${res.status}`)
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const text = data.choices?.[0]?.message?.content?.trim() || ''

    if (!text) return null
    return { provider: 'openai', model: targetModel, text }
  }

  private buildFallbackAnswer(
    question: string,
    rankedDocs: RankedTmdlDoc[],
  ): string {
    if (rankedDocs.length === 0) {
      return 'No TMDL documents were found for the current filter criteria. Upload or select a TMDL document first.'
    }

    const lines: string[] = [
      `No external LLM API key is configured, so here is a direct TMDL context summary for: "${question}"`,
      '',
    ]

    for (const doc of rankedDocs.slice(0, 5)) {
      const objects = this.extractObjectNames(doc.content)
      const highlighted =
        doc.matchedObjects.length > 0
          ? doc.matchedObjects
          : objects.slice(0, 10)
      lines.push(
        `- **${doc.name}** (status: ${doc.status}${
          doc.tableName ? `, table: ${doc.tableName}` : ''
        }): ${objects.length} objects detected${
          highlighted.length > 0 ? ` — ${highlighted.join(', ')}` : ''
        }.`,
      )
    }

    return lines.join('\n')
  }

  async ask(
    orgId: string,
    actorId: string,
    dto: AskTmdlChatDto,
  ): Promise<TmdlChatResponse> {
    await this.ensureOrganization(orgId)

    const whereClause: {
      organizationId: string
      semanticModelId?: string
      status?: string
      id?: { in: string[] }
    } = {
      organizationId: orgId,
    }

    if (dto.semanticModelId?.trim()) {
      whereClause.semanticModelId = dto.semanticModelId.trim()
    }

    if (dto.status && dto.status !== 'all') {
      whereClause.status = dto.status
    }

    if (Array.isArray(dto.documentIds) && dto.documentIds.length > 0) {
      whereClause.id = { in: dto.documentIds }
    }

    const [docs, glossaryTerms]: [TmdlDocument[], GlossaryTerm[]] =
      await Promise.all([
        this.prisma.tmdlDocument.findMany({
          where: whereClause,
          orderBy: { updatedAt: 'desc' },
        }),
        this.prisma.glossaryTerm.findMany({
          where: { organizationId: orgId },
          orderBy: { term: 'asc' },
        }),
      ])

    const maxDocs = dto.maxContextDocs ?? 8
    const ranked: RankedTmdlDoc[] = docs
      .map((doc) => {
        const effectiveContent = doc.enrichedContent || doc.rawContent || ''
        const objects = this.extractObjectNames(effectiveContent)
        const { score, matchedObjects } = this.scoreRelevance(
          dto.question,
          effectiveContent,
          objects,
        )
        return {
          id: doc.id,
          name: doc.name,
          tableName: doc.tableName,
          status: doc.status,
          content: effectiveContent,
          score,
          matchedObjects,
        }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, maxDocs)

    const normalizedGlossary: NormalizedGlossaryItem[] = glossaryTerms.map(
      (g) => ({
        term: g.term,
        definition: g.definition,
        synonyms: this.normalizeSynonyms(g.synonyms),
      }),
    )

    const prompt = this.buildContextPrompt(
      dto.question,
      ranked,
      normalizedGlossary,
      dto.history ?? [],
    )

    const preferredProvider: ChatProvider = dto.provider ?? 'auto'
    let llmResult: {
      provider: 'gemini' | 'claude' | 'openai'
      model: string
      text: string
    } | null = null

    const tryProvider = async (p: 'gemini' | 'claude' | 'openai') => {
      if (p === 'gemini') return this.callGemini(prompt, dto.model)
      if (p === 'claude') return this.callClaude(prompt, dto.model)
      return this.callOpenAi(prompt, dto.model)
    }

    if (preferredProvider === 'auto') {
      for (const candidate of ['gemini', 'claude', 'openai'] as const) {
        try {
          llmResult = await tryProvider(candidate)
          if (llmResult) break
        } catch {
          // Continue to next available provider
        }
      }
    } else {
      try {
        llmResult = await tryProvider(preferredProvider)
      } catch {
        llmResult = null
      }
    }

    const answer =
      llmResult?.text || this.buildFallbackAnswer(dto.question, ranked)

    const sources: TmdlSourceReference[] = ranked.map((doc) => ({
      documentId: doc.id,
      documentName: doc.name,
      tableName: doc.tableName,
      status: doc.status,
      relevanceScore: doc.score,
      matchedObjects: doc.matchedObjects,
    }))

    const response: TmdlChatResponse = {
      organizationId: orgId,
      question: dto.question,
      providerUsed: llmResult?.provider ?? 'local-context',
      modelUsed: llmResult?.model ?? 'tmdl-parser-v1',
      answer,
      sources,
      generatedAtUtc: new Date().toISOString(),
    }

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'chat.ask_tmdl',
      entity: 'chat',
      entityId: orgId,
      metadata: {
        providerUsed: response.providerUsed,
        modelUsed: response.modelUsed,
        sourcesCount: sources.length,
      },
    })

    return response
  }
}