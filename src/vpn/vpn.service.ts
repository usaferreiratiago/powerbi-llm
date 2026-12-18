import { CACHE_MANAGER } from '@nestjs/cache-manager';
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
import type { Cache } from 'cache-manager';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import * as net from 'node:net';
import { isIP } from 'node:net';
import { PrismaService } from '../prisma/prisma.service';
import {
  TestVpnConnectionDto,
  UpsertVpnConfigDto,
  VpnSessionCheckDto,
} from './dto/vpn.dto';

export const SUPPORTED_VPN_PROVIDERS = [
  'FORTICLIENT_ZTNA',
  'FORTINET_EMS',
  'CISCO_ANYCONNECT',
  'GLOBALPROTECT',
  'ZSCALER_ZPA',
  'TAILSCALE',
  'WIREGUARD',
  'OPENVPN',
  'CUSTOM',
] as const;

export type SupportedVpnProvider = (typeof SUPPORTED_VPN_PROVIDERS)[number];

export interface VpnConfigView {
  organizationId: string;
  configured: boolean;
  source: 'database' | 'environment';
  provider: string;
  displayName: string | null;
  gatewayHost: string | null;
  gatewayPort: number;
  ztnaTelemetryUrl: string | null;
  profileName: string | null;
  realm: string | null;
  authMethod: string;
  clientId: string | null;
  hasClientSecret: boolean;
  clientSecretHint: string | null;
  hasApiToken: boolean;
  apiTokenHint: string | null;
  allowedCidrs: string[];
  requireZtnaPosture: boolean;
  healthCheckPath: string | null;
  isActive: boolean;
  lastTestedAt: Date | null;
  lastTestStatus: string | null;
  lastTestLatencyMs: number | null;
  updatedAt: Date | null;
}

const DEFAULT_VPN_CONFIG_TTL_MS = 60_000;
const DEFAULT_VPN_MEMBERSHIP_TTL_MS = 30_000;
const DEFAULT_VPN_TOKEN_TTL_MS = 30_000;

@Injectable()
export class VpnService {
  private readonly logger = new Logger(VpnService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  private parseTtlMs(raw: unknown, fallback: number): number {
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }

  private getConfigCacheTtlMs(): number {
    return this.parseTtlMs(
      this.config.get('VPN_CACHE_TTL_MS') ?? this.config.get('CACHE_TTL_MS'),
      DEFAULT_VPN_CONFIG_TTL_MS,
    );
  }

  private getMembershipCacheTtlMs(): number {
    return this.parseTtlMs(
      this.config.get('VPN_MEMBERSHIP_CACHE_TTL_MS'),
      DEFAULT_VPN_MEMBERSHIP_TTL_MS,
    );
  }

  private getApiTokenCacheTtlMs(): number {
    return this.parseTtlMs(
      this.config.get('VPN_TOKEN_CACHE_TTL_MS'),
      DEFAULT_VPN_TOKEN_TTL_MS,
    );
  }

  private configCacheKey(organizationId: string): string {
    return `vpn:config:${organizationId}`;
  }

  private membershipCacheKey(organizationId: string, userId: string): string {
    return `vpn:membership:${organizationId}:${userId}`;
  }

  private apiTokenCacheKey(organizationId: string): string {
    return `vpn:api-token:${organizationId}`;
  }

  private async cacheGet<T>(key: string): Promise<T | undefined> {
    try {
      const value = await this.cacheManager.get<T>(key);
      return value === null ? undefined : value;
    } catch (error) {
      this.logger.warn(`Cache read failed for key "${key}": ${String(error)}`);
      return undefined;
    }
  }

  private async cacheSet<T>(
    key: string,
    value: T,
    ttlMs: number,
  ): Promise<void> {
    try {
      await this.cacheManager.set(key, value, ttlMs);
    } catch (error) {
      this.logger.warn(`Cache write failed for key "${key}": ${String(error)}`);
    }
  }

  private async cacheDel(key: string): Promise<void> {
    try {
      await this.cacheManager.del(key);
    } catch (error) {
      this.logger.warn(`Cache delete failed for key "${key}": ${String(error)}`);
    }
  }

  private async invalidateOrgCaches(organizationId: string): Promise<void> {
    await Promise.all([
      this.cacheDel(this.configCacheKey(organizationId)),
      this.cacheDel(this.apiTokenCacheKey(organizationId)),
    ]);
  }

  private getEncryptionKey(): Buffer {
    const rawKey =
      this.config.get<string>('OAUTH_TOKEN_ENCRYPTION_KEY')?.trim() ||
      this.config.get<string>('OAUTH_STATE_SECRET')?.trim() ||
      this.config.get<string>('JWT_SECRET')?.trim();

    if (!rawKey) {
      throw new BadRequestException(
        'An encryption key or JWT_SECRET must be configured for VPN secrets.',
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
      throw new BadRequestException('Encrypted VPN secret format is invalid.');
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

  private normalizeProvider(raw?: string | null): string {
    const normalized = (raw ?? 'FORTICLIENT_ZTNA')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]+/g, '_');
    return normalized || 'FORTICLIENT_ZTNA';
  }

  private parseCidrs(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }

  private ipv4ToNumber(ip: string): number | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    let acc = 0;
    for (const part of parts) {
      if (!/^\d+$/.test(part)) return null;
      const num = Number(part);
      if (num < 0 || num > 255) return null;
      acc = (acc << 8) + num;
    }
    return acc >>> 0;
  }

  private isIpInCidr(ip: string, cidr: string): boolean {
    const cleanIp = ip.replace(/^::ffff:/i, '').trim();
    const cleanCidr = cidr.trim();

    if (!cleanCidr.includes('/')) {
      return cleanIp === cleanCidr;
    }

    const [rangeIp, prefixStr] = cleanCidr.split('/');
    const prefix = Number(prefixStr);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
      return false;
    }

    if (isIP(cleanIp) !== 4 || isIP(rangeIp) !== 4) {
      return false;
    }

    const ipNum = this.ipv4ToNumber(cleanIp);
    const rangeNum = this.ipv4ToNumber(rangeIp);
    if (ipNum === null || rangeNum === null) {
      return false;
    }

    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (ipNum & mask) === (rangeNum & mask);
  }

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
    if (!userId) {
      throw new UnauthorizedException('Authentication is required.');
    }

    const cacheKey = this.membershipCacheKey(organizationId, userId);
    const cachedRole = await this.cacheGet<string>(cacheKey);
    if (cachedRole) {
      return cachedRole;
    }

    await this.ensureOrganizationExists(organizationId);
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

    await this.cacheSet(
      cacheKey,
      membership.role,
      this.getMembershipCacheTtlMs(),
    );
    return membership.role;
  }

  private async assertOrgAdminOrOwner(
    organizationId: string,
    userId?: string,
  ): Promise<void> {
    const role = await this.assertOrgMember(organizationId, userId);
    if (!['OWNER', 'ADMIN'].includes(role)) {
      throw new ForbiddenException(
        'Only organization owners or admins can modify VPN settings.',
      );
    }
  }

  async getConfig(
    organizationId: string,
    actorUserId?: string,
  ): Promise<VpnConfigView> {
    await this.assertOrgMember(organizationId, actorUserId);

    const cacheKey = this.configCacheKey(organizationId);
    const cached = await this.cacheGet<VpnConfigView>(cacheKey);
    if (cached) {
      return cached;
    }

    const dbConfig = await this.prisma.vpnIntegrationConfig.findUnique({
      where: { organizationId },
    });

    const envProvider = this.normalizeProvider(
      this.config.get<string>('VPN_PROVIDER'),
    );
    const envHost = this.config.get<string>('VPN_GATEWAY_HOST')?.trim() || null;
    const envPortRaw = Number(
      this.config.get<string>('VPN_GATEWAY_PORT') ?? 443,
    );
    const envPort =
      Number.isFinite(envPortRaw) && envPortRaw > 0 ? envPortRaw : 443;
    const envZtnaUrl =
      this.config.get<string>('VPN_ZTNA_TELEMETRY_URL')?.trim() || null;
    const envProfile =
      this.config.get<string>('VPN_PROFILE_NAME')?.trim() || null;
    const envRealm = this.config.get<string>('VPN_REALM')?.trim() || null;
    const envAuthMethod =
      this.config.get<string>('VPN_AUTH_METHOD')?.trim() || 'SAML_SSO';
    const envClientId =
      this.config.get<string>('VPN_CLIENT_ID')?.trim() || null;
    const envCidrs = this.parseCidrs(
      (this.config.get<string>('VPN_ALLOWED_CIDRS') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const envRequireZtna =
      (this.config.get<string>('VPN_REQUIRE_ZTNA_POSTURE') ?? 'false')
        .trim()
        .toLowerCase() === 'true';

    const allowedCidrs = dbConfig
      ? this.parseCidrs(dbConfig.allowedCidrs)
      : envCidrs;

    const gatewayHost = dbConfig?.gatewayHost ?? envHost;
    const clientId = dbConfig?.clientId ?? envClientId;

    const view: VpnConfigView = {
      organizationId,
      configured: Boolean(
        gatewayHost || clientId || dbConfig?.ztnaTelemetryUrl,
      ),
      source: dbConfig ? 'database' : 'environment',
      provider: dbConfig?.provider ?? envProvider,
      displayName: dbConfig?.displayName ?? null,
      gatewayHost,
      gatewayPort: dbConfig?.gatewayPort ?? envPort,
      ztnaTelemetryUrl: dbConfig?.ztnaTelemetryUrl ?? envZtnaUrl,
      profileName: dbConfig?.profileName ?? envProfile,
      realm: dbConfig?.realm ?? envRealm,
      authMethod: dbConfig?.authMethod ?? envAuthMethod,
      clientId,
      hasClientSecret: Boolean(
        dbConfig?.clientSecret || this.config.get<string>('VPN_CLIENT_SECRET'),
      ),
      clientSecretHint: dbConfig?.clientSecretHint ?? null,
      hasApiToken: Boolean(
        dbConfig?.apiToken || this.config.get<string>('VPN_API_TOKEN'),
      ),
      apiTokenHint: dbConfig?.apiTokenHint ?? null,
      allowedCidrs,
      requireZtnaPosture: dbConfig?.requireZtnaPosture ?? envRequireZtna,
      healthCheckPath: dbConfig?.healthCheckPath ?? null,
      isActive: dbConfig?.isActive ?? true,
      lastTestedAt: dbConfig?.lastTestedAt ?? null,
      lastTestStatus: dbConfig?.lastTestStatus ?? null,
      lastTestLatencyMs: dbConfig?.lastTestLatencyMs ?? null,
      updatedAt: dbConfig?.updatedAt ?? null,
    };

    await this.cacheSet(cacheKey, view, this.getConfigCacheTtlMs());
    return view;
  }

  async upsertConfig(
    organizationId: string,
    dto: UpsertVpnConfigDto,
    actorUserId?: string,
  ): Promise<VpnConfigView> {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);

    const existing = await this.prisma.vpnIntegrationConfig.findUnique({
      where: { organizationId },
    });

    const provider =
      dto.provider !== undefined
        ? this.normalizeProvider(dto.provider)
        : (existing?.provider ?? 'FORTICLIENT_ZTNA');

    const displayName =
      dto.displayName !== undefined
        ? dto.displayName.trim() || null
        : (existing?.displayName ?? null);

    const gatewayHost =
      dto.gatewayHost !== undefined
        ? dto.gatewayHost.trim() || null
        : (existing?.gatewayHost ?? null);

    const gatewayPort =
      dto.gatewayPort !== undefined
        ? dto.gatewayPort
        : (existing?.gatewayPort ?? 443);

    const ztnaTelemetryUrl =
      dto.ztnaTelemetryUrl !== undefined
        ? dto.ztnaTelemetryUrl.trim().replace(/\/+$/, '') || null
        : (existing?.ztnaTelemetryUrl ?? null);

    const profileName =
      dto.profileName !== undefined
        ? dto.profileName.trim() || null
        : (existing?.profileName ?? null);

    const realm =
      dto.realm !== undefined
        ? dto.realm.trim() || null
        : (existing?.realm ?? null);

    const authMethod =
      dto.authMethod !== undefined
        ? dto.authMethod.trim() || 'SAML_SSO'
        : (existing?.authMethod ?? 'SAML_SSO');

    const clientId =
      dto.clientId !== undefined
        ? dto.clientId.trim() || null
        : (existing?.clientId ?? null);

    let clientSecret = existing?.clientSecret ?? null;
    let clientSecretHint = existing?.clientSecretHint ?? null;
    if (dto.clientSecret !== undefined) {
      const trimmed = dto.clientSecret.trim();
      if (trimmed.length > 0) {
        clientSecret = this.encryptSecret(trimmed);
        clientSecretHint = this.makeSecretHint(trimmed);
      }
    }

    let apiToken = existing?.apiToken ?? null;
    let apiTokenHint = existing?.apiTokenHint ?? null;
    if (dto.apiToken !== undefined) {
      const trimmed = dto.apiToken.trim();
      if (trimmed.length > 0) {
        apiToken = this.encryptSecret(trimmed);
        apiTokenHint = this.makeSecretHint(trimmed);
      }
    }

    const allowedCidrs =
      dto.allowedCidrs !== undefined
        ? this.parseCidrs(dto.allowedCidrs)
        : this.parseCidrs(existing?.allowedCidrs);

    const requireZtnaPosture =
      dto.requireZtnaPosture !== undefined
        ? dto.requireZtnaPosture
        : (existing?.requireZtnaPosture ?? false);

    const healthCheckPath =
      dto.healthCheckPath !== undefined
        ? dto.healthCheckPath.trim() || null
        : (existing?.healthCheckPath ?? null);

    const isActive =
      dto.isActive !== undefined ? dto.isActive : (existing?.isActive ?? true);

    await this.prisma.vpnIntegrationConfig.upsert({
      where: { organizationId },
      create: {
        organizationId,
        provider,
        displayName,
        gatewayHost,
        gatewayPort,
        ztnaTelemetryUrl,
        profileName,
        realm,
        authMethod,
        clientId,
        clientSecret,
        clientSecretHint,
        apiToken,
        apiTokenHint,
        allowedCidrs,
        requireZtnaPosture,
        healthCheckPath,
        isActive,
      },
      update: {
        provider,
        displayName,
        gatewayHost,
        gatewayPort,
        ztnaTelemetryUrl,
        profileName,
        realm,
        authMethod,
        clientId,
        clientSecret,
        clientSecretHint,
        apiToken,
        apiTokenHint,
        allowedCidrs,
        requireZtnaPosture,
        healthCheckPath,
        isActive,
      },
    });

    await this.invalidateOrgCaches(organizationId);
    return this.getConfig(organizationId, actorUserId);
  }

  private async probeTcpPort(
    host: string,
    port: number,
    timeoutMs = 3000,
  ): Promise<{ reachable: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let settled = false;

      const finish = (reachable: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve({
          reachable,
          latencyMs: Date.now() - start,
          ...(error ? { error } : {}),
        });
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false, 'TCP connection timed out'));
      socket.once('error', (err) => finish(false, err.message));
      socket.connect(port, host);
    });
  }

  async getDecryptedApiToken(organizationId: string): Promise<string | null> {
    const cacheKey = this.apiTokenCacheKey(organizationId);
    const cached = await this.cacheGet<string | null>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const dbConfig = await this.prisma.vpnIntegrationConfig.findUnique({
      where: { organizationId },
      select: { apiToken: true },
    });

    const token = dbConfig?.apiToken
      ? this.decryptSecret(dbConfig.apiToken)
      : this.config.get<string>('VPN_API_TOKEN')?.trim() || null;

    await this.cacheSet(cacheKey, token, this.getApiTokenCacheTtlMs());
    return token;
  }

  async testConnection(
    organizationId: string,
    dto: TestVpnConnectionDto,
    actorUserId?: string,
  ) {
    await this.assertOrgAdminOrOwner(organizationId, actorUserId);
    const cfg = await this.getConfig(organizationId, actorUserId);

    const issues: string[] = [];
    if (!cfg.isActive) {
      issues.push('VPN integration is inactive for this organization.');
    }
    if (!cfg.gatewayHost) {
      issues.push('VPN gateway host is not configured.');
    }
    if (cfg.requireZtnaPosture && !dto.ztnaTag?.trim()) {
      issues.push(
        'Zero Trust Fabric Agent / posture tag is required by organization policy.',
      );
    }

    let cidrAllowed: boolean | null = null;
    if (dto.clientIp?.trim()) {
      const ip = dto.clientIp.trim();
      cidrAllowed =
        cfg.allowedCidrs.length === 0
          ? true
          : cfg.allowedCidrs.some((cidr) => this.isIpInCidr(ip, cidr));
      if (!cidrAllowed) {
        issues.push(`Client IP ${ip} is outside configured allowed CIDRs.`);
      }
    }

    let reachability: {
      reachable: boolean;
      latencyMs: number;
      error?: string;
    } | null = null;

    const shouldProbe = dto.probeReachability ?? true;
    if (shouldProbe && cfg.gatewayHost) {
      reachability = await this.probeTcpPort(cfg.gatewayHost, cfg.gatewayPort);
      if (!reachability.reachable) {
        issues.push(
          `Gateway ${cfg.gatewayHost}:${cfg.gatewayPort} unreachable (${reachability.error ?? 'error'}).`,
        );
      }
    }

    const healthy = issues.length === 0;
    const statusLabel = healthy ? 'HEALTHY' : 'DEGRADED';

    await this.prisma.vpnIntegrationConfig.updateMany({
      where: { organizationId },
      data: {
        lastTestedAt: new Date(),
        lastTestStatus: statusLabel,
        lastTestLatencyMs: reachability?.latencyMs ?? null,
      },
    });

    await this.cacheDel(this.configCacheKey(organizationId));

    return {
      organizationId,
      provider: cfg.provider,
      healthy,
      status: statusLabel,
      gateway: cfg.gatewayHost
        ? `${cfg.gatewayHost}:${cfg.gatewayPort}`
        : null,
      cidrAllowed,
      ztnaPostureVerified: cfg.requireZtnaPosture
        ? Boolean(dto.ztnaTag?.trim())
        : null,
      reachability,
      issues,
    };
  }

  async verifySessionAccess(
    organizationId: string,
    dto: VpnSessionCheckDto,
    actorUserId?: string,
  ) {
    await this.assertOrgMember(organizationId, actorUserId);
    const cfg = await this.getConfig(organizationId, actorUserId);

    const ip = dto.clientIp.trim();
    const inAllowedCidr =
      cfg.allowedCidrs.length === 0
        ? true
        : cfg.allowedCidrs.some((cidr) => this.isIpInCidr(ip, cidr));

    const ztnaCompliant =
      !cfg.requireZtnaPosture || Boolean(dto.ztnaTag?.trim());
    const allowed = cfg.isActive && inAllowedCidr && ztnaCompliant;

    return {
      organizationId,
      provider: cfg.provider,
      allowed,
      isActive: cfg.isActive,
      clientIp: ip,
      inAllowedCidr,
      ztnaCompliant,
      profileName: cfg.profileName,
    };
  }

  getSupportedProviders() {
    return {
      providers: SUPPORTED_VPN_PROVIDERS.map((code) => ({
        code,
        label:
          code === 'FORTICLIENT_ZTNA'
            ? 'FortiClient VPN & Zero Trust Fabric Agent'
            : code === 'FORTINET_EMS'
              ? 'Fortinet FortiClient EMS'
              : code === 'CISCO_ANYCONNECT'
                ? 'Cisco Secure Client / AnyConnect'
                : code === 'GLOBALPROTECT'
                  ? 'Palo Alto GlobalProtect'
                  : code === 'ZSCALER_ZPA'
                    ? 'Zscaler Private Access (ZPA)'
                    : code === 'TAILSCALE'
                      ? 'Tailscale Mesh VPN'
                      : code === 'WIREGUARD'
                        ? 'WireGuard'
                        : code === 'OPENVPN'
                          ? 'OpenVPN'
                          : 'Custom Enterprise VPN Gateway',
      })),
    };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */