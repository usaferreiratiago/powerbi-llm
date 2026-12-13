import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { VpnController } from '../src/vpn/vpn.controller';
import { VpnService } from '../src/vpn/vpn.service';

const TEST_JWT_SECRET = 'test-vpn-jwt-secret-key-for-e2e-testing';
const TEST_ENCRYPTION_KEY = 'test-vpn-encryption-key-for-aes-256-gcm';
const TEST_ORG_ID = 'org-acme-01';
const TEST_ADMIN_USER_ID = 'user-admin-01';
const TEST_VIEWER_USER_ID = 'user-viewer-02';
const TEST_OUTSIDER_USER_ID = 'user-outsider-03';

interface StoredMembership {
  userId: string;
  organizationId: string;
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';
}

interface StoredVpnConfig {
  id: string;
  organizationId: string;
  provider: string;
  displayName: string | null;
  gatewayHost: string | null;
  gatewayPort: number | null;
  ztnaTelemetryUrl: string | null;
  profileName: string | null;
  realm: string | null;
  authMethod: string;
  clientId: string | null;
  clientSecret: string | null;
  clientSecretHint: string | null;
  apiToken: string | null;
  apiTokenHint: string | null;
  allowedCidrs: unknown;
  requireZtnaPosture: boolean;
  healthCheckPath: string | null;
  isActive: boolean;
  lastTestedAt: Date | null;
  lastTestStatus: string | null;
  lastTestLatencyMs: number | null;
  updatedAt: Date;
}

describe('Multi-Tenant VPN Integration (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  let memberships: StoredMembership[];
  let vpnConfigs: StoredVpnConfig[];
  let idCounter: number;

  const prismaMock = {
    organization: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        if (where.id === TEST_ORG_ID) {
          return { id: TEST_ORG_ID };
        }
        return null;
      }),
    },
    membership: {
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: {
            userId_organizationId: { userId: string; organizationId: string };
          };
        }) => {
          const found = memberships.find(
            (m) =>
              m.userId === where.userId_organizationId.userId &&
              m.organizationId === where.userId_organizationId.organizationId,
          );
          return found ? { role: found.role } : null;
        },
      ),
    },
    vpnIntegrationConfig: {
      findUnique: jest.fn(
        async ({ where }: { where: { organizationId: string } }) => {
          return (
            vpnConfigs.find((c) => c.organizationId === where.organizationId) ??
            null
          );
        },
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { organizationId: string };
          create: Omit<StoredVpnConfig, 'id' | 'lastTestedAt' | 'lastTestStatus' | 'lastTestLatencyMs' | 'updatedAt'>;
          update: Partial<StoredVpnConfig>;
        }) => {
          const idx = vpnConfigs.findIndex(
            (c) => c.organizationId === where.organizationId,
          );
          const now = new Date();
          if (idx >= 0) {
            const updated: StoredVpnConfig = {
              ...vpnConfigs[idx],
              ...update,
              updatedAt: now,
            };
            vpnConfigs[idx] = updated;
            return updated;
          }
          const created: StoredVpnConfig = {
            id: `vpn-cfg-${++idCounter}`,
            ...create,
            lastTestedAt: null,
            lastTestStatus: null,
            lastTestLatencyMs: null,
            updatedAt: now,
          };
          vpnConfigs.push(created);
          return created;
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { organizationId: string };
          data: Partial<StoredVpnConfig>;
        }) => {
          let count = 0;
          for (const cfg of vpnConfigs) {
            if (cfg.organizationId === where.organizationId) {
              Object.assign(cfg, data);
              count++;
            }
          }
          return { count };
        },
      ),
    },
  };

  beforeAll(async () => {
    jwtService = new JwtService({ secret: TEST_JWT_SECRET });

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_SECRET: TEST_JWT_SECRET,
              OAUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
              VPN_PROVIDER: 'FORTICLIENT_ZTNA',
              VPN_GATEWAY_PORT: '443',
            }),
          ],
        }),
        JwtModule.register({
          secret: TEST_JWT_SECRET,
          signOptions: { expiresIn: 3600 },
        }),
      ],
      controllers: [VpnController],
      providers: [
        VpnService,
        ConfigService,
        { provide: PrismaService, useValue: prismaMock },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: async (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest<{
            headers: Record<string, string | undefined>;
            user?: { sub: string; email: string };
          }>();
          const authHeader = req.headers.authorization;
          if (!authHeader?.startsWith('Bearer ')) {
            throw new UnauthorizedException('Missing bearer token');
          }
          const token = authHeader.slice(7).trim();
          const payload = await jwtService.verifyAsync<{
            sub: string;
            email: string;
          }>(token);
          req.user = { sub: payload.sub, email: payload.email };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    idCounter = 0;
    memberships = [
      {
        userId: TEST_ADMIN_USER_ID,
        organizationId: TEST_ORG_ID,
        role: 'ADMIN',
      },
      {
        userId: TEST_VIEWER_USER_ID,
        organizationId: TEST_ORG_ID,
        role: 'VIEWER',
      },
    ];
    vpnConfigs = [];
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  function signToken(userId: string, email: string): string {
    return jwtService.sign({ sub: userId, email });
  }

  describe('GET /api/v1/organizations/:orgId/vpn/providers', () => {
    it('returns supported enterprise VPN providers including FortiClient ZTNA', async () => {
      const token = signToken(TEST_ADMIN_USER_ID, 'admin@acme.io');

      const res = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/vpn/providers`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(Array.isArray(res.body.providers)).toBe(true);
      const codes = res.body.providers.map((p: { code: string }) => p.code);
      expect(codes).toContain('FORTICLIENT_ZTNA');
      expect(codes).toContain('CISCO_ANYCONNECT');
      expect(codes).toContain('GLOBALPROTECT');
      expect(codes).toContain('ZSCALER_ZPA');
      expect(codes).toContain('WIREGUARD');
      expect(codes).toContain('OPENVPN');
    });
  });

  describe('PUT & GET /api/v1/organizations/:orgId/vpn/config', () => {
    it('rejects unauthenticated requests', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/vpn/config`)
        .expect(401);
    });

    it('forbids non-members and forbids VIEWER from updating VPN config', async () => {
      const outsiderToken = signToken(TEST_OUTSIDER_USER_ID, 'outsider@acme.io');
      const viewerToken = signToken(TEST_VIEWER_USER_ID, 'viewer@acme.io');

      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/vpn/config`)
        .set('Authorization', `Bearer ${outsiderToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/vpn/config`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({
          provider: 'FORTICLIENT_ZTNA',
          gatewayHost: 'vpn.acme.internal',
        })
        .expect(403);
    });

    it('persists organization VPN config with encrypted secrets and returns masked hints', async () => {
      const adminToken = signToken(TEST_ADMIN_USER_ID, 'admin@acme.io');

      const putRes = await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/vpn/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          provider: 'FORTICLIENT_ZTNA',
          displayName: 'Acme FortiClient Zero Trust Fabric',
          gatewayHost: '127.0.0.1',
          gatewayPort: 443,
          ztnaTelemetryUrl: 'https://ems.acme.internal:8013',
          profileName: 'FortiClient-ZTNA-Corp',
          realm: 'AcmeEmployees',
          authMethod: 'SAML_SSO',
          clientId: 'forticlient-app-01',
          clientSecret: 'my-secret-client-key-9876',
          apiToken: 'ems-bearer-token-5432',
          allowedCidrs: ['10.20.0.0/16', '192.168.50.10'],
          requireZtnaPosture: true,
          isActive: true,
        })
        .expect(200);

      expect(putRes.body).toMatchObject({
        organizationId: TEST_ORG_ID,
        configured: true,
        source: 'database',
        provider: 'FORTICLIENT_ZTNA',
        displayName: 'Acme FortiClient Zero Trust Fabric',
        gatewayHost: '127.0.0.1',
        gatewayPort: 443,
        ztnaTelemetryUrl: 'https://ems.acme.internal:8013',
        profileName: 'FortiClient-ZTNA-Corp',
        realm: 'AcmeEmployees',
        authMethod: 'SAML_SSO',
        clientId: 'forticlient-app-01',
        hasClientSecret: true,
        clientSecretHint: '••••9876',
        hasApiToken: true,
        apiTokenHint: '••••5432',
        allowedCidrs: ['10.20.0.0/16', '192.168.50.10'],
        requireZtnaPosture: true,
        isActive: true,
      });

      // Verify raw secrets in storage are encrypted (AES-256-GCM format iv.tag.cipher)
      expect(vpnConfigs).toHaveLength(1);
      expect(vpnConfigs[0].clientSecret).not.toBe('my-secret-client-key-9876');
      expect(vpnConfigs[0].clientSecret?.split('.')).toHaveLength(3);
      expect(vpnConfigs[0].apiToken).not.toBe('ems-bearer-token-5432');
      expect(vpnConfigs[0].apiToken?.split('.')).toHaveLength(3);

      const getRes = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/vpn/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(getRes.body.provider).toBe('FORTICLIENT_ZTNA');
      expect(getRes.body.clientSecretHint).toBe('••••9876');
      expect(getRes.body.apiTokenHint).toBe('••••5432');
    });
  });

  describe('POST /api/v1/organizations/:orgId/vpn/test & /session-check', () => {
    it('evaluates CIDR and Zero Trust posture rules accurately', async () => {
      const adminToken = signToken(TEST_ADMIN_USER_ID, 'admin@acme.io');
      const viewerToken = signToken(TEST_VIEWER_USER_ID, 'viewer@acme.io');

      await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/vpn/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          provider: 'FORTICLIENT_ZTNA',
          gatewayHost: 'vpn.acme.internal',
          gatewayPort: 10443,
          allowedCidrs: ['10.20.0.0/16'],
          requireZtnaPosture: true,
          isActive: true,
        })
        .expect(200);

      // Healthy policy check without live TCP probe
      const testOkRes = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${TEST_ORG_ID}/vpn/test`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          clientIp: '10.20.14.88',
          ztnaTag: 'ZTNA-Compliant-Win11',
          probeReachability: false,
        })
        .expect(201);

      expect(testOkRes.body).toMatchObject({
        organizationId: TEST_ORG_ID,
        provider: 'FORTICLIENT_ZTNA',
        healthy: true,
        status: 'HEALTHY',
        cidrAllowed: true,
        ztnaPostureVerified: true,
        issues: [],
      });

      // Degraded check when ZTNA tag is missing and IP is outside CIDR
      const testDegradedRes = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${TEST_ORG_ID}/vpn/test`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          clientIp: '203.0.113.50',
          probeReachability: false,
        })
        .expect(201);

      expect(testDegradedRes.body.healthy).toBe(false);
      expect(testDegradedRes.body.status).toBe('DEGRADED');
      expect(testDegradedRes.body.cidrAllowed).toBe(false);
      expect(testDegradedRes.body.ztnaPostureVerified).toBe(false);
      expect(testDegradedRes.body.issues.length).toBeGreaterThanOrEqual(2);

      // Session check allowed for compliant VPN IP + ZTNA tag
      const allowedSessionRes = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${TEST_ORG_ID}/vpn/session-check`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({
          clientIp: '10.20.1.5',
          ztnaTag: 'FortiClient-Fabric-Verified',
        })
        .expect(201);

      expect(allowedSessionRes.body).toMatchObject({
        organizationId: TEST_ORG_ID,
        provider: 'FORTICLIENT_ZTNA',
        allowed: true,
        inAllowedCidr: true,
        ztnaCompliant: true,
      });

      // Session check denied when ZTNA tag is missing
      const deniedSessionRes = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${TEST_ORG_ID}/vpn/session-check`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({
          clientIp: '10.20.1.5',
        })
        .expect(201);

      expect(deniedSessionRes.body.allowed).toBe(false);
      expect(deniedSessionRes.body.ztnaCompliant).toBe(false);
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */