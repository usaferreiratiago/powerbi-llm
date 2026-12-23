import { CACHE_MANAGER } from '@nestjs/cache-manager'
import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import type { Cache } from 'cache-manager'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import type { AiProviderConfig } from '../generated/prisma/client'
import { AiProvider as PrismaAiProvider } from '../generated/prisma/enums'
import { PrismaService } from '../prisma/prisma.service'
import { AiProvider, GenerateAiDto, SaveAiConfigDto } from './dto/ai.dto'

export interface AiModelOption {
  id: string
  label: string
  recommended?: boolean
}

export interface AiProviderCatalogItem {
  provider: AiProvider
  name: string
  defaultModel: string
  defaultBaseUrl: string
  envKeyName: string
  models: AiModelOption[]
}

const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite'
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

const AI_PROVIDER_CATALOG: Record<AiProvider, AiProviderCatalogItem> = {
  [AiProvider.CLAUDE]: {
    provider: AiProvider.CLAUDE,
    name: 'Claude (Anthropic)',
    defaultModel: 'claude-sonnet-4-5',
    defaultBaseUrl: 'https://api.anthropic.com/v1/messages',
    envKeyName: 'ANTHROPIC_API_KEY',
    models: [
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', recommended: true },
      { id: 'claude-opus-4-5', label: 'Claude Opus 4.5' },
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
    ],
  },
  [AiProvider.GEMINI]: {
    provider: AiProvider.GEMINI,
    name: 'Gemini (Google)',
    defaultModel: GEMINI_DEFAULT_MODEL,
    defaultBaseUrl: GEMINI_BASE_URL,
    envKeyName: 'GEMINI_API_KEY',
    models: [
      {
        id: GEMINI_DEFAULT_MODEL,
        label: 'Gemini 3.5 Flash-Lite',
        recommended: true,
      },
      { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
      { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro' },
    ],
  },
  [AiProvider.OPENAI]: {
    provider: AiProvider.OPENAI,
    name: 'OpenAI',
    defaultModel: 'gpt-4.1',
    defaultBaseUrl: 'https://api.openai.com/v1/chat/completions',
    envKeyName: 'OPENAI_API_KEY',
    models: [
      { id: 'gpt-4.1', label: 'GPT-4.1', recommended: true },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini' },
      { id: 'o3-mini', label: 'o3-mini' },
    ],
  },
  [AiProvider.DEEPSEEK]: {
    provider: AiProvider.DEEPSEEK,
    name: 'DeepSeek',
    defaultModel: 'deepseek-chat',
    defaultBaseUrl: 'https://api.deepseek.com/chat/completions',
    envKeyName: 'DEEPSEEK_API_KEY',
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)', recommended: true },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner (R1)' },
    ],
  },
}

const DEFAULT_AI_CONFIG_CACHE_TTL_MS = 5 * 60 * 1000
const LOCAL_DEV_ENCRYPTION_SECRET = 'powerbi-llm-local-ai-key-secret'

