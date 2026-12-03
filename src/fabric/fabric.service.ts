import {
  BadGatewayException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AuditService } from '../audit/audit.service'
import { PrismaService } from '../prisma/prisma.service'
import {
  CallFabricToolDto,
  FabricMcpRequestDto,
  UpsertFabricConfigDto,
} from './dto/fabric-mcp.dto'

export const DEFAULT_FABRIC_POWERBI_MCP_URL =
  'https://api.fabric.microsoft.com/v1/mcp/powerbi'

export const DEFAULT_FABRIC_SCOPE =
  'https://api.fabric.microsoft.com/.default'

export type JsonRpcId = string | number | null

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: T
  error?: {
    code: number
    message: string
    data?: unknown
  }
}

type ResolvedFabricSettings = {
  mcpEndpoint: string
  entraClientId: string | null
  entraClientSecret: string | null
  entraTenantId: string | null
  entraRedirectUri: string | null
  pbiTenantId: string | null
  pbiClientId: string | null
  pbiClientSecret: string | null
  pbiWorkspaceId: string | null
  pbiDatasetId: string | null
  isActive: boolean
  source: 'database' | 'environment'
}

type CachedToken = {
  token: string
  expiresAtMs: number
}

@Injectable()
export class FabricService {
  private readonly logger = new Logger(FabricService.name)
  private readonly defaultMcpEndpoint: string
  private readonly requestTimeoutMs: number
  private readonly tokenCache = new Map<string, CachedToken>()

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    const configuredUrl =
      this.config.get<string>('FABRIC_POWERBI_MCP_URL') ??
      DEFAULT_FABRIC_POWERBI_MCP_URL

    this.defaultMcpEndpoint = configuredUrl.replace(/\/+$/, '')

