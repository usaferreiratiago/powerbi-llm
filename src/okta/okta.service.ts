import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { JwtService } from '@nestjs/jwt';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import type { OktaIntegrationConfig } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UpsertOktaConfigDto } from './dto/okta.dto';

export type OktaOAuthMode = 'login' | 'link';

export interface ResolvedOktaTenantConfig {
  organizationId: string | null;
  source: 'database' | 'environment';
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  clientSecretHint: string | null;
  isActive: boolean;
}

interface OktaOAuthState {
  purpose: 'okta-oauth';
  mode: OktaOAuthMode;
  organizationId?: string;
  userId?: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  nonce: string;
  codeVerifier: string;
  expiresAt: number;
}

interface OktaTokenResponse {
  access_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
}

interface OktaIdTokenClaims {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  nonce?: string;
  email?: string;
  preferred_username?: string;
  name?: string;
}

interface OktaUserInfoResponse {
  sub?: string;
  email?: string;
  name?: string;
  preferred_username?: string;
}

/**
 * Wraps the raw OktaIntegrationConfig row so a single stable cache entry per
 * org can distinguish "cache miss" (undefined from cache.get) from "we
 * checked and DB has no row" (cached record === null).
 */
type CachedConfigRow = {
  record: OktaIntegrationConfig | null;
};

@Injectable()
export class OktaService {
  private readonly logger = new Logger(OktaService.name);
  private readonly configCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: OKTA_CONFIG_CACHE_TTL_MS (default 300000 = 5 min). 0 disables.
    this.configCacheTtlMs = this.resolveConfigCacheTtl();
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveConfigCacheTtl(): number {
    const raw = this.config.get<string>('OKTA_CONFIG_CACHE_TTL_MS');
    if (!raw) return 5 * 60 * 1000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000;
    return parsed;
  }

  private configCacheKey(orgId: string): string {
    return `okta:config:${orgId}`;
  }

  /**
   * Cache-aside read of the raw OktaIntegrationConfig row for an org.
   * Returns `null` when no row exists (cached as `{ record: null }` to
   * distinguish from a cache miss). Falls back to DB on cache failure —
   * OAuth flows must not break because the cache is down.
   */
  private async getCachedConfigRow(
    orgId: string,
  ): Promise<OktaIntegrationConfig | null> {
    const key = this.configCacheKey(orgId);

    if (this.configCacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<CachedConfigRow>(key);
        if (cached) {
          this.logger.debug(
            `Cache HIT ${key} (record=${cached.record ? 'present' : 'none'})`,
          );
          return cached.record;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
      }

      this.logger.debug(`Cache MISS ${key} — loading from database`);
    }

    const record = await this.prisma.oktaIntegrationConfig.findUnique({
      where: { organizationId: orgId },
    });

    if (this.configCacheTtlMs > 0) {
      try {
        await this.cache.set<CachedConfigRow>(
          key,
          { record },
          this.configCacheTtlMs,
        );
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
      }
    }

    return record;
  }

