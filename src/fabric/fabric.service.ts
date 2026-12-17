import {
  BadGatewayException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import type { Cache } from 'cache-manager'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import type { FabricIntegrationConfig } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { MicrosoftTokenService } from '../auth/microsoft/microsoft-token.service'
import {
  CallFabricToolDto,
  FabricMcpRequestDto,
  UpsertFabricConfigDto,
} from './dto/fabric-mcp.dto'

export const DEFAULT_FABRIC_POWERBI_MCP_URL =
  'https://api.fabric.microsoft.com/v1/mcp/powerbi'

export const DEFAULT_FABRIC_MCP_SCOPE =
  'https://api.fabric.microsoft.com/.default'

export const DEFAULT_PBI_MCP_QUERY_TOOL = 'ExecuteQuery'
export const DEFAULT_PBI_MCP_SCHEMA_TOOL = 'GetSemanticModelSchema'

const ENCRYPTED_PREFIX = 'enc:v1:'
const CIPHER_ALGORITHM = 'aes-256-gcm'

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

type TokenSource =
  | 'override'
  | 'msal-delegated'
  | 'static-env'
  | 'client-credentials'

type ResolvedToken = {
  token: string
  source: TokenSource
}

type ResolvedFabricSettings = {
  organizationId: string
  mcpEndpoint: string
  queryTool: string
  schemaTool: string
  oauthScope: string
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

/**
 * Cached shape wraps the raw FabricIntegrationConfig row so the "no row yet"
 * state can be represented by `{ record: null }`. This lets a single stable
 * cache key per org distinguish "cache miss" (undefined from cache.get) from
 * "we checked and DB has no row" (cached record === null).
 */
type CachedConfigRow = {
  record: FabricIntegrationConfig | null
}

@Injectable()
export class FabricService {
  private readonly logger = new Logger(FabricService.name)
  private readonly defaultMcpEndpoint: string
  private readonly defaultQueryTool: string
  private readonly defaultSchemaTool: string
  private readonly defaultOauthScope: string
  private readonly requestTimeoutMs: number
  private readonly encryptionKey: Buffer
  private readonly configCacheTtlMs: number

  /**
   * Cache for **client-credentials** tokens only (non-hosted MCP endpoints).
   * Kept as a Map because its TTL is derived from the token's `expires_in`
   * minus a 30s safety buffer — a per-entry semantic that doesn't fit the
   * cache-aside pattern used for the config row.
   */
  private readonly clientCredentialsCache = new Map<string, CachedToken>()

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly microsoftTokenService: MicrosoftTokenService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    const configuredUrl =
      this.config.get<string>('FABRIC_POWERBI_MCP_URL') ??
      this.config.get<string>('PBI_MCP_URL') ??
      DEFAULT_FABRIC_POWERBI_MCP_URL

    this.defaultMcpEndpoint = configuredUrl.trim().replace(/\/+$/, '')

    this.defaultQueryTool =
      this.config.get<string>('PBI_MCP_QUERY_TOOL')?.trim() ||
      DEFAULT_PBI_MCP_QUERY_TOOL

    this.defaultSchemaTool =
      this.config.get<string>('PBI_MCP_SCHEMA_TOOL')?.trim() ||
      DEFAULT_PBI_MCP_SCHEMA_TOOL

    this.defaultOauthScope =
      this.config.get<string>('FABRIC_MCP_SCOPE')?.trim() ||
      this.config.get<string>('PBI_MCP_SCOPE')?.trim() ||
      this.config.get<string>('FABRIC_OAUTH_SCOPE')?.trim() ||
      DEFAULT_FABRIC_MCP_SCOPE

    const timeoutRaw = Number(
      this.config.get<string>('FABRIC_MCP_TIMEOUT_MS') ??
        this.config.get<string>('PBI_MCP_CONNECT_TIMEOUT') ??
        30000,
    )
    this.requestTimeoutMs =
      Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 30000

    const secretSeed =
      this.config.get<string>('FABRIC_ENCRYPTION_KEY') ??
      this.config.get<string>('ENCRYPTION_KEY') ??
      this.config.get<string>('JWT_SECRET') ??
      'dev-only-fabric-encryption-key-change-me'

    if (
      !this.config.get<string>('FABRIC_ENCRYPTION_KEY') &&
      !this.config.get<string>('ENCRYPTION_KEY')
    ) {
      this.logger.warn(
        'FABRIC_ENCRYPTION_KEY / ENCRYPTION_KEY is not explicitly set; deriving key from fallback seed.',
      )
    }

    this.encryptionKey = createHash('sha256').update(secretSeed).digest()

    // Env: FABRIC_CONFIG_CACHE_TTL_MS (default 120000 = 2 min). 0 disables.
    this.configCacheTtlMs = this.resolveConfigCacheTtl()
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                           */
  /* ---------------------------------------------------------------------- */

  private resolveConfigCacheTtl(): number {
    const raw = this.config.get<string>('FABRIC_CONFIG_CACHE_TTL_MS')
    if (!raw) return 2 * 60 * 1000
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0) return 2 * 60 * 1000
    return parsed
  }

  private configCacheKey(orgId: string): string {
    return `fabric:config:${orgId}`
  }

  /**
   * Cache-aside read of the raw FabricIntegrationConfig row for an org.
   * Returns `null` when no row exists (cached as `{ record: null }` to
   * distinguish from a cache miss). Falls back to the DB on cache read
   * failure — the MCP RPC path must never break because the cache is down.
   */
  private async getCachedConfigRow(
    orgId: string,
  ): Promise<FabricIntegrationConfig | null> {
    const key = this.configCacheKey(orgId)

    if (this.configCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<CachedConfigRow>(key)
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (record=${cached.record ? 'present' : 'none'})`,
          )
          return cached.record
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`)
      }

      this.logger.debug(`Cache MISS ${key} — loading from database`)
    }

    const record = await this.prisma.fabricIntegrationConfig.findUnique({
      where: { organizationId: orgId },
    })

    if (this.configCacheTtlMs > 0) {
      try {
        await this.cache.set<CachedConfigRow>(
          key,
          { record },
          this.configCacheTtlMs,
        )
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`)
      }
    }

    return record
  }

  /**
   * Seeds the cache directly with a known value (used after upsert/delete
   * so the immediately-following getConfig() call served in the same
   * method doesn't round-trip to the DB again).
   */
  private async setCachedConfigRow(
    orgId: string,
    record: FabricIntegrationConfig | null,
  ): Promise<void> {
    if (this.configCacheTtlMs === 0) return
    const key = this.configCacheKey(orgId)
    try {
      await this.cache.set<CachedConfigRow>(
        key,
        { record },
        this.configCacheTtlMs,
      )
      this.logger.debug(
        `Seeded cache ${key} (record=${record ? 'present' : 'none'})`,
      )
    } catch (err) {
      this.logger.warn(`Cache seed failed for ${key}: ${String(err)}`)
    }
  }

  private async invalidateConfigCache(orgId: string): Promise<void> {
    const key = this.configCacheKey(orgId)
    try {
      await this.cache.del(key)
      this.logger.debug(`Invalidated cache ${key}`)
    } catch (err) {
      this.logger.warn(`Cache invalidation failed for ${key}: ${String(err)}`)
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Bootstrap helpers                                                       */
  /* ---------------------------------------------------------------------- */

  private async ensureOrganization(orgId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    })

    if (!org) {
      throw new NotFoundException(`Organization ${orgId} not found.`)
    }
  }

  private normalizeEndpointUrl(endpoint: string | null | undefined): string {
    const trimmed = endpoint?.trim().replace(/\/+$/, '')
    return trimmed || this.defaultMcpEndpoint
  }

  /* ---------------------------------------------------------------------- */
  /* Encryption (unchanged)                                                  */
  /* ---------------------------------------------------------------------- */

  private encryptValue(plainText: string | null | undefined): string | null {
    if (plainText === undefined || plainText === null) {
      return null
    }
    const trimmed = plainText.trim()
    if (!trimmed) {
      return null
    }
    if (trimmed.startsWith(ENCRYPTED_PREFIX)) {
      return trimmed
    }

    const iv = randomBytes(12)
    const cipher = createCipheriv(CIPHER_ALGORITHM, this.encryptionKey, iv)
    const encrypted = Buffer.concat([
      cipher.update(trimmed, 'utf8'),
      cipher.final(),
    ])
    const authTag = cipher.getAuthTag()

    return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`
  }

  private decryptValue(storedValue: string | null | undefined): string | null {
    if (!storedValue) {
      return null
    }

    if (!storedValue.startsWith(ENCRYPTED_PREFIX)) {
      return storedValue
    }

    const parts = storedValue.slice(ENCRYPTED_PREFIX.length).split(':')
    if (parts.length !== 3) {
      this.logger.warn(
        'Malformed encrypted Fabric credential payload; returning null so configuration can be re-saved.',
      )
      return null
    }

    try {
      const [ivB64, authTagB64, cipherB64] = parts
      const iv = Buffer.from(ivB64, 'base64')
      const authTag = Buffer.from(authTagB64, 'base64')
      const cipherText = Buffer.from(cipherB64, 'base64')

      const decipher = createDecipheriv(CIPHER_ALGORITHM, this.encryptionKey, iv)
      decipher.setAuthTag(authTag)

      const decrypted = Buffer.concat([
        decipher.update(cipherText),
        decipher.final(),
      ])

      return decrypted.toString('utf8')
    } catch (error) {
      this.logger.warn(
        `Failed to decrypt Fabric credential value (likely encrypted with a different key or tampered): ${
          error instanceof Error ? error.message : 'Unknown decryption error'
        }. Re-save Fabric configuration to re-encrypt with the active key.`,
      )
      return null
    }
  }

  private buildSecretHint(secret: string | null | undefined): string | null {
    if (!secret) {
      return null
    }
    const trimmed = secret.trim()
    if (!trimmed) {
      return null
    }
    return `••••${trimmed.slice(-4)}`
  }

  /* ---------------------------------------------------------------------- */
  /* Config CRUD (cache-aware)                                               */
  /* ---------------------------------------------------------------------- */

  async getConfig(orgId: string) {
    await this.ensureOrganization(orgId)

    const record = await this.getCachedConfigRow(orgId)

    if (!record) {
      const envEntraSecret = this.config.get<string>('ENTRA_CLIENT_SECRET')
      const envPbiSecret = this.config.get<string>('PBI_CLIENT_SECRET')

      return {
        organizationId: orgId,
        configured: false,
        source: 'environment' as const,
        entraClientId: this.config.get<string>('ENTRA_CLIENT_ID') ?? null,
        entraTenantId: this.config.get<string>('ENTRA_TENANT_ID') ?? null,
        entraRedirectUri:
          this.config.get<string>('ENTRA_REDIRECT_URI') ??
          'http://localhost:53100/callback',
        hasEntraClientSecret: Boolean(envEntraSecret),
        entraClientSecretHint: this.buildSecretHint(envEntraSecret),
        pbiTenantId: this.config.get<string>('PBI_TENANT_ID') ?? null,
        pbiClientId: this.config.get<string>('PBI_CLIENT_ID') ?? null,
        hasPbiClientSecret: Boolean(envPbiSecret),
        pbiClientSecretHint: this.buildSecretHint(envPbiSecret),
        pbiWorkspaceId: this.config.get<string>('PBI_WORKSPACE_ID') ?? null,
        pbiDatasetId: this.config.get<string>('PBI_DATASET_ID') ?? null,
        mcpEndpoint: this.defaultMcpEndpoint,
        queryTool: this.defaultQueryTool,
        schemaTool: this.defaultSchemaTool,
        oauthScope: this.defaultOauthScope,
        isActive: true,
      }
    }

    const entraClientId = this.decryptValue(record.entraClientId)
    const entraTenantId = this.decryptValue(record.entraTenantId)
    const pbiTenantId = this.decryptValue(record.pbiTenantId)
    const pbiClientId = this.decryptValue(record.pbiClientId)
    const pbiWorkspaceId = this.decryptValue(record.pbiWorkspaceId)
    const pbiDatasetId = this.decryptValue(record.pbiDatasetId)
    const decryptedEntraSecret = this.decryptValue(record.entraClientSecret)
    const decryptedPbiSecret = this.decryptValue(record.pbiClientSecret)

    return {
      id: record.id,
      organizationId: record.organizationId,
      configured: true,
      source: 'database' as const,
      entraClientId,
      entraTenantId,
      entraRedirectUri: record.entraRedirectUri,
      hasEntraClientSecret: Boolean(decryptedEntraSecret),
      entraClientSecretHint: decryptedEntraSecret
        ? (record.entraClientSecretHint ??
          this.buildSecretHint(decryptedEntraSecret))
        : null,
      pbiTenantId,
      pbiClientId,
      hasPbiClientSecret: Boolean(decryptedPbiSecret),
      pbiClientSecretHint: decryptedPbiSecret
        ? (record.pbiClientSecretHint ??
          this.buildSecretHint(decryptedPbiSecret))
        : null,
      pbiWorkspaceId,
      pbiDatasetId,
      mcpEndpoint: this.normalizeEndpointUrl(record.mcpEndpoint),
      queryTool: this.defaultQueryTool,
      schemaTool: this.defaultSchemaTool,
      oauthScope: this.defaultOauthScope,
      isActive: record.isActive,
      updatedAt: record.updatedAt,
    }
  }

  async upsertConfig(
    orgId: string,
    actorId: string,
    dto: UpsertFabricConfigDto,
  ) {
    await this.ensureOrganization(orgId)

    const existing = await this.getCachedConfigRow(orgId)

    const nextEntraClientId =
      dto.entraClientId !== undefined
        ? this.encryptValue(dto.entraClientId)
        : (existing?.entraClientId ?? null)

    const nextEntraTenantId =
      dto.entraTenantId !== undefined
        ? this.encryptValue(dto.entraTenantId)
        : (existing?.entraTenantId ?? null)

    const hasNewEntraSecret =
      dto.entraClientSecret !== undefined && dto.entraClientSecret.trim() !== ''
    const nextEntraClientSecret = hasNewEntraSecret
      ? this.encryptValue(dto.entraClientSecret)
      : (existing?.entraClientSecret ?? null)
    const nextEntraClientSecretHint = hasNewEntraSecret
      ? this.buildSecretHint(dto.entraClientSecret)
      : (existing?.entraClientSecretHint ?? null)

    const nextPbiTenantId =
      dto.pbiTenantId !== undefined
        ? this.encryptValue(dto.pbiTenantId)
        : (existing?.pbiTenantId ?? null)

    const nextPbiClientId =
      dto.pbiClientId !== undefined
        ? this.encryptValue(dto.pbiClientId)
        : (existing?.pbiClientId ?? null)

    const hasNewPbiSecret =
      dto.pbiClientSecret !== undefined && dto.pbiClientSecret.trim() !== ''
    const nextPbiClientSecret = hasNewPbiSecret
      ? this.encryptValue(dto.pbiClientSecret)
      : (existing?.pbiClientSecret ?? null)
    const nextPbiClientSecretHint = hasNewPbiSecret
      ? this.buildSecretHint(dto.pbiClientSecret)
      : (existing?.pbiClientSecretHint ?? null)

    const nextPbiWorkspaceId =
      dto.pbiWorkspaceId !== undefined
        ? this.encryptValue(dto.pbiWorkspaceId)
        : (existing?.pbiWorkspaceId ?? null)

    const nextPbiDatasetId =
      dto.pbiDatasetId !== undefined
        ? this.encryptValue(dto.pbiDatasetId)
        : (existing?.pbiDatasetId ?? null)

    const normalizedEndpoint =
      dto.mcpEndpoint !== undefined
        ? this.normalizeEndpointUrl(dto.mcpEndpoint)
        : this.normalizeEndpointUrl(existing?.mcpEndpoint)

    const saved = await this.prisma.fabricIntegrationConfig.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId,
        entraClientId: nextEntraClientId,
        entraClientSecret: nextEntraClientSecret,
        entraClientSecretHint: nextEntraClientSecretHint,
        entraTenantId: nextEntraTenantId,
        entraRedirectUri:
          dto.entraRedirectUri?.trim() || 'http://localhost:53100/callback',
        pbiTenantId: nextPbiTenantId,
        pbiClientId: nextPbiClientId,
        pbiClientSecret: nextPbiClientSecret,
        pbiClientSecretHint: nextPbiClientSecretHint,
        pbiWorkspaceId: nextPbiWorkspaceId,
        pbiDatasetId: nextPbiDatasetId,
        mcpEndpoint: normalizedEndpoint,
        isActive: dto.isActive ?? true,
      },
      update: {
        entraClientId: nextEntraClientId,
        entraClientSecret: nextEntraClientSecret,
        entraClientSecretHint: nextEntraClientSecretHint,
        entraTenantId: nextEntraTenantId,
        ...(dto.entraRedirectUri !== undefined
          ? { entraRedirectUri: dto.entraRedirectUri.trim() || null }
          : {}),
        pbiTenantId: nextPbiTenantId,
        pbiClientId: nextPbiClientId,
        pbiClientSecret: nextPbiClientSecret,
        pbiClientSecretHint: nextPbiClientSecretHint,
        pbiWorkspaceId: nextPbiWorkspaceId,
        pbiDatasetId: nextPbiDatasetId,
        ...(dto.mcpEndpoint !== undefined
          ? { mcpEndpoint: normalizedEndpoint }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    })

    // Drop any client-credentials token cached for this org — the underlying
    // credentials may have changed, so the token must be re-acquired.
    this.clientCredentialsCache.delete(orgId)

    // Seed the cache directly with the saved row so the `getConfig()` call
    // below hits the cache instead of round-tripping to the DB again.
    await this.setCachedConfigRow(orgId, saved)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: existing ? 'fabric.config.update' : 'fabric.config.create',
      entity: 'fabric_integration_config',
      entityId: saved.id,
      metadata: {
        hasEntraClientId: Boolean(saved.entraClientId),
        hasEntraClientSecret: Boolean(saved.entraClientSecret),
        hasEntraTenantId: Boolean(saved.entraTenantId),
        hasPbiTenantId: Boolean(saved.pbiTenantId),
        hasPbiClientId: Boolean(saved.pbiClientId),
        hasPbiClientSecret: Boolean(saved.pbiClientSecret),
        hasPbiWorkspaceId: Boolean(saved.pbiWorkspaceId),
        hasPbiDatasetId: Boolean(saved.pbiDatasetId),
        isActive: saved.isActive,
      },
    })

    return this.getConfig(orgId)
  }

  async deleteConfig(orgId: string, actorId: string): Promise<void> {
    await this.ensureOrganization(orgId)

    const existing = await this.getCachedConfigRow(orgId)

    if (!existing) {
      throw new NotFoundException(
        `No saved Microsoft Fabric configuration found for organization ${orgId}.`,
      )
    }

    await this.prisma.fabricIntegrationConfig.delete({
      where: { id: existing.id },
    })

    this.clientCredentialsCache.delete(orgId)

    // Seed the cache with `{ record: null }` — the next getConfig() HITs
    // and returns the env fallback view without a DB round-trip.
    await this.setCachedConfigRow(orgId, null)

    await this.audit.record({
      organizationId: orgId,
      actorId,
      action: 'fabric.config.delete',
      entity: 'fabric_integration_config',
      entityId: existing.id,
      metadata: {
        organizationId: orgId,
      },
    })
  }

  /* ---------------------------------------------------------------------- */
  /* Settings resolution (cache-aware)                                       */
  /* ---------------------------------------------------------------------- */

  private async resolveSettings(orgId: string): Promise<ResolvedFabricSettings> {
    await this.ensureOrganization(orgId)

    const dbConfig = await this.getCachedConfigRow(orgId)

    if (dbConfig) {
      if (!dbConfig.isActive) {
        throw new ServiceUnavailableException(
          `Microsoft Fabric integration is disabled for organization ${orgId}.`,
        )
      }

      return {
        organizationId: orgId,
        mcpEndpoint: this.normalizeEndpointUrl(
          dbConfig.mcpEndpoint ||
            this.config.get<string>('FABRIC_POWERBI_MCP_URL') ||
            this.config.get<string>('PBI_MCP_URL'),
        ),
        queryTool: this.defaultQueryTool,
        schemaTool: this.defaultSchemaTool,
        oauthScope: this.defaultOauthScope,
        entraClientId:
          this.decryptValue(dbConfig.entraClientId) ??
          this.config.get<string>('ENTRA_CLIENT_ID') ??
          null,
        entraClientSecret:
          this.decryptValue(dbConfig.entraClientSecret) ??
          this.config.get<string>('ENTRA_CLIENT_SECRET') ??
          null,
        entraTenantId:
          this.decryptValue(dbConfig.entraTenantId) ??
          this.config.get<string>('ENTRA_TENANT_ID') ??
          null,
        entraRedirectUri:
          dbConfig.entraRedirectUri ??
          this.config.get<string>('ENTRA_REDIRECT_URI') ??
          null,
        pbiTenantId:
          this.decryptValue(dbConfig.pbiTenantId) ??
          this.config.get<string>('PBI_TENANT_ID') ??
          null,
        pbiClientId:
          this.decryptValue(dbConfig.pbiClientId) ??
          this.config.get<string>('PBI_CLIENT_ID') ??
          null,
        pbiClientSecret:
          this.decryptValue(dbConfig.pbiClientSecret) ??
          this.config.get<string>('PBI_CLIENT_SECRET') ??
          null,
        pbiWorkspaceId:
          this.decryptValue(dbConfig.pbiWorkspaceId) ??
          this.config.get<string>('PBI_WORKSPACE_ID') ??
          null,
        pbiDatasetId:
          this.decryptValue(dbConfig.pbiDatasetId) ??
          this.config.get<string>('PBI_DATASET_ID') ??
          null,
        isActive: true,
        source: 'database',
      }
    }

    return {
      organizationId: orgId,
      mcpEndpoint: this.defaultMcpEndpoint,
      queryTool: this.defaultQueryTool,
      schemaTool: this.defaultSchemaTool,
      oauthScope: this.defaultOauthScope,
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

  private resolveTenantId(settings: ResolvedFabricSettings): string | null {
    return (
      settings.pbiTenantId ||
      settings.entraTenantId ||
      this.config.get<string>('ENTRA_TENANT_ID')?.trim() ||
      null
    )
  }

  private isHostedPowerBiConsumptionEndpoint(endpoint: string): boolean {
    try {
      const url = new URL(endpoint)
      return (
        url.hostname.toLowerCase() === 'api.fabric.microsoft.com' &&
        url.pathname.replace(/\/+$/, '') === '/v1/mcp/powerbi'
      )
    } catch {
      return false
    }
  }

  private getConfiguredStaticAccessToken(): string | null {
    const candidates = [
      this.config.get<string>('PBI_ACCESS_TOKEN'),
      this.config.get<string>('FABRIC_MCP_ACCESS_TOKEN'),
      this.config.get<string>('MICROSOFT_FABRIC_TOKEN'),
    ]

    for (const value of candidates) {
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim()
      }
    }
    return null
  }

  /* ---------------------------------------------------------------------- */
  /* Token acquisition                                                       */
  /* ---------------------------------------------------------------------- */

  private async acquireClientCredentialsToken(
    orgId: string,
    settings: ResolvedFabricSettings,
  ): Promise<string> {
    const cached = this.clientCredentialsCache.get(orgId)
    if (cached && cached.expiresAtMs > Date.now() + 30_000) {
      return cached.token
    }

    const tenantId = this.resolveTenantId(settings)
    const clientId = settings.pbiClientId || settings.entraClientId
    const clientSecret = settings.pbiClientSecret || settings.entraClientSecret

    if (!tenantId || !clientId || !clientSecret) {
      throw new ServiceUnavailableException(
        `Microsoft Fabric credentials are not configured for organization ${orgId}. ` +
          `Provide an accessToken / PBI_ACCESS_TOKEN or save PBI/Entra credentials.`,
      )
    }

    const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(
      tenantId,
    )}/oauth2/v2.0/token`

    const formBody = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      scope: settings.oauthScope,
      grant_type: 'client_credentials',
    })

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)

    try {
      const res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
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
          details: payload,
        })
      }

      const expiresInSec =
        typeof payload.expires_in === 'number' && payload.expires_in > 0
          ? payload.expires_in
          : 3600

      this.clientCredentialsCache.set(orgId, {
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

  private async acquireDelegatedFabricToken(
    actorId: string,
    settings: ResolvedFabricSettings,
  ): Promise<string> {
    const tenantId = this.resolveTenantId(settings)

    if (!tenantId) {
      throw new ServiceUnavailableException(
        'No Microsoft tenant ID is configured. Set ENTRA_TENANT_ID (env) or ' +
          'save PBI_TENANT_ID / ENTRA_TENANT_ID in the Fabric configuration.',
      )
    }

    try {
      return await this.microsoftTokenService.getAccessTokenForFabric(
        actorId,
        tenantId,
      )
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logger.warn(
        `Delegated Fabric MCP token acquisition failed for user ${actorId} ` +
          `(tenant=${tenantId}): ${detail}`,
      )
      throw new ServiceUnavailableException(
        `Unable to acquire a delegated Fabric MCP token automatically. ` +
          `The user must sign in with Microsoft again so the scope ` +
          `${DEFAULT_FABRIC_MCP_SCOPE} is granted and cached. ` +
          `Alternatively, paste a valid delegated token in the ` +
          `"Direct Bearer Access Token" field on the Fabric page. ` +
          `Underlying error: ${detail}`,
      )
    }
  }

  private async resolveAccessToken(
    orgId: string,
    actorId: string,
    settings: ResolvedFabricSettings,
    overrideToken?: string,
  ): Promise<ResolvedToken> {
    if (overrideToken?.trim()) {
      return { token: overrideToken.trim(), source: 'override' }
    }

    if (this.isHostedPowerBiConsumptionEndpoint(settings.mcpEndpoint)) {
      const token = await this.acquireDelegatedFabricToken(actorId, settings)
      return { token, source: 'msal-delegated' }
    }

    const staticToken = this.getConfiguredStaticAccessToken()
    if (staticToken) {
      return { token: staticToken, source: 'static-env' }
    }

    const token = await this.acquireClientCredentialsToken(orgId, settings)
    return { token, source: 'client-credentials' }
  }

  /* ---------------------------------------------------------------------- */
  /* Tool argument normalization                                             */
  /* ---------------------------------------------------------------------- */

  private normalizeToolArguments(
    rawArgs: Record<string, unknown> | undefined,
    settings: ResolvedFabricSettings,
    workspaceIdOverride?: string,
  ): {
    arguments: Record<string, unknown>
    effectiveWorkspaceId: string | undefined
  } {
    const args: Record<string, unknown> = { ...(rawArgs ?? {}) }

    const effectiveWorkspaceId =
      workspaceIdOverride?.trim() ||
      (typeof args.workspaceId === 'string' && args.workspaceId.trim()
        ? args.workspaceId.trim()
        : (settings.pbiWorkspaceId ?? undefined))

    if (effectiveWorkspaceId && !args.workspaceId) {
      args.workspaceId = effectiveWorkspaceId
    }

    const modelId = settings.pbiDatasetId ?? undefined
    if (modelId && !args.semanticModelId && !args.datasetId) {
      args.semanticModelId = modelId
    }

    return { arguments: args, effectiveWorkspaceId }
  }

  /* ---------------------------------------------------------------------- */
  /* MCP RPC                                                                 */
  /* ---------------------------------------------------------------------- */

  async sendMcpRpc<T = unknown>(
    orgId: string,
    actorId: string,
    dto: FabricMcpRequestDto,
  ): Promise<JsonRpcResponse<T>> {
    const settings = await this.resolveSettings(orgId)
    const resolved = await this.resolveAccessToken(
      orgId,
      actorId,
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
      Authorization: `Bearer ${resolved.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }

    if (workspaceId) {
      headers['x-ms-workspace-id'] = workspaceId
    }
    if (dto.tmdlVersion?.trim()) {
      headers['x-tmdl-version'] = dto.tmdlVersion.trim()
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
        const wwwAuthenticate = response.headers.get('www-authenticate')
        this.logger.warn(
          {
            orgId,
            actorId,
            tokenSource: resolved.source,
            status: response.status,
            wwwAuthenticate,
            details: parsedBody,
          },
          `Fabric Power BI MCP responded with HTTP ${response.status} for org ${orgId}`,
        )

        const isHostedPowerBiMcp = this.isHostedPowerBiConsumptionEndpoint(
          settings.mcpEndpoint,
        )
        const message =
          response.status === 401 && isHostedPowerBiMcp
            ? `Microsoft Fabric rejected the access token (401 Unauthorized). ` +
              `Token source: ${resolved.source}. ` +
              `The hosted Fabric MCP endpoint requires a delegated Microsoft Entra user token scoped to ${DEFAULT_FABRIC_MCP_SCOPE}. ` +
              `Make sure the user has signed in with Microsoft and consented to the Fabric scope, ` +
              `or paste a fresh delegated token in the "Direct Bearer Access Token" field. ` +
              `Client-credentials tokens and tokens minted for https://analysis.windows.net/powerbi/api/.default are rejected by this endpoint.`
            : `Fabric Power BI MCP request failed with status ${response.status}.`

        throw new BadGatewayException({
          message,
          status: response.status,
          ...(wwwAuthenticate ? { wwwAuthenticate } : {}),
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
          tokenSource: resolved.source,
          workspaceId: workspaceId ?? null,
          semanticModelId: settings.pbiDatasetId ?? null,
          tmdlVersion: dto.tmdlVersion?.trim() ?? null,
        },
      })

      if (
        parsedBody &&
        typeof parsedBody === 'object' &&
        'jsonrpc' in parsedBody
      ) {
        return parsedBody as JsonRpcResponse<T>
      }

      return { jsonrpc: '2.0', id: rpcId, result: parsedBody as T }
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
    tmdlVersion?: string,
  ) {
    return this.sendMcpRpc(orgId, actorId, {
      method: 'tools/list',
      accessToken,
      workspaceId,
      tmdlVersion,
    })
  }

  async callTool(orgId: string, actorId: string, dto: CallFabricToolDto) {
    const settings = await this.resolveSettings(orgId)
    const { arguments: normalizedArgs, effectiveWorkspaceId } =
      this.normalizeToolArguments(dto.arguments, settings, dto.workspaceId)

    return this.sendMcpRpc(orgId, actorId, {
      method: 'tools/call',
      params: {
        name: dto.toolName.trim(),
        arguments: normalizedArgs,
      },
      accessToken: dto.accessToken,
      workspaceId: effectiveWorkspaceId,
      tmdlVersion: dto.tmdlVersion,
    })
  }

  /* ---------------------------------------------------------------------- */
  /* Connection status                                                       */
  /* ---------------------------------------------------------------------- */

  async getConnectionStatus(orgId: string, actorId: string, probe = true) {
    await this.ensureOrganization(orgId)

    const [semanticModelCount, settings] = await Promise.all([
      this.prisma.semanticModel.count({ where: { organizationId: orgId } }),
      this.resolveSettings(orgId),
    ])

    const requiresDelegatedUserToken = this.isHostedPowerBiConsumptionEndpoint(
      settings.mcpEndpoint,
    )
    const hasServicePrincipal = Boolean(
      this.resolveTenantId(settings) &&
        (settings.pbiClientId || settings.entraClientId) &&
        (settings.pbiClientSecret || settings.entraClientSecret),
    )

    let hasDelegatedToken = false
    let delegatedTokenError: string | null = null

    if (requiresDelegatedUserToken) {
      const tenantId = this.resolveTenantId(settings)
      if (tenantId) {
        try {
          await this.microsoftTokenService.getAccessTokenForFabric(
            actorId,
            tenantId,
          )
          hasDelegatedToken = true
        } catch (error) {
          delegatedTokenError =
            error instanceof Error ? error.message : String(error)
        }
      } else {
        delegatedTokenError =
          'No Microsoft tenant ID configured (ENTRA_TENANT_ID / PBI_TENANT_ID).'
      }
    }

    const hasStaticToken = Boolean(this.getConfiguredStaticAccessToken())

    return {
      organizationId: orgId,
      endpoint: settings.mcpEndpoint,
      queryTool: settings.queryTool,
      schemaTool: settings.schemaTool,
      oauthScope: settings.oauthScope,
      configSource: settings.source,
      requiresDelegatedUserToken,
      hasServicePrincipal,
      hasDefaultToken: requiresDelegatedUserToken
        ? hasDelegatedToken
        : hasStaticToken || hasServicePrincipal,
      hasAccessTokenConfigured: hasDelegatedToken || hasStaticToken,
      ...(delegatedTokenError ? { delegatedTokenError } : {}),
      pbiWorkspaceId: settings.pbiWorkspaceId,
      pbiDatasetId: settings.pbiDatasetId,
      semanticModelId: settings.pbiDatasetId,
      semanticModelCount,
      probeRequested: probe,
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */