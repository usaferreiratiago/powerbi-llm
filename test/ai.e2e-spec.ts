import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals'
import request from 'supertest'
import { TestContext, closeTestApp, createTestApp } from './utils/app'
import { bearer, registerUser } from './utils/auth'
import { cleanDb } from './utils/db'

type ProviderOption = {
  id: string
  label: string
  recommended?: boolean
}

type ProviderCatalogItem = {
  provider: 'CLAUDE' | 'GEMINI' | 'OPENAI' | 'DEEPSEEK'
  name: string
  defaultModel: string
  defaultBaseUrl: string
  models: ProviderOption[]
}

type AiConfigResponse = {
  id: string | null
  organizationId: string
  provider: 'CLAUDE' | 'GEMINI' | 'OPENAI' | 'DEEPSEEK'
  providerName: string
  model: string
  availableModels: ProviderOption[]
  hasApiKey: boolean
  hasSavedApiKey: boolean
  maskedApiKey: string | null
  usingEnvFallback: boolean
  systemPrompt: string | null
  temperature: number
  maxTokens: number
  isActive: boolean
}

type AiGenerateResponse = {
  organizationId: string
  provider: 'CLAUDE' | 'GEMINI' | 'OPENAI' | 'DEEPSEEK'
  model: string
  output: string
}

function registerWithIp(
  app: TestContext['app'],
  ip: string,
  overrides?: { email?: string; password?: string; name?: string },
) {
  return registerUser(app, {
    ...overrides,
    headers: { 'x-forwarded-for': ip },
  } as Parameters<typeof registerUser>[1])
}