  /**
   * Seeds the cache directly with a known value (used after upsert so the
   * immediately-following getOrganizationConfig() call in the same method
   * doesn't round-trip to the DB again).
   */
  private async setCachedConfigRow(
    orgId: string,
    record: OktaIntegrationConfig | null,
  ): Promise<void> {
    if (this.configCacheTtlMs === 0) return;
    const key = this.configCacheKey(orgId);
    try {
      await this.cache.set<CachedConfigRow>(
        key,
        { record },
        this.configCacheTtlMs,
      );
      this.logger.debug(
        `Seeded cache ${key} (record=${record ? 'present' : 'none'})`,
      );
    } catch (err) {
      this.logger.warn(`Cache seed failed for ${key}: ${String(err)}`);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Scope and secret helpers (unchanged)                                     */
  /* ------------------------------------------------------------------------ */

  private parseScopes(raw?: string | null): string[] {
    const parsed = (
      raw ??
      this.config.get<string>('OKTA_SCOPES') ??
      'openid profile email'
    )
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return Array.from(new Set(['openid', 'profile', 'email', ...parsed]));
  }

  private getStateSecret(): string {
    const secret =
      this.config.get<string>('OAUTH_STATE_SECRET')?.trim() ||
      this.config.get<string>('JWT_SECRET')?.trim();

    if (!secret) {
      throw new BadRequestException(
        'OAUTH_STATE_SECRET or JWT_SECRET must be configured.',
      );
    }

    return secret;
  }

  private getEncryptionKey(): Buffer {
    const rawKey =
      this.config.get<string>('OAUTH_TOKEN_ENCRYPTION_KEY')?.trim() ||
      this.getStateSecret();
    return createHash('sha256').update(rawKey).digest();
  }

  private encryptSecret(plainText: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
    const encrypted = Buffer.concat([
      cipher.update(plainText, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
  }

  private decryptSecret(cipherText: string): string {
    const parts = cipherText.split('.');
    if (parts.length !== 3) {
      throw new BadRequestException('Encrypted Okta secret format is invalid.');
    }
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const data = Buffer.from(dataB64, 'base64url');

    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.getEncryptionKey(),
      iv,
    );
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      'utf8',
    );
  }

  private makeSecretHint(secret: string): string {
    const trimmed = secret.trim();
    if (trimmed.length <= 4) {
      return '****';
    }
    return `••••${trimmed.slice(-4)}`;
  }

  /* ------------------------------------------------------------------------ */
  /* Guards (unchanged — must stay direct)                                    */
  /* ------------------------------------------------------------------------ */

  private async ensureOrganizationExists(organizationId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!org) {
      throw new NotFoundException(`Organization ${organizationId} not found.`);
    }
  }

  private async assertOrgAdminOrOwner(
    organizationId: string,
    userId?: string,
  ): Promise<void> {
    await this.ensureOrganizationExists(organizationId);
    if (!userId) {
      throw new UnauthorizedException('Authentication is required.');
    }
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: {
          userId,
          organizationId,
        },
      },
      select: { role: true },
    });
    if (!membership || !['OWNER', 'ADMIN'].includes(membership.role)) {
      throw new ForbiddenException(
        'Only organization owners or admins can manage Okta settings.',
      );
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Config CRUD (cache-aware)                                                */
  /* ------------------------------------------------------------------------ */

  async getOrganizationConfig(organizationId: string, actorUserId?: string) {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);

    const dbConfig = await this.getCachedConfigRow(organizationId);

    const envIssuer =
      this.config.get<string>('OKTA_ISSUER')?.trim().replace(/\/+$/, '') ||
      null;
    const envClientId =
      this.config.get<string>('OKTA_CLIENT_ID')?.trim() || null;
    const envRedirectUri =
      this.config.get<string>('OKTA_REDIRECT_URI')?.trim() || null;
    const envScopes = this.parseScopes(
      this.config.get<string>('OKTA_SCOPES'),
    ).join(' ');

    return {
      organizationId,
      configured: Boolean(
        dbConfig?.issuer || dbConfig?.clientId || envIssuer || envClientId,
      ),
      source: dbConfig ? ('database' as const) : ('environment' as const),
      issuer: dbConfig?.issuer ?? envIssuer,
      clientId: dbConfig?.clientId ?? envClientId,
      hasClientSecret: Boolean(
        dbConfig?.clientSecret || this.config.get<string>('OKTA_CLIENT_SECRET'),
      ),
      clientSecretHint: dbConfig?.clientSecretHint ?? null,
      redirectUri: dbConfig?.redirectUri ?? envRedirectUri,
      scopes: dbConfig?.scopes ?? envScopes,
      isActive: dbConfig?.isActive ?? true,
      updatedAt: dbConfig?.updatedAt ?? null,
    };
  }

  async upsertOrganizationConfig(
    organizationId: string,
    dto: UpsertOktaConfigDto,
    actorUserId?: string,
  ) {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);

    const existing = await this.getCachedConfigRow(organizationId);

    const normalizedIssuer =
      dto.issuer !== undefined
        ? dto.issuer.trim().replace(/\/+$/, '') || null
        : (existing?.issuer ?? null);

    const normalizedClientId =
      dto.clientId !== undefined
        ? dto.clientId.trim() || null
        : (existing?.clientId ?? null);

    const normalizedRedirectUri =
      dto.redirectUri !== undefined
        ? dto.redirectUri.trim() || null
        : (existing?.redirectUri ?? null);

    const normalizedScopes =
      dto.scopes !== undefined
        ? this.parseScopes(dto.scopes).join(' ')
        : (existing?.scopes ?? 'openid profile email');

    let encryptedSecret = existing?.clientSecret ?? null;
    let secretHint = existing?.clientSecretHint ?? null;

    if (dto.clientSecret !== undefined) {
      const trimmedSecret = dto.clientSecret.trim();
      if (trimmedSecret.length > 0) {
        encryptedSecret = this.encryptSecret(trimmedSecret);
        secretHint = this.makeSecretHint(trimmedSecret);
      }
    }