    const timeoutRaw = Number(
      this.config.get<string>('FABRIC_MCP_TIMEOUT_MS') ?? 30000,
    )
    this.requestTimeoutMs =
      Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 30000
  }

  async getConfig(orgId: string) {
    const record = await this.prisma.fabricIntegrationConfig.findUnique({
      where: { organizationId: orgId },
    })

    if (!record) {
      return {
        organizationId: orgId,
        configured: false,
        source: 'environment' as const,
        entraClientId: this.config.get<string>('ENTRA_CLIENT_ID') ?? null,
        entraTenantId: this.config.get<string>('ENTRA_TENANT_ID') ?? null,
        entraRedirectUri:
          this.config.get<string>('ENTRA_REDIRECT_URI') ??
          'http://localhost:53100/callback',
        hasEntraClientSecret: Boolean(
          this.config.get<string>('ENTRA_CLIENT_SECRET'),
        ),
        pbiTenantId: this.config.get<string>('PBI_TENANT_ID') ?? null,
        pbiClientId: this.config.get<string>('PBI_CLIENT_ID') ?? null,
        hasPbiClientSecret: Boolean(
          this.config.get<string>('PBI_CLIENT_SECRET'),
        ),
        pbiWorkspaceId: this.config.get<string>('PBI_WORKSPACE_ID') ?? null,
        pbiDatasetId: this.config.get<string>('PBI_DATASET_ID') ?? null,
        mcpEndpoint: this.defaultMcpEndpoint,
        isActive: true,
      }
    }

    return {
      id: record.id,
      organizationId: record.organizationId,
      configured: true,
      source: 'database' as const,
      entraClientId: record.entraClientId,
      entraTenantId: record.entraTenantId,
      entraRedirectUri: record.entraRedirectUri,
      hasEntraClientSecret: Boolean(record.entraClientSecret),
      pbiTenantId: record.pbiTenantId,
      pbiClientId: record.pbiClientId,
      hasPbiClientSecret: Boolean(record.pbiClientSecret),
      pbiWorkspaceId: record.pbiWorkspaceId,
      pbiDatasetId: record.pbiDatasetId,
      mcpEndpoint: record.mcpEndpoint || this.defaultMcpEndpoint,
      isActive: record.isActive,
      updatedAt: record.updatedAt,
    }
  }

  async upsertConfig(orgId: string, actorId: string, dto: UpsertFabricConfigDto) {
    const existing = await this.prisma.fabricIntegrationConfig.findUnique({
      where: { organizationId: orgId },
    })

    const entraClientSecret =
      dto.entraClientSecret !== undefined && dto.entraClientSecret.trim() !== ''
        ? dto.entraClientSecret.trim()
        : existing?.entraClientSecret ?? null

    const pbiClientSecret =
      dto.pbiClientSecret !== undefined && dto.pbiClientSecret.trim() !== ''
        ? dto.pbiClientSecret.trim()
        : existing?.pbiClientSecret ?? null

    const saved = await this.prisma.fabricIntegrationConfig.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId,
        entraClientId: dto.entraClientId?.trim() || null,
        entraClientSecret,
        entraTenantId: dto.entraTenantId?.trim() || null,
        entraRedirectUri:
          dto.entraRedirectUri?.trim() || 'http://localhost:53100/callback',
        pbiTenantId: dto.pbiTenantId?.trim() || null,
        pbiClientId: dto.pbiClientId?.trim() || null,
        pbiClientSecret,
        pbiWorkspaceId: dto.pbiWorkspaceId?.trim() || null,
        pbiDatasetId: dto.pbiDatasetId?.trim() || null,
        mcpEndpoint: dto.mcpEndpoint?.trim() || this.defaultMcpEndpoint,
        isActive: dto.isActive ?? true,
      },
      update: {
        ...(dto.entraClientId !== undefined
          ? { entraClientId: dto.entraClientId.trim() || null }
          : {}),
        entraClientSecret,
        ...(dto.entraTenantId !== undefined
          ? { entraTenantId: dto.entraTenantId.trim() || null }
          : {}),
        ...(dto.entraRedirectUri !== undefined
          ? { entraRedirectUri: dto.entraRedirectUri.trim() || null }
          : {}),
        ...(dto.pbiTenantId !== undefined
          ? { pbiTenantId: dto.pbiTenantId.trim() || null }
          : {}),
        ...(dto.pbiClientId !== undefined
          ? { pbiClientId: dto.pbiClientId.trim() || null }
          : {}),
        pbiClientSecret,
        ...(dto.pbiWorkspaceId !== undefined
          ? { pbiWorkspaceId: dto.pbiWorkspaceId.trim() || null }
          : {}),
        ...(dto.pbiDatasetId !== undefined
          ? { pbiDatasetId: dto.pbiDatasetId.trim() || null }
          : {}),
        ...(dto.mcpEndpoint !== undefined
          ? {
              mcpEndpoint:
                dto.mcpEndpoint.trim().replace(/\/+$/, '') ||
                this.defaultMcpEndpoint,
            }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    })

    this.tokenCache.delete(orgId)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'fabric.config.upsert',
      entity: 'fabric_integration_config',
      entityId: saved.id,
      metadata: {
        pbiTenantId: saved.pbiTenantId,
        pbiWorkspaceId: saved.pbiWorkspaceId,
        pbiDatasetId: saved.pbiDatasetId,
        isActive: saved.isActive,
      },
    })

    return this.getConfig(orgId)
  }

  private async resolveSettings(orgId: string): Promise<ResolvedFabricSettings> {
    const dbConfig = await this.prisma.fabricIntegrationConfig.findUnique({
      where: { organizationId: orgId },
    })

    if (dbConfig) {
      if (!dbConfig.isActive) {
        throw new ServiceUnavailableException(
          'Microsoft Fabric integration is disabled for this organization.',
        )
      }

      return {
        mcpEndpoint: (
          dbConfig.mcpEndpoint ||
          this.config.get<string>('FABRIC_POWERBI_MCP_URL') ||
          DEFAULT_FABRIC_POWERBI_MCP_URL
        ).replace(/\/+$/, ''),
        entraClientId:
          dbConfig.entraClientId ??
          this.config.get<string>('ENTRA_CLIENT_ID') ??
          null,
        entraClientSecret:
          dbConfig.entraClientSecret ??
          this.config.get<string>('ENTRA_CLIENT_SECRET') ??
          null,
        entraTenantId:
          dbConfig.entraTenantId ??
          this.config.get<string>('ENTRA_TENANT_ID') ??
          null,
        entraRedirectUri:
          dbConfig.entraRedirectUri ??
          this.config.get<string>('ENTRA_REDIRECT_URI') ??
          null,
        pbiTenantId:
          dbConfig.pbiTenantId ??
          this.config.get<string>('PBI_TENANT_ID') ??
          null,
        pbiClientId:
          dbConfig.pbiClientId ??
          this.config.get<string>('PBI_CLIENT_ID') ??
          null,
        pbiClientSecret:
          dbConfig.pbiClientSecret ??
          this.config.get<string>('PBI_CLIENT_SECRET') ??
          null,
        pbiWorkspaceId:
          dbConfig.pbiWorkspaceId ??
          this.config.get<string>('PBI_WORKSPACE_ID') ??
          null,
        pbiDatasetId:
          dbConfig.pbiDatasetId ??
          this.config.get<string>('PBI_DATASET_ID') ??
          null,
        isActive: true,
        source: 'database',
      }
    }

    return {
      mcpEndpoint: this.defaultMcpEndpoint,
      entraClientId: this.config.get<string>('ENTRA_CLIENT_ID') ?? null,
      entraClientSecret: this.config.get<string>('ENTRA_CLIENT_SECRET') ?? null,
      entraTenantId: this.config.get<string>('ENTRA_TENANT_ID') ?? null,
      entraRedirectUri: this.config.get<string>('ENTRA_REDIRECT_URI') ?? null,
      pbiTenantId: this.config.get<string>('PBI_TENANT_ID') ?? null,
      pbiClientId: this.config.get<string>('PBI_CLIENT_ID') ?? null,
      pbiClientSecret: this.config.get<string>('PBI_CLIENT_SECRET') ?? null,
      pbiWorkspaceId: this.config.get<string>('PBI_WORKSPACE_ID') ?? null,
      pbiDatasetId: this.config.get<string>('PBI_DATASET_ID') ?? null,
      isActive: true,
      source: 'environment',
    }
  }

  private async acquireEntraAccessToken(
    orgId: string,
    settings: ResolvedFabricSettings,
  ): Promise<string> {
    const cached = this.tokenCache.get(orgId)
    if (cached && cached.expiresAtMs > Date.now() + 30_000) {
      return cached.token
    }

    const tenantId = settings.pbiTenantId || settings.entraTenantId
    const clientId = settings.pbiClientId || settings.entraClientId
    const clientSecret = settings.pbiClientSecret || settings.entraClientSecret

    if (tenantId && clientId && clientSecret) {
      const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(
        tenantId,
      )}/oauth2/v2.0/token`

      const scope =
        this.config.get<string>('FABRIC_OAUTH_SCOPE')?.trim() ||
        DEFAULT_FABRIC_SCOPE

      const formBody = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        scope,
        grant_type: 'client_credentials',
      })

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)

      try {
        const res = await fetch(tokenUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formBody.toString(),
          signal: controller.signal,
        })

        const payload = (await res.json().catch(() => null)) as {
          access_token?: string
          expires_in?: number
          error?: string
          error_description?: string
        } | null

        if (!res.ok || !payload?.access_token) {
          throw new BadGatewayException({
            message:
              payload?.error_description ||
              payload?.error ||
              `Microsoft Entra ID token request failed with status ${res.status}.`,
            status: res.status,
          })
        }

        const expiresInSec =
          typeof payload.expires_in === 'number' && payload.expires_in > 0
            ? payload.expires_in
            : 3600

        this.tokenCache.set(orgId, {
          token: payload.access_token,
          expiresAtMs: Date.now() + expiresInSec * 1000,
        })

        return payload.access_token
      } catch (error) {
        if (error instanceof HttpException) {
          throw error
        }
        if (error instanceof Error && error.name === 'AbortError') {
          throw new ServiceUnavailableException(
            `Microsoft Entra ID token request timed out after ${this.requestTimeoutMs}ms.`,
          )
        }
        throw new InternalServerErrorException(
          'Failed to acquire Microsoft Entra ID access token.',
        )
      } finally {
        clearTimeout(timer)
      }
    }

    const staticToken =
      this.config.get<string>('FABRIC_MCP_ACCESS_TOKEN')?.trim() ||
      this.config.get<string>('MICROSOFT_FABRIC_TOKEN')?.trim()

    if (!staticToken) {
      throw new ServiceUnavailableException(
        'Microsoft Fabric credentials are not configured. Save PBI/Entra credentials in Prisma or provide accessToken.',
      )
    }

    return staticToken
  }

  private async resolveAccessToken(
    orgId: string,
    settings: ResolvedFabricSettings,
    overrideToken?: string,
  ): Promise<string> {
    if (overrideToken?.trim()) {
      return overrideToken.trim()
    }
    return this.acquireEntraAccessToken(orgId, settings)
  }

  async sendMcpRpc<T = unknown>(
    orgId: string,
    actorId: string,
    dto: FabricMcpRequestDto,
  ): Promise<JsonRpcResponse<T>> {
    const settings = await this.resolveSettings(orgId)
    const accessToken = await this.resolveAccessToken(
      orgId,
      settings,
      dto.accessToken,
    )
    const rpcId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

    const workspaceId =
      dto.workspaceId?.trim() || settings.pbiWorkspaceId || undefined

    const payload = {
      jsonrpc: '2.0',
      id: rpcId,
      method: dto.method.trim(),
      ...(dto.params !== undefined ? { params: dto.params } : {}),
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }

    if (workspaceId) {
      headers['x-ms-workspace-id'] = workspaceId
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)

    try {
      const response = await fetch(settings.mcpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      })

      const rawText = await response.text()
      let parsedBody: unknown = null

      if (rawText) {
        try {
          parsedBody = JSON.parse(rawText)
        } catch {
          parsedBody = rawText
        }
      }

      if (!response.ok) {
        this.logger.warn(
          `Fabric Power BI MCP responded with HTTP ${response.status} for org ${orgId}`,
        )
        throw new BadGatewayException({
          message: `Fabric Power BI MCP request failed with status ${response.status}.`,
          status: response.status,
          details: parsedBody,
        })
      }

      await this.audit.record({
        organizationId: orgId,
        actorId,
        action: 'fabric.mcp.rpc',
        entity: 'fabric_powerbi_mcp',
        entityId: rpcId,
        metadata: {
          method: dto.method.trim(),
          workspaceId: workspaceId ?? null,
          datasetId: settings.pbiDatasetId ?? null,
        },
      })

      if (
        parsedBody &&
        typeof parsedBody === 'object' &&
        'jsonrpc' in parsedBody
      ) {
        return parsedBody as JsonRpcResponse<T>
      }

      return {
        jsonrpc: '2.0',
        id: rpcId,
        result: parsedBody as T,
      }
    } catch (error) {
      if (error instanceof HttpException) {
        throw error
      }

      if (error instanceof Error && error.name === 'AbortError') {
        throw new ServiceUnavailableException(
          `Fabric Power BI MCP request timed out after ${this.requestTimeoutMs}ms.`,
        )
      }

      this.logger.error(
        `Error communicating with Fabric Power BI MCP: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      )
      throw new InternalServerErrorException(
        'Failed to communicate with Microsoft Fabric Power BI MCP endpoint.',
      )
    } finally {
      clearTimeout(timer)
    }
  }

  listTools(
    orgId: string,
    actorId: string,
    accessToken?: string,
    workspaceId?: string,
  ) {
    return this.sendMcpRpc(orgId, actorId, {
      method: 'tools/list',
      accessToken,
      workspaceId,
    })
  }

  async callTool(orgId: string, actorId: string, dto: CallFabricToolDto) {
    const settings = await this.resolveSettings(orgId)
    const args: Record<string, unknown> = {
      ...(dto.arguments ?? {}),
    }

    const effectiveWorkspaceId =
      dto.workspaceId?.trim() ||
      (typeof args.workspaceId === 'string' && args.workspaceId.trim()
        ? args.workspaceId.trim()
        : settings.pbiWorkspaceId)

    if (effectiveWorkspaceId && !args.workspaceId) {
      args.workspaceId = effectiveWorkspaceId
    }

    if (settings.pbiDatasetId && !args.datasetId) {
      args.datasetId = settings.pbiDatasetId
    }

    return this.sendMcpRpc(orgId, actorId, {
      method: 'tools/call',
      params: {
        name: dto.toolName.trim(),
        arguments: args,
      },
      accessToken: dto.accessToken,
      workspaceId: effectiveWorkspaceId ?? undefined,
    })
  }

  async getConnectionStatus(orgId: string, probe = true) {
    const [semanticModelCount, settings] = await Promise.all([
      this.prisma.semanticModel.count({
        where: { organizationId: orgId },
      }),
      this.resolveSettings(orgId),
    ])

    const hasServicePrincipal = Boolean(
      (settings.pbiTenantId || settings.entraTenantId) &&
        (settings.pbiClientId || settings.entraClientId) &&
        (settings.pbiClientSecret || settings.entraClientSecret),
    )

    const hasStaticToken = Boolean(
      this.config.get<string>('FABRIC_MCP_ACCESS_TOKEN')?.trim() ||
        this.config.get<string>('MICROSOFT_FABRIC_TOKEN')?.trim(),
    )

    return {
      organizationId: orgId,
      endpoint: settings.mcpEndpoint,
      configSource: settings.source,
      hasDefaultToken: hasServicePrincipal || hasStaticToken,
      hasServicePrincipal,
      pbiWorkspaceId: settings.pbiWorkspaceId,
      pbiDatasetId: settings.pbiDatasetId,
      semanticModelCount,
      probeRequested: probe,
    }
  }
}