describe('Multi-tenant AI provider configuration and generation endpoints (e2e)', () => {
  let ctx: TestContext

  beforeAll(async () => {
    ctx = await createTestApp()
  })

  beforeEach(async () => {
    await cleanDb(ctx.prisma)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  afterAll(async () => {
    await closeTestApp(ctx)
  })

  it('GET /ai/providers returns Claude, Gemini, OpenAI, and DeepSeek with available models', async () => {
    const user = await registerWithIp(ctx.app, '10.0.1.1')

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/ai/providers`)
      .set(bearer(user.accessToken))
      .expect(200)

    const catalog = res.body as ProviderCatalogItem[]
    const providers = catalog.map((item) => item.provider)

    expect(providers).toEqual(
      expect.arrayContaining(['CLAUDE', 'GEMINI', 'OPENAI', 'DEEPSEEK']),
    )

    for (const item of catalog) {
      expect(item.defaultModel).toBeTruthy()
      expect(item.defaultBaseUrl).toBeTruthy()
      expect(Array.isArray(item.models)).toBe(true)
      expect(item.models.length).toBeGreaterThan(0)
    }
  })

  it('PUT /ai/config saves and updates provider, model, and encrypted API key without exposing raw secret', async () => {
    const user = await registerWithIp(ctx.app, '10.0.1.2')
    const rawKey = 'sk-test-secret-key-9876'

    const savedRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/ai/config`)
      .set(bearer(user.accessToken))
      .send({
        provider: 'CLAUDE',
        model: 'claude-sonnet-4-5',
        apiKey: rawKey,
        systemPrompt: 'You are a semantic model governance assistant.',
        temperature: 0.2,
        maxTokens: 1024,
        isActive: true,
      })
      .expect(200)

    const saved = savedRes.body as AiConfigResponse
    expect(saved.id).toBeTruthy()
    expect(saved.organizationId).toBe(user.organizationId)
    expect(saved.provider).toBe('CLAUDE')
    expect(saved.model).toBe('claude-sonnet-4-5')
    expect(saved.hasApiKey).toBe(true)
    expect(saved.hasSavedApiKey).toBe(true)
    expect(saved.maskedApiKey).toBe('••••9876')
    expect(saved.isActive).toBe(true)

    const dbRow = await ctx.prisma.aiProviderConfig.findUnique({
      where: { id: saved.id! },
    })
    expect(dbRow?.organizationId).toBe(user.organizationId)
    expect(dbRow?.encryptedKey).toBeTruthy()
    expect(dbRow?.encryptedKey).not.toContain(rawKey)

    // Updating model while omitting apiKey preserves the existing encrypted key
    const updatedRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/ai/config`)
      .set(bearer(user.accessToken))
      .send({
        provider: 'CLAUDE',
        model: 'claude-opus-4-5',
        isActive: true,
      })
      .expect(200)

    const updated = updatedRes.body as AiConfigResponse
    expect(updated.organizationId).toBe(user.organizationId)
    expect(updated.model).toBe('claude-opus-4-5')
    expect(updated.hasSavedApiKey).toBe(true)
    expect(updated.maskedApiKey).toBe('••••9876')

    const auditLogs = await ctx.prisma.auditLog.findMany({
      where: {
        organizationId: user.organizationId,
        entity: 'ai_provider_config',
      },
      orderBy: { createdAt: 'asc' },
    })
    expect(auditLogs.length).toBeGreaterThanOrEqual(2)
    expect(auditLogs[0].action).toBe('ai.config.create')
    expect(auditLogs[auditLogs.length - 1].action).toBe('ai.config.update')
  })

  it('POST /ai/generate uses the configured provider API key and returns generated text scoped to the organization', async () => {
    const user = await registerWithIp(ctx.app, '10.0.1.3')

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/ai/config`)
      .set(bearer(user.accessToken))
      .send({
        provider: 'OPENAI',
        model: 'gpt-4.1',
        apiKey: 'sk-openai-test-key-1234',
        isActive: true,
      })
      .expect(200)

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Use star schema relationships.' } }],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      )

    const genRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/ai/generate`)
      .set(bearer(user.accessToken))
      .send({
        prompt: 'Give one Power BI modeling tip.',
      })
      .expect(201)

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://api.openai.com/v1/chat/completions',
    )

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined
    const authHeader =
      init?.headers instanceof Headers
        ? init.headers.get('authorization')
        : (init?.headers as Record<string, string> | undefined)?.authorization
    expect(authHeader).toBe('Bearer sk-openai-test-key-1234')

    const generated = genRes.body as AiGenerateResponse
    expect(generated).toMatchObject({
      organizationId: user.organizationId,
      provider: 'OPENAI',
      model: 'gpt-4.1',
      output: 'Use star schema relationships.',
    })
  })

  it('DELETE /ai/configs/:provider removes a saved provider configuration for the organization', async () => {
    const user = await registerWithIp(ctx.app, '10.0.1.4')

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/ai/config`)
      .set(bearer(user.accessToken))
      .send({
        provider: 'GEMINI',
        model: 'gemini-2.5-flash',
        apiKey: 'AIza-gemini-test-key-5555',
        isActive: true,
      })
      .expect(200)

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/organizations/${user.organizationId}/ai/configs/GEMINI`)
      .set(bearer(user.accessToken))
      .expect(204)

    const configsRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/ai/configs`)
      .set(bearer(user.accessToken))
      .expect(200)

    const configs = configsRes.body as AiConfigResponse[]
    const geminiConfig = configs.find((c) => c.provider === 'GEMINI')
    expect(geminiConfig?.id).toBeNull()
    expect(geminiConfig?.hasSavedApiKey).toBe(false)
    expect(geminiConfig?.maskedApiKey).toBeNull()
  })

  it('isolates AI configurations across organizations and rejects invalid payloads', async () => {
    const alice = await registerWithIp(ctx.app, '10.0.1.5', {
      email: 'alice@ai.test',
    })
    const bob = await registerWithIp(ctx.app, '10.0.1.6', {
      email: 'bob@ai.test',
    })

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${alice.organizationId}/ai/config`)
      .set(bearer(alice.accessToken))
      .send({
        provider: 'DEEPSEEK',
        model: 'deepseek-chat',
        apiKey: 'sk-deepseek-alice-key',
      })
      .expect(200)

    const bobConfigsRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${bob.organizationId}/ai/configs`)
      .set(bearer(bob.accessToken))
      .expect(200)

    const bobConfigs = bobConfigsRes.body as AiConfigResponse[]
    const bobDeepSeek = bobConfigs.find((c) => c.provider === 'DEEPSEEK')
    expect(bobDeepSeek?.organizationId).toBe(bob.organizationId)
    expect(bobDeepSeek?.hasSavedApiKey).toBe(false)
    expect(bobDeepSeek?.maskedApiKey).toBeNull()

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${alice.organizationId}/ai/config`)
      .set(bearer(bob.accessToken))
      .send({
        provider: 'DEEPSEEK',
        model: 'deepseek-chat',
      })
      .expect(403)

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${alice.organizationId}/ai/config`)
      .set(bearer(alice.accessToken))
      .send({
        provider: 'UNKNOWN_PROVIDER',
        model: '',
      })
      .expect(400)
  })
})