    const saved = await this.prisma.oktaIntegrationConfig.upsert({
      where: { organizationId },
      create: {
        organizationId,
        issuer: normalizedIssuer,
        clientId: normalizedClientId,
        clientSecret: encryptedSecret,
        clientSecretHint: secretHint,
        redirectUri: normalizedRedirectUri,
        scopes: normalizedScopes,
        isActive: dto.isActive ?? true,
      },
      update: {
        issuer: normalizedIssuer,
        clientId: normalizedClientId,
        clientSecret: encryptedSecret,
        clientSecretHint: secretHint,
        redirectUri: normalizedRedirectUri,
        scopes: normalizedScopes,
        isActive: dto.isActive ?? existing?.isActive ?? true,
      },
    });

    // Seed the cache directly with the saved row so the getOrganizationConfig
    // call below HITs the cache instead of round-tripping to the DB again.
    await this.setCachedConfigRow(organizationId, saved);

    return this.getOrganizationConfig(organizationId, actorUserId);
  }

  /* ------------------------------------------------------------------------ */
  /* Tenant config resolution (cache-aware — hot path)                        */
  /* ------------------------------------------------------------------------ */

  async resolveTenantConfig(
    organizationId?: string,
    issuerOverride?: string,
  ): Promise<ResolvedOktaTenantConfig> {
    let dbConfig: OktaIntegrationConfig | null = null;

    if (organizationId) {
      // Guard: keep direct so a deleted org is respected even with cache.
      await this.ensureOrganizationExists(organizationId);
      dbConfig = await this.getCachedConfigRow(organizationId);

      if (dbConfig && !dbConfig.isActive) {
        throw new BadRequestException(
          'Okta integration is disabled for this organization.',
        );
      }
    }

    const issuer = (
      issuerOverride?.trim() ||
      dbConfig?.issuer?.trim() ||
      this.config.get<string>('OKTA_ISSUER')?.trim() ||
      ''
    ).replace(/\/+$/, '');

    if (!issuer) {
      throw new BadRequestException(
        'Okta issuer is not configured for this organization or environment.',
      );
    }

    const clientId =
      dbConfig?.clientId?.trim() ||
      this.config.get<string>('OKTA_CLIENT_ID')?.trim() ||
      '';

    if (!clientId) {
      throw new BadRequestException(
        'Okta clientId is not configured for this organization or environment.',
      );
    }

    let clientSecret = '';
    if (dbConfig?.clientSecret) {
      clientSecret = this.decryptSecret(dbConfig.clientSecret);
    } else {
      clientSecret = this.config.get<string>('OKTA_CLIENT_SECRET')?.trim() || '';
    }

    if (!clientSecret) {
      throw new BadRequestException(
        'Okta clientSecret is not configured for this organization or environment.',
      );
    }

    const redirectUri =
      dbConfig?.redirectUri?.trim() ||
      this.config.get<string>('OKTA_REDIRECT_URI')?.trim() ||
      '';

    if (!redirectUri) {
      throw new BadRequestException(
        'Okta redirectUri is not configured for this organization or environment.',
      );
    }

    return {
      organizationId: organizationId ?? null,
      source: dbConfig ? 'database' : 'environment',
      issuer,
      clientId,
      clientSecret,
      redirectUri,
      scopes: this.parseScopes(dbConfig?.scopes),
      clientSecretHint: dbConfig?.clientSecretHint ?? null,
      isActive: dbConfig?.isActive ?? true,
    };
  }

  /* ------------------------------------------------------------------------ */
  /* ID token / state helpers (unchanged)                                     */
  /* ------------------------------------------------------------------------ */

  private decodeJwtPayload(jwtToken: string): OktaIdTokenClaims {
    const parts = jwtToken.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Invalid Okta ID token format.');
    }

    try {
      const json = Buffer.from(parts[1], 'base64url').toString('utf8');
      return JSON.parse(json) as OktaIdTokenClaims;
    } catch {
      throw new UnauthorizedException('Unable to decode Okta ID token claims.');
    }
  }

  async createAuthorizationUrl(
    mode: OktaOAuthMode,
    userId?: string,
    organizationId?: string,
    issuerOverride?: string,
  ): Promise<{ authorizationUrl: string; organizationId: string | null }> {
    if (mode === 'link' && !userId) {
      throw new UnauthorizedException(
        'An authenticated user is required to link an Okta account.',
      );
    }

    const tenantCfg = await this.resolveTenantConfig(
      organizationId,
      issuerOverride,
    );

    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const nonce = randomBytes(32).toString('base64url');

    const statePayload: OktaOAuthState = {
      purpose: 'okta-oauth',
      mode,
      organizationId: tenantCfg.organizationId ?? undefined,
      userId,
      issuer: tenantCfg.issuer,
      clientId: tenantCfg.clientId,
      clientSecret: tenantCfg.clientSecret,
      redirectUri: tenantCfg.redirectUri,
      scopes: tenantCfg.scopes,
      nonce,
      codeVerifier,
      expiresAt: Date.now() + 5 * 60 * 1000,
    };

    const state = this.signState(statePayload);
    const url = new URL(`${tenantCfg.issuer}/v1/authorize`);
    url.searchParams.set('client_id', tenantCfg.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', tenantCfg.scopes.join(' '));
    url.searchParams.set('redirect_uri', tenantCfg.redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return {
      authorizationUrl: url.toString(),
      organizationId: tenantCfg.organizationId,
    };
  }

  async handleCallback(
    code?: string,
    state?: string,
    oauthError?: string,
    oauthErrorDescription?: string,
  ): Promise<Record<string, unknown>> {
    if (oauthError) {
      throw new UnauthorizedException(
        oauthErrorDescription || `Okta authentication failed: ${oauthError}`,
      );
    }

    if (!code || !state) {
      throw new BadRequestException(
        'Okta authorization code and state are required.',
      );
    }

    const statePayload = this.verifyState(state);

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: statePayload.clientId,
      client_secret: statePayload.clientSecret,
      redirect_uri: statePayload.redirectUri,
      code,
      code_verifier: statePayload.codeVerifier,
    });

    const tokenResponse = await fetch(`${statePayload.issuer}/v1/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: params.toString(),
    });

    if (!tokenResponse.ok) {
      throw new UnauthorizedException(
        'Okta authorization code could not be exchanged for tokens.',
      );
    }

    const tokens = (await tokenResponse.json()) as OktaTokenResponse;
    if (!tokens.id_token) {
      throw new UnauthorizedException('Okta did not return an ID token.');
    }

    const claims = this.decodeJwtPayload(tokens.id_token);

    if (!claims.sub || !claims.nonce || claims.nonce !== statePayload.nonce) {
      throw new UnauthorizedException('Okta identity claim validation failed.');
    }

    if (claims.iss && claims.iss.replace(/\/+$/, '') !== statePayload.issuer) {
      throw new UnauthorizedException('Okta token issuer mismatch.');
    }

    let email = claims.email ?? claims.preferred_username ?? null;
    let displayName = claims.name ?? null;

    if ((!email || !displayName) && tokens.access_token) {
      const userInfo = await this.fetchUserInfo(
        statePayload.issuer,
        tokens.access_token,
      );
      email = email ?? userInfo?.email ?? userInfo?.preferred_username ?? null;
      displayName = displayName ?? userInfo?.name ?? null;
    }

    const effectiveIssuer = (claims.iss ?? statePayload.issuer).replace(
      /\/+$/,
      '',
    );
    const oktaSubjectId = claims.sub;

    if (statePayload.mode === 'link') {
      return this.linkOktaIdentity({
        userId: statePayload.userId!,
        organizationId: statePayload.organizationId ?? null,
        issuer: effectiveIssuer,
        oktaSubjectId,
        email,
        displayName,
      });
    }

    return this.loginWithOkta({
      organizationId: statePayload.organizationId ?? null,
      issuer: effectiveIssuer,
      oktaSubjectId,
      email,
    });
  }

  private async fetchUserInfo(
    issuer: string,
    accessToken: string,
  ): Promise<OktaUserInfoResponse | null> {
    try {
      const res = await fetch(`${issuer}/v1/userinfo`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        return null;
      }
      return (await res.json()) as OktaUserInfoResponse;
    } catch {
      return null;
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Auth-critical DB operations (unchanged — always direct)                  */
  /* ------------------------------------------------------------------------ */

  private async loginWithOkta(input: {
    organizationId: string | null;
    issuer: string;
    oktaSubjectId: string;
    email: string | null;
  }): Promise<Record<string, unknown>> {
    const identity = await this.prisma.oktaIdentity.findUnique({
      where: {
        issuer_oktaSubjectId: {
          issuer: input.issuer,
          oktaSubjectId: input.oktaSubjectId,
        },
      },
      include: {
        user: {
          include: {
            memberships: true,
          },
        },
      },
    });

    if (!identity) {
      throw new UnauthorizedException(
        'This Okta account is not linked to an application user. Sign in using your existing account and link Okta from your account settings.',
      );
    }

    const memberships: Array<{ organizationId: string }> = Array.isArray(
      identity.user.memberships,
    )
      ? identity.user.memberships
      : [];

    if (input.organizationId) {
      const isMember = memberships.some(
        (m: { organizationId: string }) =>
          m.organizationId === input.organizationId,
      );
      if (!isMember) {
        throw new ForbiddenException(
          'This user is not a member of the requested organization.',
        );
      }
    }

    const accessToken = await this.jwt.signAsync({
      sub: identity.user.id,
      email: identity.user.email,
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      organizationId: input.organizationId,
      user: {
        id: identity.user.id,
        email: identity.user.email,
        name: identity.user.name,
      },
    };
  }

  private async linkOktaIdentity(input: {
    userId: string;
    organizationId: string | null;
    issuer: string;
    oktaSubjectId: string;
    email: string | null;
    displayName: string | null;
  }): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
      include: { memberships: true },
    });

    if (!user) {
      throw new UnauthorizedException('The application user no longer exists.');
    }

    const memberships: Array<{ organizationId: string }> = Array.isArray(
      user.memberships,
    )
      ? user.memberships
      : [];

    if (input.organizationId) {
      const isMember = memberships.some(
        (m: { organizationId: string }) =>
          m.organizationId === input.organizationId,
      );
      if (!isMember) {
        throw new ForbiddenException(
          'You must belong to this organization to link an Okta identity for it.',
        );
      }
    }

    const existingIdentity = await this.prisma.oktaIdentity.findUnique({
      where: {
        issuer_oktaSubjectId: {
          issuer: input.issuer,
          oktaSubjectId: input.oktaSubjectId,
        },
      },
    });

    if (existingIdentity && existingIdentity.userId !== input.userId) {
      throw new ConflictException(
        'This Okta account is already linked to another application user.',
      );
    }

    await this.prisma.oktaIdentity.upsert({
      where: {
        issuer_oktaSubjectId: {
          issuer: input.issuer,
          oktaSubjectId: input.oktaSubjectId,
        },
      },
      create: {
        userId: input.userId,
        issuer: input.issuer,
        oktaSubjectId: input.oktaSubjectId,
        email: input.email,
        displayName: input.displayName,
      },
      update: {
        email: input.email,
        displayName: input.displayName,
      },
    });

    return {
      linked: true,
      organizationId: input.organizationId,
      message: 'Okta account successfully linked.',
    };
  }

  /* ------------------------------------------------------------------------ */
  /* State signing / verification (unchanged — pure crypto)                   */
  /* ------------------------------------------------------------------------ */

  private signState(payload: OktaOAuthState): string {
    const secret = this.getStateSecret();
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
      'base64url',
    );
    const signature = createHmac('sha256', secret)
      .update(encodedPayload)
      .digest('base64url');

    return `${encodedPayload}.${signature}`;
  }

  private verifyState(state: string): OktaOAuthState {
    try {
      const secret = this.getStateSecret();
      const parts = state.split('.');
      if (parts.length !== 2) {
        throw new Error('Invalid state format.');
      }

      const [encodedPayload, suppliedSignature] = parts;
      const expectedSignature = createHmac('sha256', secret)
        .update(encodedPayload)
        .digest('base64url');

      const supplied = Buffer.from(suppliedSignature);
      const expected = Buffer.from(expectedSignature);

      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      ) {
        throw new Error('Invalid state signature.');
      }

      const payload = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as OktaOAuthState;

      if (
        payload.purpose !== 'okta-oauth' ||
        !['login', 'link'].includes(payload.mode) ||
        !payload.nonce ||
        !payload.codeVerifier ||
        !payload.issuer ||
        !payload.clientId ||
        !payload.clientSecret ||
        !payload.redirectUri ||
        !Array.isArray(payload.scopes) ||
        !Number.isFinite(payload.expiresAt) ||
        payload.expiresAt < Date.now()
      ) {
        throw new Error('Expired or invalid OAuth state.');
      }

      if (payload.mode === 'link' && !payload.userId) {
        throw new Error('Missing user identity.');
      }

      return payload;
    } catch {
      throw new UnauthorizedException(
        'Okta OAuth state is invalid or expired. Please restart authentication.',
      );
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */