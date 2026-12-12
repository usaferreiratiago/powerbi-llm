import {
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  AccountInfo,
  ConfidentialClientApplication,
} from '@azure/msal-node'

import { PrismaService } from '../../prisma/prisma.service'
import { EncryptionService } from '../../common/security/encryption.service'

/**
 * The Microsoft Fabric MCP endpoint
 * (https://api.fabric.microsoft.com/v1/mcp/powerbi) only accepts delegated
 * user tokens whose audience is the Fabric API. Tokens minted for
 * https://analysis.windows.net/powerbi/api/... are rejected with
 * `401 invalid_request`, as are client-credentials (app-only) tokens.
 *
 * Keep this in sync with DEFAULT_FABRIC_MCP_SCOPE in fabric.service.ts.
 */
export const FABRIC_MCP_SCOPE =
  'https://api.fabric.microsoft.com/.default'

/**
 * The Power BI REST API (api.powerbi.com) — dashboards, reports,
 * executeQueries, INFO.VIEW.* — uses a different audience. A single access
 * token cannot serve both APIs.
 */
export const POWER_BI_REST_SCOPE =
  'https://analysis.windows.net/powerbi/api/.default'

export type MicrosoftApi = 'fabric' | 'powerbi-rest'

export interface AcquiredToken {
  accessToken: string
  scopes: string[]
  expiresOn: Date | null
}

@Injectable()
export class MicrosoftTokenService {
  private readonly logger = new Logger(MicrosoftTokenService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly config: ConfigService,
  ) {}

  createClient(tenantId: string): ConfidentialClientApplication {
    const clientId = this.config.getOrThrow<string>('ENTRA_CLIENT_ID')
    const clientSecret = this.config.getOrThrow<string>(
      'ENTRA_CLIENT_SECRET',
    )

    return new ConfidentialClientApplication({
      auth: {
        clientId,
        clientSecret,
        authority: `https://login.microsoftonline.com/${tenantId}`,
      },
      system: {
        loggerOptions: {
          piiLoggingEnabled: false,
          loggerCallback: () => undefined,
        },
      },
    })
  }

  async restoreCache(
    userId: string,
    tenantId: string,
    client: ConfidentialClientApplication,
  ): Promise<boolean> {
    const stored = await this.prisma.microsoftOAuthToken.findUnique({
      where: {
        userId_tenantId: {
          userId,
          tenantId,
        },
      },
    })

    if (!stored) {
      return false
    }

    const serializedCache = this.encryption.decrypt(
      stored.encryptedTokenCache,
    )

    client.getTokenCache().deserialize(serializedCache)

    return true
  }

  async persistCache(
    userId: string,
    tenantId: string,
    client: ConfidentialClientApplication,
  ): Promise<void> {
    const serializedCache = client.getTokenCache().serialize()

    if (!serializedCache) {
      throw new UnauthorizedException('Microsoft token cache is empty.')
    }

    const encryptedTokenCache = this.encryption.encrypt(serializedCache)

    await this.prisma.microsoftOAuthToken.upsert({
      where: {
        userId_tenantId: {
          userId,
          tenantId,
        },
      },
      create: {
        userId,
        tenantId,
        encryptedTokenCache,
      },
      update: {
        encryptedTokenCache,
      },
    })
  }

  /* ---------------------------------------------------------------------- */
  /* Public API — one method per audience                                    */
  /* ---------------------------------------------------------------------- */

  /**
   * Token for the hosted Fabric MCP endpoint
   * (GetSemanticModelSchema, ExecuteQuery, tools/list, tools/call).
   */
  async getAccessTokenForFabric(
    userId: string,
    tenantId: string,
  ): Promise<string> {
    return this.getAccessToken(userId, tenantId, [FABRIC_MCP_SCOPE])
  }

  /**
   * Token for the Power BI REST API
   * (dashboards, reports, executeQueries, INFO.VIEW.*).
   */
  async getAccessTokenForPowerBiRest(
    userId: string,
    tenantId: string,
  ): Promise<string> {
    return this.getAccessToken(userId, tenantId, [POWER_BI_REST_SCOPE])
  }

