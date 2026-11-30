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
import { CallFabricToolDto, FabricMcpRequestDto } from './dto/fabric-mcp.dto'

export const DEFAULT_FABRIC_POWERBI_MCP_URL =
  'https://api.fabric.microsoft.com/v1/mcp/powerbi'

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

@Injectable()
export class FabricService {
  private readonly logger = new Logger(FabricService.name)
  private readonly mcpEndpoint: string
  private readonly requestTimeoutMs: number

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    const configuredUrl =
      this.config.get<string>('FABRIC_POWERBI_MCP_URL') ??
      DEFAULT_FABRIC_POWERBI_MCP_URL

    this.mcpEndpoint = configuredUrl.replace(/\/+$/, '')

    const timeoutRaw = Number(
      this.config.get<string>('FABRIC_MCP_TIMEOUT_MS') ?? 30000,
    )
    this.requestTimeoutMs =
      Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 30000
  }

  private resolveAccessToken(overrideToken?: string): string {
    const token =
      overrideToken?.trim() ||
      this.config.get<string>('FABRIC_MCP_ACCESS_TOKEN')?.trim() ||
      this.config.get<string>('MICROSOFT_FABRIC_TOKEN')?.trim()

    if (!token) {
      throw new ServiceUnavailableException(
        'Microsoft Fabric access token is not configured. Provide accessToken in the request or set FABRIC_MCP_ACCESS_TOKEN.',
      )
    }

    return token
  }

  async sendMcpRpc<T = unknown>(
    orgId: string,
    actorId: string,
    dto: FabricMcpRequestDto,
  ): Promise<JsonRpcResponse<T>> {
    const accessToken = this.resolveAccessToken(dto.accessToken)
    const rpcId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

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

    if (dto.workspaceId?.trim()) {
      headers['x-ms-workspace-id'] = dto.workspaceId.trim()
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)

    try {
      const response = await fetch(this.mcpEndpoint, {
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

  callTool(orgId: string, actorId: string, dto: CallFabricToolDto) {
    return this.sendMcpRpc(orgId, actorId, {
      method: 'tools/call',
      params: {
        name: dto.toolName.trim(),
        arguments: dto.arguments ?? {},
      },
      accessToken: dto.accessToken,
      workspaceId: dto.workspaceId,
    })
  }

  async getConnectionStatus(orgId: string, probe = true) {
    const semanticModelCount = await this.prisma.semanticModel.count({
      where: { organizationId: orgId },
    })

    const hasDefaultToken = Boolean(
      this.config.get<string>('FABRIC_MCP_ACCESS_TOKEN')?.trim() ||
        this.config.get<string>('MICROSOFT_FABRIC_TOKEN')?.trim(),
    )

    return {
      organizationId: orgId,
      endpoint: this.mcpEndpoint,
      hasDefaultToken,
      semanticModelCount,
      probeRequested: probe,
    }
  }
}