type AiProviderConfigRecord = AiProviderConfig & {
  baseUrl?: string | null
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name)
  private readonly encryptionKey: Buffer
  private readonly configCacheTtlMs: number

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    const nodeEnv =
      this.config.get<string>('NODE_ENV')?.trim().toLowerCase() ||
      'development'
    const secret =
      this.config.get<string>('AI_ENCRYPTION_SECRET')?.trim() ||
      this.config.get<string>('OAUTH_TOKEN_ENCRYPTION_KEY')?.trim() ||
      this.config.get<string>('JWT_SECRET')?.trim() ||
      (nodeEnv === 'production' ? '' : LOCAL_DEV_ENCRYPTION_SECRET)

    if (!secret) {
      throw new Error(
        'AI_ENCRYPTION_SECRET (or OAUTH_TOKEN_ENCRYPTION_KEY / JWT_SECRET) must be configured in production.',
      )
    }

    this.encryptionKey = scryptSync(secret, 'powerbi-llm-ai-salt', 32)
    this.configCacheTtlMs = this.resolveConfigCacheTtl()
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveConfigCacheTtl(): number {
    const raw = this.config.get<string>('AI_CONFIG_CACHE_TTL_MS')
    if (!raw) {
      return DEFAULT_AI_CONFIG_CACHE_TTL_MS
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_AI_CONFIG_CACHE_TTL_MS
    }
    return Math.floor(parsed)
  }

  private configCacheKey(orgId: string): string {
    return `ai:provider-configs:${orgId}`
  }

  private async getCachedProviderConfigs(
    orgId: string,
  ): Promise<AiProviderConfigRecord[]> {
    const key = this.configCacheKey(orgId)

    try {
      const cached = await this.cache.get<AiProviderConfigRecord[]>(key)
      if (Array.isArray(cached)) {
        this.logger.debug(
          `Cache HIT ${key} (${cached.length} row${cached.length === 1 ? '' : 's'})`,
        )
        return cached
      }
    } catch (err) {
      this.logger.warn(`Cache read failed for ${key}: ${String(err)}`)
    }

    this.logger.debug(`Cache MISS ${key} — loading from database`)

    const rows = (await this.prisma.aiProviderConfig.findMany({
      where: { organizationId: orgId },
      orderBy: { updatedAt: 'desc' },
    })) as AiProviderConfigRecord[]

    try {
      await this.cache.set(key, rows, this.configCacheTtlMs)
    } catch (err) {
      this.logger.warn(`Cache write failed for ${key}: ${String(err)}`)
    }

    return rows
  }

  private async invalidateProviderConfigsCache(orgId: string): Promise<void> {
    const key = this.configCacheKey(orgId)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated cache ${key}`)
    } catch (err) {
      this.logger.warn(
        `Cache invalidation failed for ${key}: ${String(err)} — TTL will expire it`,
      )
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Provider catalog & URL helpers                                           */
  /* ------------------------------------------------------------------------ */

  private toDtoProvider(value: PrismaAiProvider | AiProvider): AiProvider {
    return value as unknown as AiProvider
  }

  private toPrismaProvider(
    value: AiProvider | PrismaAiProvider,
  ): PrismaAiProvider {
    return value as unknown as PrismaAiProvider
  }

  private normalizeGeminiModel(rawModel: string): string {
    const trimmed = rawModel.trim().replace(/^models\//i, '')
    if (!trimmed || trimmed.toLowerCase() === 'gemini-2.5-flash') {
      return GEMINI_DEFAULT_MODEL
    }
    return trimmed
  }

  getCatalog(): AiProviderCatalogItem[] {
    return Object.values(AI_PROVIDER_CATALOG)
  }

  getProviderCatalog(
    provider: AiProvider | PrismaAiProvider,
  ): AiProviderCatalogItem {
    const dtoProvider = this.toDtoProvider(provider)
    const item = AI_PROVIDER_CATALOG[dtoProvider]
    if (!item) {
      throw new BadRequestException(
        `Unsupported AI provider: ${String(provider)}`,
      )
    }
    return item
  }

  private getEnvApiKey(catalog: AiProviderCatalogItem): string {
    return this.config.get<string>(catalog.envKeyName)?.trim() || ''
  }

  private normalizePersistedBaseUrl(
    rawBaseUrl: string | null | undefined,
  ): string | null {
    if (rawBaseUrl === undefined) {
      return null
    }
    const candidate = rawBaseUrl?.trim()
    if (!candidate) {
      return null
    }

    let parsed: URL
    try {
      parsed = new URL(candidate)
    } catch {
      throw new BadRequestException('Invalid AI provider base URL.')
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException(
        'AI provider base URL must use HTTP or HTTPS.',
      )
    }

    return parsed.toString().replace(/\/+$/, '')
  }

  private resolveEndpointUrl(
    rawBaseUrl: string | null | undefined,
    fallbackUrl: string,
  ): string {
    return this.normalizePersistedBaseUrl(rawBaseUrl) ?? fallbackUrl
  }

  /* ------------------------------------------------------------------------ */
  /* Encryption                                                               */
  /* ------------------------------------------------------------------------ */

  private encryptSecret(plainText: string): {
    encryptedKey: string
    keyHint: string
  } {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv)
    const encrypted = Buffer.concat([
      cipher.update(plainText, 'utf8'),
      cipher.final(),
    ])
    const authTag = cipher.getAuthTag()

    const trimmed = plainText.trim()
    const suffix = trimmed.slice(-4)
    const keyHint = trimmed.length > 6 ? `••••${suffix}` : '••••'

    return {
      encryptedKey: `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`,
      keyHint,
    }
  }

  private decryptSecret(payload: string): string {
    const parts = payload.split(':')
    if (parts.length !== 3) {
      throw new BadRequestException('Stored AI API key format is invalid.')
    }

    const [ivHex, authTagHex, cipherHex] = parts
    const iv = Buffer.from(ivHex, 'hex')
    const authTag = Buffer.from(authTagHex, 'hex')
    const encrypted = Buffer.from(cipherHex, 'hex')

    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, iv)
    decipher.setAuthTag(authTag)

    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
      'utf8',
    )
  }

  /* ------------------------------------------------------------------------ */
  /* Organization guard                                                       */
  /* ------------------------------------------------------------------------ */

  private async ensureOrganization(orgId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException(`Organization ${orgId} not found.`)
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Config serialization                                                     */
  /* ------------------------------------------------------------------------ */

  private serializeConfig(record: AiProviderConfigRecord) {
    const provider = this.toDtoProvider(record.provider)
    const catalog = this.getProviderCatalog(provider)
    const envFallbackAvailable = Boolean(this.getEnvApiKey(catalog))
    const model =
      provider === AiProvider.GEMINI
        ? this.normalizeGeminiModel(record.model)
        : record.model

    return {
      id: record.id,
      organizationId: record.organizationId,
      provider,
      providerName: catalog.name,
      model,
      availableModels: catalog.models,
      hasApiKey: Boolean(record.encryptedKey) || envFallbackAvailable,
      hasSavedApiKey: Boolean(record.encryptedKey),
      maskedApiKey: record.keyHint,
      usingEnvFallback: !record.encryptedKey && envFallbackAvailable,
      baseUrl: record.baseUrl ?? null,
      systemPrompt: record.systemPrompt,
      temperature: record.temperature,
      maxTokens: record.maxTokens,
      isActive: record.isActive,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Public API                                                               */
  /* ------------------------------------------------------------------------ */

  async listConfigs(orgId: string) {
    await this.ensureOrganization(orgId)

    const savedRows = await this.getCachedProviderConfigs(orgId)

    const savedByProvider = new Map<AiProvider, AiProviderConfigRecord>(
      savedRows.map((row) => [this.toDtoProvider(row.provider), row]),
    )

    return Object.values(AiProvider).map((provider) => {
      const existing = savedByProvider.get(provider)
      if (existing) {
        return this.serializeConfig(existing)
      }

      const catalog = this.getProviderCatalog(provider)
      const envFallbackAvailable = Boolean(this.getEnvApiKey(catalog))

      return {
        id: null,
        organizationId: orgId,
        provider,
        providerName: catalog.name,
        model: catalog.defaultModel,
        availableModels: catalog.models,
        hasApiKey: envFallbackAvailable,
        hasSavedApiKey: false,
        maskedApiKey: null,
        usingEnvFallback: envFallbackAvailable,
        baseUrl: null,
        systemPrompt: null,
        temperature: 0.2,
        maxTokens: 2048,
        isActive: false,
        createdAt: null,
        updatedAt: null,
      }
    })
  }

  async upsertConfig(orgId: string, actorId: string, dto: SaveAiConfigDto) {
    await this.ensureOrganization(orgId)

    const catalog = this.getProviderCatalog(dto.provider)
    const rawModel = dto.model.trim()
    if (!rawModel) {
      throw new BadRequestException('Model name is required.')
    }
    const model =
      dto.provider === AiProvider.GEMINI
        ? this.normalizeGeminiModel(rawModel)
        : rawModel

    const prismaProvider = this.toPrismaProvider(dto.provider)

    const existing = (await this.prisma.aiProviderConfig.findUnique({
      where: {
        organizationId_provider: {
          organizationId: orgId,
          provider: prismaProvider,
        },
      },
    })) as AiProviderConfigRecord | null

    const baseUrl =
      dto.baseUrl !== undefined
        ? this.normalizePersistedBaseUrl(dto.baseUrl)
        : (existing?.baseUrl ?? null)

    const trimmedKey = dto.apiKey?.trim()
    let encryptedKey = existing?.encryptedKey ?? null
    let keyHint = existing?.keyHint ?? null

    if (trimmedKey) {
      const encryptedPayload = this.encryptSecret(trimmedKey)
      encryptedKey = encryptedPayload.encryptedKey
      keyHint = encryptedPayload.keyHint
    }

    const systemPrompt =
      dto.systemPrompt !== undefined
        ? dto.systemPrompt?.trim() || null
        : (existing?.systemPrompt ?? null)

    const temperature = dto.temperature ?? existing?.temperature ?? 0.2
    const maxTokens = dto.maxTokens ?? existing?.maxTokens ?? 2048
    const isActive = dto.isActive ?? true

    const aiProviderConfigModel = this.prisma.aiProviderConfig

    const saved = (await this.prisma.$transaction(async (tx) => {
      const txClient = tx as unknown as {
        aiProviderConfig: typeof aiProviderConfigModel
      }

      if (isActive) {
        await txClient.aiProviderConfig.updateMany({
          where: {
            organizationId: orgId,
            provider: { not: prismaProvider },
          },
          data: { isActive: false },
        })
      }

      return txClient.aiProviderConfig.upsert({
        where: {
          organizationId_provider: {
            organizationId: orgId,
            provider: prismaProvider,
          },
        },
        create: {
          organizationId: orgId,
          provider: prismaProvider,
          model,
          baseUrl,
          encryptedKey,
          keyHint,
          systemPrompt,
          temperature,
          maxTokens,
          isActive,
        } as never,
        update: {
          model,
          baseUrl,
          encryptedKey,
          keyHint,
          systemPrompt,
          temperature,
          maxTokens,
          isActive,
        } as never,
      })
    })) as AiProviderConfigRecord

    await this.invalidateProviderConfigsCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: existing ? 'ai.config.update' : 'ai.config.create',
      entity: 'ai_provider_config',
      entityId: saved.id,
      metadata: {
        provider: saved.provider,
        providerName: catalog.name,
        model: saved.model,
        baseUrl: saved.baseUrl ?? null,
        hasSavedApiKey: Boolean(saved.encryptedKey),
        isActive: saved.isActive,
      },
    })

    return this.serializeConfig(saved)
  }

  async deleteConfig(orgId: string, actorId: string, provider: AiProvider) {
    await this.ensureOrganization(orgId)
    this.getProviderCatalog(provider)
    const prismaProvider = this.toPrismaProvider(provider)

    const existing = (await this.prisma.aiProviderConfig.findUnique({
      where: {
        organizationId_provider: {
          organizationId: orgId,
          provider: prismaProvider,
        },
      },
    })) as AiProviderConfigRecord | null

    if (!existing) {
      throw new NotFoundException(
        `No saved AI configuration found for ${provider} in organization ${orgId}.`,
      )
    }

    await this.prisma.aiProviderConfig.delete({
      where: { id: existing.id },
    })

    await this.invalidateProviderConfigsCache(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'ai.config.delete',
      entity: 'ai_provider_config',
      entityId: existing.id,
      metadata: {
        provider,
      },
    })
  }

  /* ------------------------------------------------------------------------ */
  /* Execution context resolution                                             */
  /* ------------------------------------------------------------------------ */

  private async resolveExecutionContext(orgId: string, dto: GenerateAiDto) {
    await this.ensureOrganization(orgId)

    const allConfigs = await this.getCachedProviderConfigs(orgId)

    const activeConfig = allConfigs.find((c) => c.isActive) ?? allConfigs[0]
    const provider: AiProvider =
      dto.provider ??
      (activeConfig
        ? this.toDtoProvider(activeConfig.provider)
        : AiProvider.GEMINI)
    const catalog = this.getProviderCatalog(provider)

    const providerConfig = allConfigs.find(
      (c) => this.toDtoProvider(c.provider) === provider,
    )

    if (providerConfig && !providerConfig.isActive && !dto.provider) {
      throw new BadRequestException(
        `AI provider ${catalog.name} is inactive for organization ${orgId}.`,
      )
    }

    const rawModel =
      dto.model?.trim() || providerConfig?.model || catalog.defaultModel
    const model =
      provider === AiProvider.GEMINI
        ? this.normalizeGeminiModel(rawModel)
        : rawModel

    const apiKey = providerConfig?.encryptedKey
      ? this.decryptSecret(providerConfig.encryptedKey)
      : this.getEnvApiKey(catalog)

    if (!apiKey) {
      throw new BadRequestException(
        `No API key configured for ${catalog.name}. Add an API key in AI settings for organization ${orgId}.`,
      )
    }

    const requestBaseUrl = (dto as GenerateAiDto & { baseUrl?: string | null })
      .baseUrl
    const endpoint = this.resolveEndpointUrl(
      requestBaseUrl !== undefined ? requestBaseUrl : providerConfig?.baseUrl,
      catalog.defaultBaseUrl,
    )

    const systemPrompt =
      dto.systemPrompt?.trim() || providerConfig?.systemPrompt || undefined
    const temperature = dto.temperature ?? providerConfig?.temperature ?? 0.2
    const maxTokens = dto.maxTokens ?? providerConfig?.maxTokens ?? 2048

    return {
      provider,
      catalog,
      model,
      endpoint,
      apiKey,
      prompt: dto.prompt,
      systemPrompt,
      temperature,
      maxTokens,
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Provider HTTP calls                                                      */
  /* ------------------------------------------------------------------------ */

  private async callClaude(params: {
    endpoint: string
    apiKey: string
    model: string
    prompt: string
    systemPrompt?: string
    temperature: number
    maxTokens: number
  }): Promise<string> {
    const response = await fetch(params.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: params.maxTokens,
        temperature: params.temperature,
        ...(params.systemPrompt ? { system: params.systemPrompt } : {}),
        messages: [{ role: 'user', content: params.prompt }],
      }),
    })

    const data = (await response.json().catch(() => null)) as {
      content?: Array<{ type?: string; text?: string }>
      error?: { message?: string }
    } | null

    if (!response.ok) {
      throw new BadGatewayException(
        data?.error?.message ||
          `Claude API request failed with status ${response.status}.`,
      )
    }

    const text = data?.content
      ?.filter(
        (block) => block.type === 'text' && typeof block.text === 'string',
      )
      .map((block) => block.text)
      .join('\n')
      .trim()

    return text || ''
  }

  private extractInteractionOutput(data: {
    outputs?: Array<{ type?: string; text?: string }>
    output?: Array<{ type?: string; text?: string }>
    response?: { text?: string }
  } | null): string {
    const items = data?.outputs ?? data?.output ?? []
    const text = items
      .filter(
        (item) =>
          typeof item.text === 'string' &&
          (!item.type || item.type === 'text' || item.type === 'output_text'),
      )
      .map((item) => item.text)
      .join('')
      .trim()

    return text || data?.response?.text?.trim() || ''
  }

  private async callGeminiInteractions(params: {
    endpoint: string
    apiKey: string
    model: string
    prompt: string
    systemPrompt?: string
    temperature: number
    maxTokens: number
  }): Promise<string> {
    const normalizedBase = params.endpoint
      .replace(/\/+$/, '')
      .replace(/\/v1beta$/i, '')
    const interactionsUrl = normalizedBase.endsWith('/v1alpha')
      ? `${normalizedBase}/interactions`
      : `${normalizedBase}/v1alpha/interactions`

    const response = await fetch(interactionsUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify({
        model: `models/${params.model}`,
        input: params.prompt,
        ...(params.systemPrompt
          ? { system_instruction: params.systemPrompt }
          : {}),
        generation_config: {
          temperature: params.temperature,
          max_output_tokens: params.maxTokens,
        },
      }),
    })

    const data = (await response.json().catch(() => null)) as {
      outputs?: Array<{ type?: string; text?: string }>
      output?: Array<{ type?: string; text?: string }>
      response?: { text?: string }
      error?: { message?: string }
    } | null

    if (!response.ok) {
      throw new BadGatewayException(
        data?.error?.message ||
          `Gemini Interactions API request failed with status ${response.status}.`,
      )
    }

    return this.extractInteractionOutput(data)
  }

  private async callGeminiGenerateContent(params: {
    endpoint: string
    apiKey: string
    model: string
    prompt: string
    systemPrompt?: string
    temperature: number
    maxTokens: number
  }): Promise<string> {
    const base = params.endpoint.replace(/\/+$/, '')
    const url = base.includes(':generateContent')
      ? `${base}${base.includes('?') ? '&' : '?'}key=${encodeURIComponent(params.apiKey)}`
      : `${base}/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        ...(params.systemPrompt
          ? {
              systemInstruction: {
                parts: [{ text: params.systemPrompt }],
              },
            }
          : {}),
        contents: [
          {
            role: 'user',
            parts: [{ text: params.prompt }],
          },
        ],
        generationConfig: {
          temperature: params.temperature,
          maxOutputTokens: params.maxTokens,
        },
      }),
    })

    const data = (await response.json().catch(() => null)) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> }
      }>
      error?: { message?: string }
    } | null

    if (!response.ok) {
      throw new BadGatewayException(
        data?.error?.message ||
          `Gemini API request failed with status ${response.status}.`,
      )
    }

    const parts = data?.candidates?.[0]?.content?.parts ?? []
    return parts
      .map((part) => part.text ?? '')
      .join('')
      .trim()
  }

  private async callGemini(params: {
    endpoint: string
    apiKey: string
    model: string
    prompt: string
    systemPrompt?: string
    temperature: number
    maxTokens: number
  }): Promise<string> {
    const base = params.endpoint.replace(/\/+$/, '')
    if (base.includes(':generateContent')) {
      return this.callGeminiGenerateContent(params)
    }

    try {
      return await this.callGeminiInteractions(params)
    } catch (error) {
      this.logger.warn(
        `Gemini Interactions API failed; falling back to generateContent: ${String(error)}`,
      )
      return this.callGeminiGenerateContent(params)
    }
  }

  private async callOpenAiCompatible(params: {
    endpoint: string
    providerLabel: string
    apiKey: string
    model: string
    prompt: string
    systemPrompt?: string
    temperature: number
    maxTokens: number
  }): Promise<string> {
    const messages: Array<{ role: 'system' | 'user'; content: string }> = []

    if (params.systemPrompt) {
      messages.push({ role: 'system', content: params.systemPrompt })
    }
    messages.push({ role: 'user', content: params.prompt })

    const response = await fetch(params.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
      }),
    })

    const data = (await response.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: string } }>
      error?: { message?: string }
    } | null

    if (!response.ok) {
      throw new BadGatewayException(
        data?.error?.message ||
          `${params.providerLabel} API request failed with status ${response.status}.`,
      )
    }

    return data?.choices?.[0]?.message?.content?.trim() || ''
  }

  /* ------------------------------------------------------------------------ */
  /* Generate                                                                 */
  /* ------------------------------------------------------------------------ */

  async generate(orgId: string, actorId: string, dto: GenerateAiDto) {
    const ctx = await this.resolveExecutionContext(orgId, dto)

    let output = ''

    switch (ctx.provider) {
      case AiProvider.CLAUDE:
        output = await this.callClaude(ctx)
        break
      case AiProvider.GEMINI:
        output = await this.callGemini(ctx)
        break
      case AiProvider.OPENAI:
        output = await this.callOpenAiCompatible({
          ...ctx,
          providerLabel: 'OpenAI',
        })
        break
      case AiProvider.DEEPSEEK:
        output = await this.callOpenAiCompatible({
          ...ctx,
          providerLabel: 'DeepSeek',
        })
        break
    }

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'ai.generate',
      entity: 'ai_provider_config',
      metadata: {
        provider: ctx.provider,
        model: ctx.model,
        endpoint: ctx.endpoint,
        promptLength: dto.prompt.length,
        outputLength: output.length,
      },
    })

    return {
      organizationId: orgId,
      provider: ctx.provider,
      model: ctx.model,
      output,
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */