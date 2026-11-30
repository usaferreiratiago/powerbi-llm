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
import request from 'supertest'
import { AuditService } from '../src/audit/audit.service'
import { OrgAccessGuard } from '../src/common/guards/org-access.guard'
import { FabricController } from '../src/fabric/fabric.controller'
import { FabricModule } from '../src/fabric/fabric.module'
import { FabricService } from '../src/fabric/fabric.service'
import { PrismaService } from '../src/prisma/prisma.service'

describe('Fabric Power BI MCP endpoints (e2e)', () => {
  let app: INestApplication
  let originalFetch: typeof global.fetch
  let fetchMock: jest.Mock
  let auditRecordMock: jest.Mock
  let semanticModelCountMock: jest.Mock

  const orgId = '01a22c59-0b0a-7139-9a14-3603e1deac61'
  const actorId = 'user-123e4567-e89b-12d3-a456-426614174000'

  beforeAll(() => {
    originalFetch = global.fetch
  })

  afterAll(() => {
    global.fetch = originalFetch
  })

  beforeEach(async () => {
    jest.clearAllMocks()

    auditRecordMock = jest.fn(async () => undefined)
    semanticModelCountMock = jest.fn(async () => 3)

    process.env.FABRIC_POWERBI_MCP_URL =
      'https://api.fabric.microsoft.com/v1/mcp/powerbi'
    process.env.FABRIC_MCP_ACCESS_TOKEN = 'env-fabric-bearer-token'
    process.env.FABRIC_MCP_TIMEOUT_MS = '5000'

    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof global.fetch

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
        semanticModel: {
          count: semanticModelCountMock,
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

    app = moduleRef.createNestApplication()
    app.setGlobalPrefix('api')
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: '1',
    })
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    )

    await app.init()
  })

  afterEach(async () => {
    await app.close()
    delete process.env.FABRIC_POWERBI_MCP_URL
    delete process.env.FABRIC_MCP_ACCESS_TOKEN
    delete process.env.FABRIC_MCP_TIMEOUT_MS
  })

  describe('GET /api/v1/organizations/:orgId/fabric/status', () => {
    it('returns Fabric MCP connection status and organization semantic model count', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgId}/fabric/status`)
        .query({ probe: 'true' })
        .expect(200)

      expect(semanticModelCountMock).toHaveBeenCalledWith({
        where: { organizationId: orgId },
      })
      expect(response.body).toEqual({
        organizationId: orgId,
        endpoint: 'https://api.fabric.microsoft.com/v1/mcp/powerbi',
        hasDefaultToken: true,
        semanticModelCount: 3,
        probeRequested: true,
      })
    })

    it('rejects non-UUID organization IDs with 400', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/organizations/not-a-uuid/fabric/status')
        .expect(400)
    })
  })

  describe('POST /api/v1/organizations/:orgId/fabric/mcp/tools/list', () => {
    it('forwards tools/list JSON-RPC request with default bearer token and records audit log', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'req_1',
            result: {
              tools: [
                { name: 'list_workspaces', description: 'List Power BI workspaces' },
                { name: 'execute_dax', description: 'Run DAX query' },
              ],
            },
          }),
      }))

      const response = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/tools/list`)
        .send({ workspaceId: 'ws-123' })
        .expect(200)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [
        string,
        RequestInit,
      ]
      expect(calledUrl).toBe('https://api.fabric.microsoft.com/v1/mcp/powerbi')
      expect(calledInit.method).toBe('POST')

      const headers = calledInit.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer env-fabric-bearer-token')
      expect(headers['x-ms-workspace-id']).toBe('ws-123')

      const body = JSON.parse(String(calledInit.body))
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
    it('executes a named MCP tool using request accessToken override when supplied', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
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
          toolName: 'execute_dax',
          arguments: {
            datasetId: 'ds-001',
            daxQuery: 'EVALUATE ROW("Sales", 12500)',
          },
          accessToken: 'override-fabric-token',
        })
        .expect(200)

      const [, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit]
      const headers = calledInit.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer override-fabric-token')

      const body = JSON.parse(String(calledInit.body))
      expect(body.method).toBe('tools/call')
      expect(body.params).toEqual({
        name: 'execute_dax',
        arguments: {
          datasetId: 'ds-001',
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

    it('returns 503 when no Fabric access token is configured or provided', async () => {
      delete process.env.FABRIC_MCP_ACCESS_TOKEN
      delete process.env.MICROSOFT_FABRIC_TOKEN

      const service = app.get(FabricService)
      const controller = app.get(FabricController)
      expect(controller).toBeDefined()

      await app.close()

      const moduleRefNoToken = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
          }),
          FabricModule,
        ],
      })
        .overrideProvider(PrismaService)
        .useValue({ semanticModel: { count: semanticModelCountMock } })
        .overrideProvider(AuditService)
        .useValue({ record: auditRecordMock })
        .overrideGuard(OrgAccessGuard)
        .useValue({
          canActivate: (context: ExecutionContext) => {
            const req = context.switchToHttp().getRequest()
            req.user = { sub: actorId }
            return true
          },
        })
        .compile()

      app = moduleRefNoToken.createNestApplication()
      app.setGlobalPrefix('api')
      app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }))
      await app.init()

      expect(service).toBeDefined()
      expect(ServiceUnavailableException.prototype).toBeInstanceOf(HttpException)

      const res = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/fabric/mcp/rpc`)
        .send({ method: 'tools/list' })
        .expect(503)

      expect(res.body.message).toMatch(/access token/i)
    })

    it('returns 502 when Fabric Power BI MCP responds with a non-OK HTTP status', async () => {
      fetchMock.mockImplementation(async () => ({
        ok: false,
        status: 403,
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