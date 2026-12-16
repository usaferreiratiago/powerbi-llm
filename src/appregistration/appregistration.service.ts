import {
  BadRequestException,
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
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CLOUD_APP_PROVIDERS,
  CloudAppProvider,
  TestCloudAppRegistrationDto,
  UpsertCloudAppRegistrationDto,
} from './dto/appregistration.dto';

export interface CloudAppRegistrationView {
  id: string;
  organizationId: string;
  cloudProvider: CloudAppProvider;
  displayName: string;
  environment: string;
  azureTenantId: string | null;
  azureClientId: string | null;
  azureObjectId: string | null;
  azureRedirectUri: string | null;
  awsAccountId: string | null;
  awsRegion: string | null;
  awsRoleArn: string | null;
  awsExternalId: string | null;
  awsClientId: string | null;
  gcpProjectId: string | null;
  gcpClientId: string | null;
  gcpServiceAccountEmail: string | null;
  gcpRedirectUri: string | null;
  hasClientSecret: boolean;
  clientSecretHint: string | null;
  scopes: string[];
  metadata: Record<string, unknown> | null;
  isActive: boolean;
  lastValidatedAt: Date | null;
  lastTestStatus: string | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class AppRegistrationService {
  private readonly logger = new Logger(AppRegistrationService.name);
  private readonly listCacheTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    this.listCacheTtlMs = this.resolveListCacheTtl();
  }

  /* ------------------------------------------------------------------------ */
  /* Cache helpers                                                            */
  /* ------------------------------------------------------------------------ */

  private resolveListCacheTtl(): number {
    const raw = this.config.get<string>('APPREG_CACHE_TTL_MS');
    if (!raw) {
      return 5 * 60 * 1000; // 5 minutes default
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return 5 * 60 * 1000;
    }
    return parsed;
  }

  private listCacheKey(orgId: string): string {
    return `appreg:registrations:${orgId}`;
  }

  /**
   * Cache-aside read of all CloudAppRegistration rows for an organization,
   * transformed into view objects.
   *
   * The view layer strips the encrypted `clientSecret` column, so the cached
   * payload NEVER contains secret material — only `hasClientSecret` and
   * `clientSecretHint` (last 4 chars of the plaintext, computed at write time)
   * are exposed. This mirrors the AiService pattern where `encryptedKey` is
   * excluded from the serialized view.
   *
   * Falls back to the database on cache miss or cache backend failure; any
   * cache error is logged as a warning and swallowed so the DB read is not
   * blocked by a cache outage.
   */
  private async getCachedList(
    organizationId: string,
  ): Promise<CloudAppRegistrationView[]> {
    const key = this.listCacheKey(organizationId);

    try {
      const cached = await this.cache.get<CloudAppRegistrationView[]>(key);
      if (cached) {
        this.logger.debug(
          `Cache HIT ${key} (${cached.length} item${cached.length === 1 ? '' : 's'})`,
        );
        return cached;
      }
    } catch (err) {
      this.logger.warn(`Cache read failed for ${key}: ${String(err)}`);
    }

    this.logger.debug(`Cache MISS ${key} — loading from database`);

    const records = await this.prisma.cloudAppRegistration.findMany({
      where: { organizationId },
      orderBy: [{ cloudProvider: 'asc' }, { displayName: 'asc' }],
    });

    const views = records.map(
      (r: Parameters<AppRegistrationService['toView']>[0]) => this.toView(r),
    );

    try {
      await this.cache.set(key, views, this.listCacheTtlMs);
    } catch (err) {
      this.logger.warn(`Cache write failed for ${key}: ${String(err)}`);
    }

    return views;
  }

  /**
   * Drops the per-organization registration list cache. Called after every
   * mutation (upsert / delete / test status update) once the DB write has
   * committed. Errors are swallowed — the TTL provides eventual consistency
   * as a safety net.
   */
  private async invalidateListCache(organizationId: string): Promise<void> {
    const key = this.listCacheKey(organizationId);
    try {
      await this.cache.del(key);
      this.logger.debug(`Invalidated cache ${key}`);
    } catch (err) {
      this.logger.warn(
        `Cache invalidation failed for ${key}: ${String(err)} — TTL will expire it`,
      );
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Encryption                                                               */
  /* ------------------------------------------------------------------------ */

  private getEncryptionKey(): Buffer {
    const rawKey =
      this.config.get<string>('OAUTH_TOKEN_ENCRYPTION_KEY')?.trim() ||
      this.config.get<string>('OAUTH_STATE_SECRET')?.trim() ||
      this.config.get<string>('JWT_SECRET')?.trim();

    if (!rawKey) {
      throw new BadRequestException(
        'An encryption key or JWT_SECRET must be configured for app registration secrets.',
      );
    }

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
      throw new BadRequestException(
        'Encrypted app registration secret format is invalid.',
      );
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
  /* Field parsing                                                            */
  /* ------------------------------------------------------------------------ */

  private parseScopes(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }

  private parseMetadata(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    return raw as Record<string, unknown>;
  }

  private toPrismaJsonValue(
    value: Record<string, unknown> | null | undefined,
  ): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (value === null) {
      return Prisma.JsonNull;
    }
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  /* ------------------------------------------------------------------------ */
  /* Validation helpers                                                       */
  /* ------------------------------------------------------------------------ */

  private normalizeProvider(raw: string): CloudAppProvider {
    const upper = raw.trim().toUpperCase();
    if ((CLOUD_APP_PROVIDERS as readonly string[]).includes(upper)) {
      return upper as CloudAppProvider;
    }
    throw new BadRequestException(
      `Unsupported cloud provider "${raw}". Expected one of: ${CLOUD_APP_PROVIDERS.join(', ')}.`,
    );
  }

  private validateProviderFields(
    provider: CloudAppProvider,
    dto: UpsertCloudAppRegistrationDto,
    existing?: {
      azureTenantId: string | null;
      azureClientId: string | null;
      awsAccountId: string | null;
      awsRoleArn: string | null;
      awsClientId: string | null;
      gcpProjectId: string | null;
      gcpClientId: string | null;
      gcpServiceAccountEmail: string | null;
    } | null,
  ): void {
    if (provider === 'AZURE') {
      const tenantId =
        dto.azureTenantId?.trim() || existing?.azureTenantId || '';
      const clientId =
        dto.azureClientId?.trim() || existing?.azureClientId || '';
      if (!tenantId || !clientId) {
        throw new BadRequestException(
          'Azure app registrations require azureTenantId and azureClientId.',
        );
      }
    }

    if (provider === 'AWS') {
      const accountId = dto.awsAccountId?.trim() || existing?.awsAccountId || '';
      const roleArn = dto.awsRoleArn?.trim() || existing?.awsRoleArn || '';
      const clientId = dto.awsClientId?.trim() || existing?.awsClientId || '';
      if (!accountId && !roleArn && !clientId) {
        throw new BadRequestException(
          'AWS app registrations require at least one of awsAccountId, awsRoleArn, or awsClientId.',
        );
      }
    }

    if (provider === 'GCP') {
      const projectId =
        dto.gcpProjectId?.trim() || existing?.gcpProjectId || '';
      const clientId = dto.gcpClientId?.trim() || existing?.gcpClientId || '';
      const saEmail =
        dto.gcpServiceAccountEmail?.trim() ||
        existing?.gcpServiceAccountEmail ||
        '';
      if (!projectId && !clientId && !saEmail) {
        throw new BadRequestException(
          'GCP app registrations require at least one of gcpProjectId, gcpClientId, or gcpServiceAccountEmail.',
        );
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Authorization helpers                                                    */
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

  private async assertOrgMember(
    organizationId: string,
    userId?: string,
  ): Promise<string> {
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
    if (!membership) {
      throw new ForbiddenException(
        'You are not a member of this organization.',
      );
    }
    return membership.role;
  }

  private async assertOrgAdminOrOwner(
    organizationId: string,
    userId?: string,
  ): Promise<void> {
    const role = await this.assertOrgMember(organizationId, userId);
    if (!['OWNER', 'ADMIN'].includes(role)) {
      throw new ForbiddenException(
        'Only organization owners or admins can manage cloud app registrations.',
      );
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Serialization                                                            */
  /* ------------------------------------------------------------------------ */

  private toView(record: {
    id: string;
    organizationId: string;
    cloudProvider: string;
    displayName: string;
    environment: string;
    azureTenantId: string | null;
    azureClientId: string | null;
    azureObjectId: string | null;
    azureRedirectUri: string | null;
    awsAccountId: string | null;
    awsRegion: string | null;
    awsRoleArn: string | null;
    awsExternalId: string | null;
    awsClientId: string | null;
    gcpProjectId: string | null;
    gcpClientId: string | null;
    gcpServiceAccountEmail: string | null;
    gcpRedirectUri: string | null;
    clientSecret: string | null;
    clientSecretHint: string | null;
    scopes: unknown;
    metadata: unknown;
    isActive: boolean;
    lastValidatedAt: Date | null;
    lastTestStatus: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): CloudAppRegistrationView {
    return {
      id: record.id,
      organizationId: record.organizationId,
      cloudProvider: this.normalizeProvider(record.cloudProvider),
      displayName: record.displayName,
      environment: record.environment,
      azureTenantId: record.azureTenantId,
      azureClientId: record.azureClientId,
      azureObjectId: record.azureObjectId,
      azureRedirectUri: record.azureRedirectUri,
      awsAccountId: record.awsAccountId,
      awsRegion: record.awsRegion,
      awsRoleArn: record.awsRoleArn,
      awsExternalId: record.awsExternalId,
      awsClientId: record.awsClientId,
      gcpProjectId: record.gcpProjectId,
      gcpClientId: record.gcpClientId,
      gcpServiceAccountEmail: record.gcpServiceAccountEmail,
      gcpRedirectUri: record.gcpRedirectUri,
      hasClientSecret: Boolean(record.clientSecret),
      clientSecretHint: record.clientSecretHint,
      scopes: this.parseScopes(record.scopes),
      metadata: this.parseMetadata(record.metadata),
      isActive: record.isActive,
      lastValidatedAt: record.lastValidatedAt,
      lastTestStatus: record.lastTestStatus,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Public API                                                               */
  /* ------------------------------------------------------------------------ */

  async listRegistrations(
    organizationId: string,
    actorUserId?: string,
    providerFilter?: string,
  ): Promise<{ items: CloudAppRegistrationView[] }> {
    await this.assertOrgMember(organizationId, actorUserId);

    const normalizedProvider = providerFilter
      ? this.normalizeProvider(providerFilter)
      : undefined;

    // Cached — the full list per org is small and rarely changes.
    const all = await this.getCachedList(organizationId);

    const items = normalizedProvider
      ? all.filter((r) => r.cloudProvider === normalizedProvider)
      : all;

    return { items };
  }

  async getRegistration(
    organizationId: string,
    registrationId: string,
    actorUserId?: string,
  ): Promise<CloudAppRegistrationView> {
    await this.assertOrgMember(organizationId, actorUserId);

    // Derive from the cached list — no extra DB round-trip. If the record was
    // added via upsert, the list cache was invalidated; if it was deleted, it
    // is no longer in the list and we correctly throw NotFoundException.
    const all = await this.getCachedList(organizationId);
    const found = all.find((r) => r.id === registrationId);

    if (!found) {
      throw new NotFoundException(
        `App registration ${registrationId} not found in organization ${organizationId}.`,
      );
    }

    return found;
  }

  async getDecryptedSecret(
    organizationId: string,
    registrationId: string,
    actorUserId?: string,
  ): Promise<string | null> {
    // Secrets are never cached — this method always reads directly from the
    // database to minimize the exposure window. Admin-only by design.
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);

    const record = await this.prisma.cloudAppRegistration.findFirst({
      where: {
        id: registrationId,
        organizationId,
      },
      select: { clientSecret: true },
    });

    if (!record) {
      throw new NotFoundException(
        `App registration ${registrationId} not found in organization ${organizationId}.`,
      );
    }

    return record.clientSecret ? this.decryptSecret(record.clientSecret) : null;
  }

  async upsertRegistration(
    organizationId: string,
    dto: UpsertCloudAppRegistrationDto,
    actorUserId?: string,
  ): Promise<CloudAppRegistrationView> {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);

    const provider = this.normalizeProvider(dto.cloudProvider);
    const displayName = dto.displayName.trim();
    if (!displayName) {
      throw new BadRequestException('displayName is required.');
    }

    const existing = await this.prisma.cloudAppRegistration.findUnique({
      where: {
        organizationId_cloudProvider_displayName: {
          organizationId,
          cloudProvider: provider,
          displayName,
        },
      },
    });

    this.validateProviderFields(provider, dto, existing);

    let encryptedSecret = existing?.clientSecret ?? null;
    let secretHint = existing?.clientSecretHint ?? null;
    if (dto.clientSecret !== undefined) {
      const trimmed = dto.clientSecret.trim();
      if (trimmed.length > 0) {
        encryptedSecret = this.encryptSecret(trimmed);
        secretHint = this.makeSecretHint(trimmed);
      }
    }

    const scopes =
      dto.scopes !== undefined
        ? this.parseScopes(dto.scopes)
        : this.parseScopes(existing?.scopes);

    const metadata =
      dto.metadata !== undefined
        ? dto.metadata
        : this.parseMetadata(existing?.metadata);

    const prismaMetadata = this.toPrismaJsonValue(metadata);

    const saved = await this.prisma.cloudAppRegistration.upsert({
      where: {
        organizationId_cloudProvider_displayName: {
          organizationId,
          cloudProvider: provider,
          displayName,
        },
      },
      create: {
        organizationId,
        cloudProvider: provider,
        displayName,
        environment: dto.environment?.trim() || 'PRODUCTION',
        azureTenantId: dto.azureTenantId?.trim() || null,
        azureClientId: dto.azureClientId?.trim() || null,
        azureObjectId: dto.azureObjectId?.trim() || null,
        azureRedirectUri: dto.azureRedirectUri?.trim() || null,
        awsAccountId: dto.awsAccountId?.trim() || null,
        awsRegion: dto.awsRegion?.trim() || null,
        awsRoleArn: dto.awsRoleArn?.trim() || null,
        awsExternalId: dto.awsExternalId?.trim() || null,
        awsClientId: dto.awsClientId?.trim() || null,
        gcpProjectId: dto.gcpProjectId?.trim() || null,
        gcpClientId: dto.gcpClientId?.trim() || null,
        gcpServiceAccountEmail: dto.gcpServiceAccountEmail?.trim() || null,
        gcpRedirectUri: dto.gcpRedirectUri?.trim() || null,
        clientSecret: encryptedSecret,
        clientSecretHint: secretHint,
        scopes,
        ...(prismaMetadata !== undefined ? { metadata: prismaMetadata } : {}),
        isActive: dto.isActive ?? true,
      },
      update: {
        environment:
          dto.environment !== undefined
            ? dto.environment.trim() || 'PRODUCTION'
            : (existing?.environment ?? 'PRODUCTION'),
        azureTenantId:
          dto.azureTenantId !== undefined
            ? dto.azureTenantId.trim() || null
            : (existing?.azureTenantId ?? null),
        azureClientId:
          dto.azureClientId !== undefined
            ? dto.azureClientId.trim() || null
            : (existing?.azureClientId ?? null),
        azureObjectId:
          dto.azureObjectId !== undefined
            ? dto.azureObjectId.trim() || null
            : (existing?.azureObjectId ?? null),
        azureRedirectUri:
          dto.azureRedirectUri !== undefined
            ? dto.azureRedirectUri.trim() || null
            : (existing?.azureRedirectUri ?? null),
        awsAccountId:
          dto.awsAccountId !== undefined
            ? dto.awsAccountId.trim() || null
            : (existing?.awsAccountId ?? null),
        awsRegion:
          dto.awsRegion !== undefined
            ? dto.awsRegion.trim() || null
            : (existing?.awsRegion ?? null),
        awsRoleArn:
          dto.awsRoleArn !== undefined
            ? dto.awsRoleArn.trim() || null
            : (existing?.awsRoleArn ?? null),
        awsExternalId:
          dto.awsExternalId !== undefined
            ? dto.awsExternalId.trim() || null
            : (existing?.awsExternalId ?? null),
        awsClientId:
          dto.awsClientId !== undefined
            ? dto.awsClientId.trim() || null
            : (existing?.awsClientId ?? null),
        gcpProjectId:
          dto.gcpProjectId !== undefined
            ? dto.gcpProjectId.trim() || null
            : (existing?.gcpProjectId ?? null),
        gcpClientId:
          dto.gcpClientId !== undefined
            ? dto.gcpClientId.trim() || null
            : (existing?.gcpClientId ?? null),
        gcpServiceAccountEmail:
          dto.gcpServiceAccountEmail !== undefined
            ? dto.gcpServiceAccountEmail.trim() || null
            : (existing?.gcpServiceAccountEmail ?? null),
        gcpRedirectUri:
          dto.gcpRedirectUri !== undefined
            ? dto.gcpRedirectUri.trim() || null
            : (existing?.gcpRedirectUri ?? null),
        clientSecret: encryptedSecret,
        clientSecretHint: secretHint,
        scopes,
        ...(prismaMetadata !== undefined ? { metadata: prismaMetadata } : {}),
        isActive:
          dto.isActive !== undefined ? dto.isActive : (existing?.isActive ?? true),
      },
    });

    await this.invalidateListCache(organizationId);

    return this.toView(saved);
  }

  async deleteRegistration(
    organizationId: string,
    registrationId: string,
    actorUserId?: string,
  ): Promise<{ deleted: true; id: string }> {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);

    const existing = await this.prisma.cloudAppRegistration.findFirst({
      where: {
        id: registrationId,
        organizationId,
      },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException(
        `App registration ${registrationId} not found in organization ${organizationId}.`,
      );
    }

    await this.prisma.cloudAppRegistration.delete({
      where: { id: registrationId },
    });

    await this.invalidateListCache(organizationId);

    return { deleted: true, id: registrationId };
  }

  async testRegistration(
    organizationId: string,
    registrationId: string,
    dto: TestCloudAppRegistrationDto,
    actorUserId?: string,
  ) {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);
    const view = await this.getRegistration(
      organizationId,
      registrationId,
      actorUserId,
    );

    const issues: string[] = [];
    if (!view.isActive) {
      issues.push('App registration is inactive.');
    }

    if (view.cloudProvider === 'AZURE') {
      if (!view.azureTenantId) issues.push('Missing Azure Tenant ID.');
      if (!view.azureClientId) issues.push('Missing Azure Client ID.');
    } else if (view.cloudProvider === 'AWS') {
      if (!view.awsAccountId && !view.awsRoleArn && !view.awsClientId) {
        issues.push('Missing AWS Account ID, Role ARN, or Client ID.');
      }
    } else if (view.cloudProvider === 'GCP') {
      if (
        !view.gcpProjectId &&
        !view.gcpClientId &&
        !view.gcpServiceAccountEmail
      ) {
        issues.push(
          'Missing GCP Project ID, OAuth Client ID, or Service Account email.',
        );
      }
    }

    let discoveryReachable: boolean | null = null;
    if (dto.probeDiscovery && issues.length === 0) {
      let discoveryUrl: string | null = null;
      if (view.cloudProvider === 'AZURE' && view.azureTenantId) {
        discoveryUrl = `https://login.microsoftonline.com/${encodeURIComponent(view.azureTenantId)}/v2.0/.well-known/openid-configuration`;
      } else if (view.cloudProvider === 'GCP') {
        discoveryUrl =
          'https://accounts.google.com/.well-known/openid-configuration';
      }

      if (discoveryUrl) {
        try {
          const res = await fetch(discoveryUrl, { method: 'GET' });
          discoveryReachable = res.ok;
          if (!res.ok) {
            issues.push(
              `OIDC discovery endpoint returned HTTP ${res.status}.`,
            );
          }
        } catch (err) {
          discoveryReachable = false;
          issues.push(
            `OIDC discovery probe failed: ${err instanceof Error ? err.message : 'network error'}.`,
          );
        }
      }
    }

    const healthy = issues.length === 0;
    const statusLabel = healthy ? 'VALID' : 'INVALID';

    await this.prisma.cloudAppRegistration.update({
      where: { id: registrationId },
      data: {
        lastValidatedAt: new Date(),
        lastTestStatus: statusLabel,
      },
    });

    // The list cache now carries stale lastValidatedAt/lastTestStatus values;
    // drop it so the next list/get returns the freshly persisted status.
    await this.invalidateListCache(organizationId);

    return {
      id: view.id,
      organizationId,
      cloudProvider: view.cloudProvider,
      displayName: view.displayName,
      healthy,
      status: statusLabel,
      discoveryReachable,
      issues,
    };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */