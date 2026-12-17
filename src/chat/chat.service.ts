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
import type {
  ChatMessage,
  ChatSession,
  GlossaryTerm,
  Prisma,
  TmdlDocument,
} from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import {
  AskTmdlChatDto,
  ChatProvider,
  CreateChatSessionDto,
  UpdateChatSessionDto,
} from './dto/chat.dto'

export type TmdlSourceReference = {
  documentId: string
  documentName: string
  tableName: string | null
  status: string
  relevanceScore: number
  matchedObjects: string[]
}

export type ChatSessionSummary = {
  id: string
  organizationId: string
  userId: string | null
  semanticModelId: string | null
  title: string
  isPinned: boolean
  messageCount: number
  createdAt: string
  updatedAt: string
}

export type StoredChatMessageView = {
  id: string
  sessionId: string
  organizationId: string
  role: 'user' | 'assistant' | 'system'
  content: string
  providerUsed: string | null
  modelUsed: string | null
  sources: TmdlSourceReference[]
  createdAt: string
}

export type ChatSessionDetail = ChatSessionSummary & {
  messages: StoredChatMessageView[]
}

export type TmdlChatResponse = {
  sessionId: string | null
  userMessageId: string | null
  assistantMessageId: string | null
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

type SessionWithCount = ChatSession & {
  _count?: { messages: number }
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name)
  private readonly listCacheTtlMs: number
  private readonly sessionDetailCacheTtlMs: number
  private readonly tmdlDocsCacheTtlMs: number
  private readonly glossaryCacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Environment variables:
    // - CHAT_LIST_CACHE_TTL_MS       (default 30000)   listSessions cache
    // - CHAT_SESSION_CACHE_TTL_MS    (default 30000)   getSession cache
    // - CHAT_TMDL_CACHE_TTL_MS       (default 300000)  TMDL docs cache in ask
    // - CHAT_GLOSSARY_CACHE_TTL_MS   (default 600000)  glossary cache in ask
    // A value of 0 disables that cache.
    this.listCacheTtlMs = this.resolveTtl('CHAT_LIST_CACHE_TTL_MS', 30_000)
    this.sessionDetailCacheTtlMs = this.resolveTtl(
      'CHAT_SESSION_CACHE_TTL_MS',
      30_000,
    )
    this.tmdlDocsCacheTtlMs = this.resolveTtl(
      'CHAT_TMDL_CACHE_TTL_MS',
      5 * 60 * 1000,
    )
    this.glossaryCacheTtlMs = this.resolveTtl(
      'CHAT_GLOSSARY_CACHE_TTL_MS',
      10 * 60 * 1000,
    )
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveTtl(envKey: string, defaultMs: number): number {
    const raw = this.config.get<string>(envKey)
    if (!raw) return defaultMs
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return defaultMs
    return parsed
  }

  private hashFilters(filters: Record<string, unknown>): string {
    return createHash('sha256')
      .update(JSON.stringify(filters))
      .digest('hex')
      .slice(0, 16)
  }

  private sessionListVersionKey(orgId: string): string {
    return `chat:sessions:version:${orgId}`
  }

  private async getSessionListVersion(orgId: string): Promise<number> {
    try {
      const v = await this.cache.get<number>(this.sessionListVersionKey(orgId))
      return typeof v === 'number' ? v : 1
    } catch (err) {
      this.logger.warn(`Failed to read list version: ${String(err)}`)
      return 1
    }
  }

  private async bumpSessionListVersion(orgId: string): Promise<void> {
    try {
      const key = this.sessionListVersionKey(orgId)
      const current = (await this.cache.get<number>(key)) ?? 1
      // Long TTL so the version counter outlives any list entries that
      // reference older versions. If it expires, the next read resets to 1
      // and old entries (with higher versions) expire via their own TTLs.
      await this.cache.set(key, current + 1, 365 * 24 * 60 * 60 * 1000)
      this.logger.debug(`Bumped list version for ${orgId} to ${current + 1}`)
    } catch (err) {
      this.logger.warn(`Failed to bump list version: ${String(err)}`)
    }
  }

  private sessionDetailKey(orgId: string, sessionId: string): string {
    return `chat:session:${orgId}:${sessionId}`
  }

  private async invalidateSessionDetail(
    orgId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      await this.cache.del(this.sessionDetailKey(orgId, sessionId))
      this.logger.debug(`Invalidated session detail cache for ${sessionId}`)
    } catch (err) {
      this.logger.warn(
        `Failed to invalidate session detail cache: ${String(err)}`,
      )
    }
  }

  private tmdlDocsCacheKey(
    orgId: string,
    semanticModelId?: string,
    status?: string,
  ): string {
    const hash = this.hashFilters({
      semanticModelId: semanticModelId?.trim() || null,
      status: status && status !== 'all' ? status.trim().toUpperCase() : null,
    })
    return `chat:tmdl-docs:${orgId}:${hash}`
  }

  private glossaryCacheKey(orgId: string): string {
    return `chat:glossary:${orgId}`
  }

  /**
   * Cache-aside read of TMDL documents for (org, semanticModelId?, status?).
   *
   * NOTE: cached payload includes rawContent and enrichedContent (up to
   * 250KB each). Memory usage scales with document count. For large sets
   * consider lowering CHAT_TMDL_CACHE_TTL_MS or raising CacheModule max.
   * Date fields become strings after JSON round-trip; `ask` does not read
   * them as Date objects, so this is safe today.
   */
  private async getCachedTmdlDocs(
    orgId: string,
    semanticModelId?: string,
    status?: string,
  ): Promise<TmdlDocument[]> {
    const cacheKey = this.tmdlDocsCacheKey(orgId, semanticModelId, status)

    if (this.tmdlDocsCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<TmdlDocument[]>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`)
      }
    }

    this.logger.debug(
      `Cache MISS ${cacheKey} — loading from database${
        this.tmdlDocsCacheTtlMs === 0 ? ' (caching disabled)' : ''
      }`,
    )

    const whereClause: Prisma.TmdlDocumentWhereInput = {
      organizationId: orgId,
    }
    if (semanticModelId?.trim()) {
      whereClause.semanticModelId = semanticModelId.trim()
    }
    if (status && status !== 'all') {
      whereClause.status = status
    }

    const docs = await this.prisma.tmdlDocument.findMany({
      where: whereClause,
      orderBy: { updatedAt: 'desc' },
    })

    if (this.tmdlDocsCacheTtlMs > 0) {
      try {
        await this.cache.set(cacheKey, docs, this.tmdlDocsCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`)
      }
    }

    return docs
  }

  /**
   * Cache-aside read of glossary terms for an organization.
   * Changes propagate via TTL (default 10 min). To force immediate
   * propagation, GlossaryModule can call `invalidateGlossaryCache(orgId)`.
   */
  private async getCachedGlossary(orgId: string): Promise<GlossaryTerm[]> {
    const cacheKey = this.glossaryCacheKey(orgId)

    if (this.glossaryCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<GlossaryTerm[]>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`)
      }
    }

    this.logger.debug(
      `Cache MISS ${cacheKey} — loading from database${
        this.glossaryCacheTtlMs === 0 ? ' (caching disabled)' : ''
      }`,
    )

    const terms = await this.prisma.glossaryTerm.findMany({
      where: { organizationId: orgId },
      orderBy: { term: 'asc' },
    })

    if (this.glossaryCacheTtlMs > 0) {
      try {
        await this.cache.set(cacheKey, terms, this.glossaryCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`)
      }
    }

    return terms
  }

  /* ------------------------------------------------------------------------ */
  /* Public cache invalidation (for cross-module coordination)                */
  /* ------------------------------------------------------------------------ */

  /** Call from GlossaryModule after glossary mutations. */
  async invalidateGlossaryCache(orgId: string): Promise<void> {
    try {
      await this.cache.del(this.glossaryCacheKey(orgId))
      this.logger.debug(`Invalidated glossary cache for ${orgId}`)
    } catch (err) {
      this.logger.warn(`Failed to invalidate glossary cache: ${String(err)}`)
    }
  }

  /** Call from TmdlModule after TMDL mutations for a given (model, status). */
  async invalidateTmdlDocsCache(
    orgId: string,
    semanticModelId?: string,
    status?: string,
  ): Promise<void> {
    try {
      await this.cache.del(
        this.tmdlDocsCacheKey(orgId, semanticModelId, status),
      )
      this.logger.debug(
        `Invalidated TMDL docs cache for ${orgId} (model=${semanticModelId ?? 'any'}, status=${status ?? 'any'})`,
      )
    } catch (err) {
      this.logger.warn(`Failed to invalidate TMDL docs cache: ${String(err)}`)
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Existing helpers (unchanged)                                             */
  /* ------------------------------------------------------------------------ */

  private async ensureOrganization(orgId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException('Organization not found.')
    }
  }

  private async resolveValidUserId(actorId: string): Promise<string | null> {
    const trimmed = actorId?.trim()
    if (!trimmed || trimmed === 'system') {
      return null
    }

    const user = await this.prisma.user.findUnique({
      where: { id: trimmed },
      select: { id: true },
    })

    return user?.id ?? null
  }

  private async resolveValidSemanticModelId(
    orgId: string,
    semanticModelId?: string,
  ): Promise<string | null> {
    const trimmed = semanticModelId?.trim()
    if (!trimmed) {
      return null
    }

    const model = await this.prisma.semanticModel.findFirst({
      where: {
        id: trimmed,
        organizationId: orgId,
      },
      select: { id: true },
    })

    return model?.id ?? null
  }

  private deriveSessionTitle(question: string, explicitTitle?: string): string {
    const custom = explicitTitle?.trim()
    if (custom) {
      return custom.slice(0, 200)
    }

    const singleLine = question.replace(/\s+/g, ' ').trim()
    if (singleLine.length <= 72) {
      return singleLine
    }
    return `${singleLine.slice(0, 69)}...`
  }

  private parseStoredSources(raw: unknown): TmdlSourceReference[] {
    if (!Array.isArray(raw)) {
      return []
    }
    return raw.filter(
      (item): item is TmdlSourceReference =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as TmdlSourceReference).documentId === 'string' &&
        typeof (item as TmdlSourceReference).documentName === 'string',
    )
  }

  private toSessionSummary(session: SessionWithCount): ChatSessionSummary {
    return {
      id: session.id,
      organizationId: session.organizationId,
      userId: session.userId,
      semanticModelId: session.semanticModelId,
      title: session.title,
      isPinned: session.isPinned,
      messageCount: session._count?.messages ?? 0,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    }
  }

  private toMessageView(message: ChatMessage): StoredChatMessageView {
    return {
      id: message.id,
      sessionId: message.sessionId,
      organizationId: message.organizationId,
      role: message.role.toLowerCase() as 'user' | 'assistant' | 'system',
      content: message.content,
      providerUsed: message.providerUsed,
      modelUsed: message.modelUsed,
      sources: this.parseStoredSources(message.sources),
      createdAt: message.createdAt.toISOString(),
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
  ): { score: number; matchedObjects: string[] } {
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
            .slice(-10)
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
  ): Promise<{ provider: 'gemini'; model: string; text: string } | null> {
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
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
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
  ): Promise<{ provider: 'claude'; model: string; text: string } | null> {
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
  ): Promise<{ provider: 'openai'; model: string; text: string } | null> {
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

  /* ------------------------------------------------------------------------ */
  /* Session CRUD (cache-aware)                                               */
  /* ------------------------------------------------------------------------ */

  async createSession(
    orgId: string,
    actorId: string,
    dto: CreateChatSessionDto,
  ): Promise<ChatSessionSummary> {
    await this.ensureOrganization(orgId)

    const [userId, semanticModelId] = await Promise.all([
      this.resolveValidUserId(actorId),
      this.resolveValidSemanticModelId(orgId, dto.semanticModelId),
    ])

    const session = await this.prisma.chatSession.create({
      data: {
        organizationId: orgId,
        userId,
        semanticModelId,
        title: dto.title?.trim() || 'New TMDL Conversation',
      },
      include: {
        _count: { select: { messages: true } },
      },
    })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'chat.session.create',
      entity: 'chat_session',
      entityId: session.id,
      metadata: { semanticModelId: session.semanticModelId },
    })

    await this.bumpSessionListVersion(orgId)

    return this.toSessionSummary(session)
  }

  async listSessions(
    orgId: string,
    options?: { userId?: string; semanticModelId?: string; limit?: number },
  ): Promise<ChatSessionSummary[]> {
    await this.ensureOrganization(orgId)

    const limit =
      options?.limit && options.limit > 0 ? Math.min(options.limit, 100) : 50
    const userId = options?.userId?.trim()
    const semanticModelId = options?.semanticModelId?.trim()

    let cacheKey: string | null = null
    if (this.listCacheTtlMs > 0) {
      const version = await this.getSessionListVersion(orgId)
      const filtersHash = this.hashFilters({
        userId: userId ?? null,
        semanticModelId: semanticModelId ?? null,
        limit,
      })
      cacheKey = `chat:sessions:${orgId}:v${version}:${filtersHash}`

      try {
        const cached = await this.cache.get<ChatSessionSummary[]>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed: ${String(err)}`)
      }

      this.logger.debug(`Cache MISS ${cacheKey} — loading from database`)
    }

    const sessions: SessionWithCount[] =
      await this.prisma.chatSession.findMany({
        where: {
          organizationId: orgId,
          ...(userId ? { userId } : {}),
          ...(semanticModelId ? { semanticModelId } : {}),
        },
        include: { _count: { select: { messages: true } } },
        orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }],
        take: limit,
      })

    const result = sessions.map((s) => this.toSessionSummary(s))

    if (this.listCacheTtlMs > 0 && cacheKey) {
      try {
        await this.cache.set(cacheKey, result, this.listCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed: ${String(err)}`)
      }
    }

    return result
  }

  async getSession(
    orgId: string,
    sessionId: string,
  ): Promise<ChatSessionDetail> {
    await this.ensureOrganization(orgId)

    const cacheKey = this.sessionDetailKey(orgId, sessionId)

    if (this.sessionDetailCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<ChatSessionDetail>(cacheKey)
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`)
          return cached
        }
      } catch (err) {
        this.logger.warn(`Cache read failed: ${String(err)}`)
      }

      this.logger.debug(`Cache MISS ${cacheKey} — loading from database`)
    }

    const session = await this.prisma.chatSession.findFirst({
      where: { id: sessionId, organizationId: orgId },
      include: {
        _count: { select: { messages: true } },
        messages: {
          where: { organizationId: orgId },
          orderBy: { createdAt: 'asc' },
        },
      },
    })

    if (!session) {
      throw new NotFoundException(
        `Chat session ${sessionId} not found in organization ${orgId}.`,
      )
    }

    const result: ChatSessionDetail = {
      ...this.toSessionSummary(session),
      messages: session.messages.map((msg: ChatMessage) =>
        this.toMessageView(msg),
      ),
    }

    if (this.sessionDetailCacheTtlMs > 0) {
      try {
        await this.cache.set(cacheKey, result, this.sessionDetailCacheTtlMs)
      } catch (err) {
        this.logger.warn(`Cache write failed: ${String(err)}`)
      }
    }

    return result
  }

  async updateSession(
    orgId: string,
    sessionId: string,
    actorId: string,
    dto: UpdateChatSessionDto,
  ): Promise<ChatSessionSummary> {
    await this.ensureOrganization(orgId)

    const existing = await this.prisma.chatSession.findFirst({
      where: { id: sessionId, organizationId: orgId },
      select: { id: true },
    })

    if (!existing) {
      throw new NotFoundException(
        `Chat session ${sessionId} not found in organization ${orgId}.`,
      )
    }

    const updated = await this.prisma.chatSession.update({
      where: { id: existing.id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
      },
      include: { _count: { select: { messages: true } } },
    })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'chat.session.update',
      entity: 'chat_session',
      entityId: updated.id,
      metadata: { title: updated.title, isPinned: updated.isPinned },
    })

    await Promise.all([
      this.bumpSessionListVersion(orgId),
      this.invalidateSessionDetail(orgId, sessionId),
    ])

    return this.toSessionSummary(updated)
  }

  async deleteSession(
    orgId: string,
    sessionId: string,
    actorId: string,
  ): Promise<void> {
    await this.ensureOrganization(orgId)

    const existing = await this.prisma.chatSession.findFirst({
      where: { id: sessionId, organizationId: orgId },
      select: { id: true },
    })

    if (!existing) {
      throw new NotFoundException(
        `Chat session ${sessionId} not found in organization ${orgId}.`,
      )
    }

    await this.prisma.chatSession.delete({ where: { id: existing.id } })

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'chat.session.delete',
      entity: 'chat_session',
      entityId: existing.id,
    })

    await Promise.all([
      this.bumpSessionListVersion(orgId),
      this.invalidateSessionDetail(orgId, sessionId),
    ])
  }

  /* ------------------------------------------------------------------------ */
  /* Ask (cache-aware)                                                        */
  /* ------------------------------------------------------------------------ */

  async ask(
    orgId: string,
    actorId: string,
    dto: AskTmdlChatDto,
  ): Promise<TmdlChatResponse> {
    await this.ensureOrganization(orgId)

    const shouldPersist = dto.persist !== false
    let activeSessionId: string | null = null
    let effectiveHistory: Array<{
      role: 'user' | 'assistant'
      content: string
    }> = dto.history ?? []

    if (dto.sessionId?.trim()) {
      const existingSession = await this.prisma.chatSession.findFirst({
        where: { id: dto.sessionId.trim(), organizationId: orgId },
        include: {
          messages: {
            where: { organizationId: orgId },
            orderBy: { createdAt: 'asc' },
            take: 20,
          },
        },
      })

      if (!existingSession) {
        throw new NotFoundException(
          `Chat session ${dto.sessionId.trim()} not found in organization ${orgId}.`,
        )
      }

      activeSessionId = existingSession.id

      if (!dto.history || dto.history.length === 0) {
        effectiveHistory = existingSession.messages
          .filter(
            (m: ChatMessage) => m.role === 'USER' || m.role === 'ASSISTANT',
          )
          .map((m: ChatMessage) => ({
            role: m.role === 'USER' ? ('user' as const) : ('assistant' as const),
            content: m.content,
          }))
      }
    }

    const isNewSession = shouldPersist && !activeSessionId

    // Cached context queries (biggest win: skips 2 DB queries per ask)
    const [allDocs, glossaryTerms] = await Promise.all([
      this.getCachedTmdlDocs(orgId, dto.semanticModelId, dto.status),
      this.getCachedGlossary(orgId),
    ])

    let docs = allDocs
    if (Array.isArray(dto.documentIds) && dto.documentIds.length > 0) {
      const idSet = new Set(dto.documentIds)
      docs = allDocs.filter((d) => idSet.has(d.id))
    }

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
      effectiveHistory,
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

    const providerUsed = llmResult?.provider ?? 'local-context'
    const modelUsed = llmResult?.model ?? 'tmdl-parser-v1'
    const generatedAtUtc = new Date().toISOString()

    let userMessageId: string | null = null
    let assistantMessageId: string | null = null

    if (shouldPersist) {
      const prismaSources = JSON.parse(
        JSON.stringify(sources),
      ) as Prisma.InputJsonValue

      if (activeSessionId) {
        const [savedUserMsg, savedAssistantMsg] =
          await this.prisma.$transaction([
            this.prisma.chatMessage.create({
              data: {
                sessionId: activeSessionId,
                organizationId: orgId,
                role: 'USER',
                content: dto.question,
              },
              select: { id: true },
            }),
            this.prisma.chatMessage.create({
              data: {
                sessionId: activeSessionId,
                organizationId: orgId,
                role: 'ASSISTANT',
                content: answer,
                providerUsed,
                modelUsed,
                sources: prismaSources,
              },
              select: { id: true },
            }),
            this.prisma.chatSession.update({
              where: { id: activeSessionId },
              data: { updatedAt: new Date() },
            }),
          ])

        userMessageId = savedUserMsg.id
        assistantMessageId = savedAssistantMsg.id
      } else {
        const [userId, semanticModelId] = await Promise.all([
          this.resolveValidUserId(actorId),
          this.resolveValidSemanticModelId(orgId, dto.semanticModelId),
        ])

        const created = await this.prisma.chatSession.create({
          data: {
            organizationId: orgId,
            userId,
            semanticModelId,
            title: this.deriveSessionTitle(dto.question, dto.sessionTitle),
            messages: {
              create: [
                {
                  organizationId: orgId,
                  role: 'USER',
                  content: dto.question,
                },
                {
                  organizationId: orgId,
                  role: 'ASSISTANT',
                  content: answer,
                  providerUsed,
                  modelUsed,
                  sources: prismaSources,
                },
              ],
            },
          },
          include: {
            messages: {
              orderBy: { createdAt: 'asc' },
              select: { id: true, role: true },
            },
          },
        })

        activeSessionId = created.id
        userMessageId =
          created.messages.find(
            (m: { id: string; role: string }) => m.role === 'USER',
          )?.id ?? null
        assistantMessageId =
          created.messages.find(
            (m: { id: string; role: string }) => m.role === 'ASSISTANT',
          )?.id ?? null
      }
    }

    // Cache invalidation after persist.
    // - New session  -> bump list version so the new session shows up.
    // - Existing     -> invalidate that session's detail (new messages appended).
    //                   Do NOT bump list version: user is chatting, list can be
    //                   stale up to TTL; bumping would kill hit rate for active orgs.
    if (shouldPersist) {
      if (isNewSession) {
        await this.bumpSessionListVersion(orgId)
      } else if (activeSessionId) {
        await this.invalidateSessionDetail(orgId, activeSessionId)
      }
    }

    const response: TmdlChatResponse = {
      sessionId: activeSessionId,
      userMessageId,
      assistantMessageId,
      organizationId: orgId,
      question: dto.question,
      providerUsed,
      modelUsed,
      answer,
      sources,
      generatedAtUtc,
    }

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'chat.ask_tmdl',
      entity: 'chat',
      entityId: activeSessionId ?? orgId,
      metadata: {
        sessionId: activeSessionId,
        providerUsed: response.providerUsed,
        modelUsed: response.modelUsed,
        sourcesCount: sources.length,
        persisted: Boolean(activeSessionId && shouldPersist),
      },
    })

    return response
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */