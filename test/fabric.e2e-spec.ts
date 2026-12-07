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
import {
  BadGatewayException,
  ExecutionContext,
  HttpException,
  INestApplication,
  ServiceUnavailableException,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import request from 'supertest'
import { AuditService } from '../src/audit/audit.service'
import { OrgAccessGuard } from '../src/common/guards/org-access.guard'
import { FabricController } from '../src/fabric/fabric.controller'
import { FabricModule } from '../src/fabric/fabric.module'
import { FabricService } from '../src/fabric/fabric.service'
import { PrismaService } from '../src/prisma/prisma.service'

type AsyncMock = jest.Mock<(...args: never[]) => Promise<unknown>>
type FetchMock = jest.Mock<
  (input: string | URL | Request, init?: RequestInit) => Promise<unknown>
>

function makeEncryptedTestValue(plainText: string, seed: string): string {
  const key = createHash('sha256').update(seed).digest()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([
    cipher.update(plainText, 'utf8'),
    cipher.final(),
  ])
  const authTag = cipher.getAuthTag()
  return `enc:v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`
}

describe('Multi-tenant Fabric Power BI MCP endpoints (e2e)', () => {
  let app: INestApplication
  let originalFetch: typeof global.fetch
  let fetchMock: FetchMock
  let auditRecordMock: AsyncMock
  let organizationFindUniqueMock: AsyncMock
  let semanticModelCountMock: AsyncMock
  let fabricConfigFindUniqueMock: AsyncMock
  let fabricConfigUpsertMock: AsyncMock
  let fabricConfigDeleteMock: AsyncMock

  const orgId = '01a22c59-0b0a-7139-9a14-3603e1deac61'
  const otherOrgId = '01a22c59-0b0a-7139-9a14-3603e1deac99'
  const actorId = 'user-123e4567-e89b-12d3-a456-426614174000'
  const encryptionSeed = 'e2e-fabric-encryption-seed'

  const createTestApp = async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
        }),
        FabricModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({
        organization: {
          findUnique: organizationFindUniqueMock,
        },
        semanticModel: {
          count: semanticModelCountMock,
        },
        fabricIntegrationConfig: {
          findUnique: fabricConfigFindUniqueMock,
          upsert: fabricConfigUpsertMock,
          delete: fabricConfigDeleteMock,
        },
      })
      .overrideProvider(AuditService)
      .useValue({
        record: auditRecordMock,
      })
      .overrideGuard(OrgAccessGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest()
          req.user = { sub: actorId, email: 'admin@example.com' }
          return true
        },
      })
      .compile()

    const nestApp = moduleRef.createNestApplication()
    nestApp.setGlobalPrefix('api')
    nestApp.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: '1',
    })
    nestApp.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    )

    await nestApp.init()
    return nestApp
  }

  beforeAll(() => {
    originalFetch = global.fetch
  })

  afterAll(() => {
    global.fetch = originalFetch
  })

  beforeEach(async () => {
    jest.clearAllMocks()

    auditRecordMock = jest.fn(async () => undefined)
    organizationFindUniqueMock = jest.fn(
      async ({ where }: { where: { id: string } }) =>
        where.id === orgId || where.id === otherOrgId
          ? { id: where.id }
          : null,
    )
    semanticModelCountMock = jest.fn(async () => 3)
    fabricConfigFindUniqueMock = jest.fn(async () => null)
    fabricConfigUpsertMock = jest.fn(async () => ({
      id: 'cfg-123e4567-e89b-12d3-a456-426614174000',
      organizationId: orgId,
      isActive: true,
    }))
    fabricConfigDeleteMock = jest.fn(async () => ({
      id: 'cfg-123e4567-e89b-12d3-a456-426614174000',
      organizationId: orgId,
    }))

    process.env.FABRIC_POWERBI_MCP_URL =
      'https://api.fabric.microsoft.com/v1/mcp/powerbi'
    process.env.FABRIC_MCP_ACCESS_TOKEN = 'env-fabric-bearer-token'
    process.env.FABRIC_MCP_TIMEOUT_MS = '5000'
    process.env.FABRIC_ENCRYPTION_KEY = encryptionSeed

    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof global.fetch

    app = await createTestApp()
  })

  afterEach(async () => {
    await app.close()
    delete process.env.FABRIC_POWERBI_MCP_URL
    delete process.env.FABRIC_MCP_ACCESS_TOKEN
    delete process.env.FABRIC_MCP_TIMEOUT_MS
    delete process.env.FABRIC_ENCRYPTION_KEY
  })

  describe('GET /api/v1/organizations/:orgId/fabric/status', () => {
    it('returns Fabric MCP connection status and organization semantic model count', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgId}/fabric/status`)
        .query({ probe: 'true' })
        .expect(200)

      expect(organizationFindUniqueMock).toHaveBeenCalledWith({
        where: { id: orgId },
        select: { id: true },
      })
      expect(semanticModelCountMock).toHaveBeenCalledWith({
        where: { organizationId: orgId },
      })
      expect(fabricConfigFindUniqueMock).toHaveBeenCalledWith({
        where: { organizationId: orgId },
      })
      expect(response.body).toEqual({
        organizationId: orgId,
        endpoint: 'https://api.fabric.microsoft.com/v1/mcp/powerbi',
        queryTool: 'ExecuteQuery',
        schemaTool: 'GetSemanticModelSchema',
        oauthScope: 'https://analysis.windows.net/powerbi/api/.default',
        configSource: 'environment',
        hasDefaultToken: true,
        hasServicePrincipal: false,
        requiresDelegatedUserToken: true,
        hasAccessTokenConfigured: true,
        pbiWorkspaceId: null,
        pbiDatasetId: null,
        semanticModelId: null,
        semanticModelCount: 3,
        probeRequested: true,
      })
    })

    it('returns 404 when organization does not exist', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/organizations/01a22c59-0b0a-7139-9a14-3603e1deac00/fabric/status')
        .expect(404)
    })

    it('rejects non-UUID organization IDs with 400', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/organizations/not-a-uuid/fabric/status')
        .expect(400)
    })
  })

  describe('GET, PUT & DELETE /api/v1/organizations/:orgId/fabric/config', () => {
    it('returns default environment-backed Fabric configuration when no DB row exists', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgId}/fabric/config`)
        .expect(200)

      expect(response.body).toMatchObject({
        organizationId: orgId,
        configured: false,
        source: 'environment',
        mcpEndpoint: 'https://api.fabric.microsoft.com/v1/mcp/powerbi',
        queryTool: 'ExecuteQuery',
        schemaTool: 'GetSemanticModelSchema',
        isActive: true,
      })
    })

    it('upserts Entra ID and Power BI configuration scoped to the organization and records an audit log', async () => {
      fabricConfigFindUniqueMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'cfg-123e4567-e89b-12d3-a456-426614174000',
          organizationId: orgId,
          entraClientId: makeEncryptedTestValue(
            'entra-client-id',
            encryptionSeed,
          ),
          entraClientSecret: makeEncryptedTestValue(
            'entra-secret1',
            encryptionSeed,
          ),
          entraClientSecretHint: '••••ret1',
          entraTenantId: makeEncryptedTestValue(
            'entra-tenant-id',
            encryptionSeed,
          ),
          entraRedirectUri: 'http://localhost:53100/callback',
          pbiTenantId: makeEncryptedTestValue('pbi-tenant-id', encryptionSeed),
          pbiClientId: makeEncryptedTestValue('pbi-client-id', encryptionSeed),
          pbiClientSecret: makeEncryptedTestValue('pbi-secret2', encryptionSeed),
          pbiClientSecretHint: '••••ret2',
          pbiWorkspaceId: makeEncryptedTestValue('ws-123', encryptionSeed),
          pbiDatasetId: makeEncryptedTestValue('ds-456', encryptionSeed),
          mcpEndpoint: 'https://api.fabric.microsoft.com/v1/mcp/powerbi',
          isActive: true,
          updatedAt: new Date().toISOString(),
        })

      const response = await request(app.getHttpServer())
        .put(`/api/v1/organizations/${orgId}/fabric/config`)
        .send({
          entraClientId: 'entra-client-id',
          entraClientSecret: 'entra-secret1',
          entraTenantId: 'entra-tenant-id',
          pbiTenantId: 'pbi-tenant-id',
          pbiClientId: 'pbi-client-id',
          pbiClientSecret: 'pbi-secret2',
          pbiWorkspaceId: 'ws-123',
          pbiDatasetId: 'ds-456',
        })
        .expect(200)

      expect(fabricConfigUpsertMock).toHaveBeenCalledTimes(1)
      expect(response.body.organizationId).toBe(orgId)
      expect(response.body.configured).toBe(true)
      expect(response.body.source).toBe('database')
      expect(response.body.entraClientId).toBe('entra-client-id')
      expect(response.body.pbiWorkspaceId).toBe('ws-123')
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: orgId,
          actorId,
          action: 'fabric.config.create',
          entity: 'fabric_integration_config',
        }),
      )
    })

    it('deletes saved Fabric configuration for the organization and records an audit log', async () => {
      fabricConfigFindUniqueMock.mockResolvedValueOnce({
        id: 'cfg-123e4567-e89b-12d3-a456-426614174000',
        organizationId: orgId,
      })

      await request(app.getHttpServer())
        .delete(`/api/v1/organizations/${orgId}/fabric/config`)
        .expect(204)

      expect(fabricConfigDeleteMock).toHaveBeenCalledWith({
        where: { id: 'cfg-123e4567-e89b-12d3-a456-426614174000' },
      })
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: orgId,
          actorId,
          action: 'fabric.config.delete',
          entity: 'fabric_integration_config',
        }),
      )
    })
  })

  describe('POST /api/v1/organizations/:orgId/fabric/mcp/tools/list', () => {
    it('forwards tools/list JSON-RPC request with default bearer token and records audit log', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () =>
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'req_1',
            result: {
              tools: [
                {
                  name: 'GetSemanticModelSchema',
                  description: 'Fetch semantic model schema',
                },
                { name: 'ExecuteQuery', description: 'Run DAX query' },
              ],
            },
          }),
      }))

      const response = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/tools/list`)
        .send({ workspaceId: 'ws-123', tmdlVersion: 'enriched' })
        .expect(200)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]
      expect(calledUrl).toBe('https://api.fabric.microsoft.com/v1/mcp/powerbi')
      expect(calledInit?.method).toBe('POST')

      const headers = calledInit?.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer env-fabric-bearer-token')
      expect(headers['x-ms-workspace-id']).toBe('ws-123')
      expect(headers['x-tmdl-version']).toBe('enriched')

      const body = JSON.parse(String(calledInit?.body))
      expect(body.jsonrpc).toBe('2.0')
      expect(body.method).toBe('tools/list')

      expect(response.body.result.tools).toHaveLength(2)
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: orgId,
          actorId,
          action: 'fabric.mcp.rpc',
          entity: 'fabric_powerbi_mcp',
        }),
      )
    })
  })

  describe('POST /api/v1/organizations/:orgId/fabric/mcp/tools/call', () => {
    it('executes ExecuteQuery using request accessToken override when supplied', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () =>
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'req_2',
            result: {
              content: [{ type: 'text', text: '{"rows":[{"Sales":12500}]}' }],
            },
          }),
      }))

      const response = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/tools/call`)
        .send({
          toolName: 'ExecuteQuery',
          arguments: {
            semanticModelId: 'ds-001',
            daxQuery: 'EVALUATE ROW("Sales", 12500)',
          },
          accessToken: 'override-fabric-token',
          tmdlVersion: 'original',
        })
        .expect(200)

      const [, calledInit] = fetchMock.mock.calls[0]
      const headers = calledInit?.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer override-fabric-token')
      expect(headers['x-tmdl-version']).toBe('original')

      const body = JSON.parse(String(calledInit?.body))
      expect(body.method).toBe('tools/call')
      expect(body.params).toEqual({
        name: 'ExecuteQuery',
        arguments: {
          semanticModelId: 'ds-001',
          daxQuery: 'EVALUATE ROW("Sales", 12500)',
        },
      })
      expect(response.body.result.content).toHaveLength(1)
    })

    it('returns 400 when toolName is missing', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/tools/call`)
        .send({ arguments: {} })
        .expect(400)

      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('POST /api/v1/organizations/:orgId/fabric/mcp/rpc', () => {
    it('sends a custom JSON-RPC 2.0 payload and returns the MCP response', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () =>
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'req_3',
            result: { capabilities: { tools: {} } },
          }),
      }))

      const response = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/rpc`)
        .send({
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            clientInfo: { name: 'powerbi-llm', version: '1.0.0' },
          },
        })
        .expect(200)

      expect(response.body.result).toEqual({ capabilities: { tools: {} } })
    })

    it('returns 503 when no Fabric access token or credentials are configured or provided', async () => {
      delete process.env.FABRIC_MCP_ACCESS_TOKEN
      delete process.env.MICROSOFT_FABRIC_TOKEN
      delete process.env.PBI_ACCESS_TOKEN

      const service = app.get(FabricService)
      const controller = app.get(FabricController)
      expect(controller).toBeDefined()
      expect(service).toBeDefined()
      expect(ServiceUnavailableException.prototype).toBeInstanceOf(HttpException)

      await app.close()
      app = await createTestApp()

      const res = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/rpc`)
        .send({ method: 'tools/list' })
        .expect(503)

      expect(res.body.message).toMatch(/credentials|access token/i)
    })

    it('returns 502 when Fabric Power BI MCP responds with a non-OK HTTP status', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: false,
        status: 403,
        headers: new Headers({
          'www-authenticate': 'Bearer error="insufficient_scope"',
        }),
        text: async () => JSON.stringify({ error: 'Insufficient privileges' }),
      }))

      const res = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/rpc`)
        .send({ method: 'tools/list' })
        .expect(
          BadGatewayException.prototype instanceof HttpException ? 502 : 502,
        )

      expect(res.body.status).toBe(403)
    })
  })
})