  /**
   * Low-level accessor for callers that know which scopes they need.
   *
   * `scopes` must belong to a single audience — mixing Fabric and Power BI
   * REST scopes in one call is invalid for Entra ID and will surface as an
   * opaque `invalid_scope` error from MSAL. This method fails fast with a
   * clear message instead.
   *
   * When `scopes` is omitted, {@link getDefaultScopes} is used, which now
   * returns the Fabric MCP scope (previously it returned Power BI REST,
   * which is what made every Fabric MCP call fail with 401).
   */
  async getAccessToken(
    userId: string,
    tenantId: string,
    scopes?: string[],
  ): Promise<string> {
    const result = await this.acquireToken(userId, tenantId, scopes)
    return result.accessToken
  }

  /**
   * Returns the full token result (accessToken, scopes, expiresOn) so callers
   * can cache, log, or inspect expiry without a second round-trip.
   */
  async acquireToken(
    userId: string,
    tenantId: string,
    scopes?: string[],
  ): Promise<AcquiredToken> {
    const client = this.createClient(tenantId)

    const restored = await this.restoreCache(userId, tenantId, client)
    if (!restored) {
      throw new UnauthorizedException(
        'Microsoft authorization is required. Please connect your Microsoft account.',
      )
    }

    const accounts: AccountInfo[] = await client
      .getTokenCache()
      .getAllAccounts()

    const account = accounts.find((item) => item.tenantId === tenantId)

    if (!account) {
      throw new UnauthorizedException(
        'No Microsoft account was found in the stored token cache.',
      )
    }

    const requestedScopes = scopes ?? this.getDefaultScopes()
    this.assertSingleAudience(requestedScopes)

    try {
      const result = await client.acquireTokenSilent({
        account,
        scopes: requestedScopes,
      })

      if (!result?.accessToken) {
        throw new UnauthorizedException(
          'Microsoft did not return a valid access token.',
        )
      }

      // Refresh tokens rotate; persist the updated cache after every
      // successful acquisition.
      await this.persistCache(userId, tenantId, client)

      this.logger.debug(
        `Acquired ${this.describeAudience(requestedScopes)} token for user ${userId} (scopes=${requestedScopes.join(
          ' ',
        )}, expiresOn=${result.expiresOn?.toISOString() ?? 'unknown'})`,
      )

      return {
        accessToken: result.accessToken,
        scopes: requestedScopes,
        expiresOn: result.expiresOn ?? null,
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error)

      // Entra ID signals "user must sign in again with the new scope" with
      // one of these. Anywhere else is a generic failure.
      if (
        message.includes('interaction_required') ||
        message.includes('consent_required') ||
        message.includes('invalid_grant') ||
        message.includes('AADSTS65001') // consent not granted
      ) {
        this.logger.warn(
          `Silent token acquisition for ${this.describeAudience(
            requestedScopes,
          )} requires user interaction (scopes=${requestedScopes.join(
            ' ',
          )}): ${message}`,
        )
        throw new UnauthorizedException(
          `The user must re-consent to the required scope (${requestedScopes.join(
            ', ',
          )}). Restart the Microsoft sign-in flow so the new scope is granted.`,
        )
      }

      this.logger.error(
        `Silent token acquisition failed for ${this.describeAudience(
          requestedScopes,
        )} (scopes=${requestedScopes.join(' ')}): ${message}`,
      )
      throw new UnauthorizedException(
        'Unable to acquire a Microsoft access token silently. The user may need to reconnect their Microsoft account.',
      )
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Scopes                                                                  */
  /* ---------------------------------------------------------------------- */

  /**
   * Default scope when a caller does not specify one.
   *
   * Priority:
   *   1. FABRIC_MCP_SCOPE (a single, explicit scope) — the right choice for
   *      the hosted Fabric MCP endpoint.
   *   2. MICROSOFT_OAUTH_SCOPES — legacy env var. Its Fabric scopes (if any)
   *      are used; a Power BI-only value produces a warning and falls back
   *      to the Fabric default, because a Power BI token can never satisfy
   *      the Fabric MCP endpoint.
   *   3. FABRIC_MCP_SCOPE constant.
   */
  getDefaultScopes(): string[] {
    const explicit = this.config.get<string>('FABRIC_MCP_SCOPE')
    if (explicit?.trim()) {
      return [explicit.trim()]
    }

    const legacy = this.config.get<string>('MICROSOFT_OAUTH_SCOPES')
    if (legacy?.trim()) {
      const parsed = legacy
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean)

      const fabricScopes = parsed.filter((scope) =>
        scope.startsWith('https://api.fabric.microsoft.com/'),
      )

      if (fabricScopes.length > 0) {
        return fabricScopes
      }

      this.logger.warn(
        'MICROSOFT_OAUTH_SCOPES does not contain a Fabric scope ' +
          '(https://api.fabric.microsoft.com/...). Falling back to the Fabric ' +
          'MCP default — Fabric MCP calls would otherwise fail with 401 ' +
          'invalid_request. Use getAccessTokenForPowerBiRest() if you need a ' +
          'Power BI REST token.',
      )
    }

    return [FABRIC_MCP_SCOPE]
  }

  /**
   * Returns the scopes for a given API, honouring FABRIC_MCP_SCOPE /
   * PBI_REST_SCOPE env overrides when set.
   */
  getScopesForApi(api: MicrosoftApi): string[] {
    if (api === 'fabric') {
      return [
        this.config.get<string>('FABRIC_MCP_SCOPE')?.trim() ||
          FABRIC_MCP_SCOPE,
      ]
    }
    return [
      this.config.get<string>('PBI_REST_SCOPE')?.trim() ||
        POWER_BI_REST_SCOPE,
    ]
  }

  /**
   * Friendly label used in logs. Never leaks the token; only its audience.
   */
  private describeAudience(scopes: string[]): string {
    if (scopes.some((s) => s.startsWith('https://api.fabric.microsoft.com/'))) {
      return 'Fabric MCP'
    }
    if (
      scopes.some((s) =>
        s.startsWith('https://analysis.windows.net/powerbi/api/'),
      )
    ) {
      return 'Power BI REST'
    }
    if (scopes.some((s) => s.startsWith('https://graph.microsoft.com/'))) {
      return 'Microsoft Graph'
    }
    return 'Microsoft'
  }

  /**
   * MSAL rejects requests that mix scopes from different audiences. Fail fast
   * with a clear message so the caller knows what to fix, instead of an
   * opaque `invalid_scope` from Entra ID.
   */
  private assertSingleAudience(scopes: string[]): void {
    const audiences = new Set(
      scopes.map((scope) => {
        if (scope.startsWith('https://api.fabric.microsoft.com/')) {
          return 'fabric'
        }
        if (scope.startsWith('https://analysis.windows.net/powerbi/api/')) {
          return 'powerbi-rest'
        }
        if (scope.startsWith('https://graph.microsoft.com/')) {
          return 'graph'
        }
        // Any other resource: use its origin as the audience key.
        return scope.split('/').slice(0, 3).join('/')
      }),
    )

    if (audiences.size > 1) {
      throw new UnauthorizedException(
        `Refusing to request a token with scopes from multiple audiences (${[
          ...audiences,
        ].join(
          ', ',
        )}). Request one audience per call: Fabric MCP needs ` +
          `${FABRIC_MCP_SCOPE}, Power BI REST needs ${POWER_BI_REST_SCOPE}.`,
      )
    }
  }

  async removeTokenCache(
    userId: string,
    tenantId: string,
  ): Promise<void> {
    await this.prisma.microsoftOAuthToken.deleteMany({
      where: {
        userId,
        tenantId,
      },
    })
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */