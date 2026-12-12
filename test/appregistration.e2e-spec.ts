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
import { AppRegistrationController } from '../src/appregistration/appregistration.controller';
import { AppRegistrationService } from '../src/appregistration/appregistration.service';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { PrismaService } from '../src/prisma/prisma.service';

const TEST_JWT_SECRET = 'test-appreg-jwt-secret-key-for-e2e-testing';
const TEST_ENCRYPTION_KEY = 'test-appreg-encryption-key-for-aes-256-gcm';
const TEST_ORG_ID = 'org-acme-01';
const TEST_OTHER_ORG_ID = 'org-other-99';
const TEST_ADMIN_USER_ID = 'user-admin-01';
const TEST_VIEWER_USER_ID = 'user-viewer-02';
const TEST_OUTSIDER_USER_ID = 'user-outsider-03';

interface StoredMembership {
  userId: string;
  organizationId: string;
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';
}

interface StoredAppRegistration {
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
}

describe('Multi-Tenant Cloud App Registrations (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  let memberships: StoredMembership[];
  let registrations: StoredAppRegistration[];
  let idCounter: number;

  const prismaMock = {
    organization: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        if (where.id === TEST_ORG_ID || where.id === TEST_OTHER_ORG_ID) {
          return { id: where.id };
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
    cloudAppRegistration: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: { organizationId: string; cloudProvider?: string };
        }) => {
          return registrations
            .filter(
              (r) =>
                r.organizationId === where.organizationId &&
                (!where.cloudProvider || r.cloudProvider === where.cloudProvider),
            )
            .sort((a, b) => {
              const pCmp = a.cloudProvider.localeCompare(b.cloudProvider);
              return pCmp !== 0
                ? pCmp
                : a.displayName.localeCompare(b.displayName);
            });
        },
      ),
      findFirst: jest.fn(
        async ({
          where,
        }: {
          where: { id: string; organizationId: string };
        }) => {
          return (
            registrations.find(
              (r) =>
                r.id === where.id && r.organizationId === where.organizationId,
            ) ?? null
          );
        },
      ),
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: {
            organizationId_cloudProvider_displayName: {
              organizationId: string;
              cloudProvider: string;
              displayName: string;
            };
          };
        }) => {
          const key = where.organizationId_cloudProvider_displayName;
          return (
            registrations.find(
              (r) =>
                r.organizationId === key.organizationId &&
                r.cloudProvider === key.cloudProvider &&
                r.displayName === key.displayName,
            ) ?? null
          );
        },
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: {
            organizationId_cloudProvider_displayName: {
              organizationId: string;
              cloudProvider: string;
              displayName: string;
            };
          };
          create: Omit<
            StoredAppRegistration,
            'id' | 'lastValidatedAt' | 'lastTestStatus' | 'createdAt' | 'updatedAt'
          >;
          update: Partial<StoredAppRegistration>;
        }) => {
          const key = where.organizationId_cloudProvider_displayName;
          const idx = registrations.findIndex(
            (r) =>
              r.organizationId === key.organizationId &&
              r.cloudProvider === key.cloudProvider &&
              r.displayName === key.displayName,
          );
          const now = new Date();
          if (idx >= 0) {
            const updated: StoredAppRegistration = {
              ...registrations[idx],
              ...update,
              updatedAt: now,
            };
            registrations[idx] = updated;
            return updated;
          }
          const created: StoredAppRegistration = {
            id: `app-reg-${++idCounter}`,
            ...create,
            lastValidatedAt: null,
            lastTestStatus: null,
            createdAt: now,
            updatedAt: now,
          };
          registrations.push(created);
          return created;
        },
      ),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredAppRegistration>;
        }) => {
          const idx = registrations.findIndex((r) => r.id === where.id);
          if (idx < 0) {
            throw new Error(`Registration ${where.id} not found`);
          }
          const updated: StoredAppRegistration = {
            ...registrations[idx],
            ...data,
            updatedAt: new Date(),
          };
          registrations[idx] = updated;
          return updated;
        },
      ),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => {
        const idx = registrations.findIndex((r) => r.id === where.id);
        if (idx >= 0) {
          registrations.splice(idx, 1);
        }
        return { id: where.id };
      }),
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
            }),
          ],
        }),
        JwtModule.register({
          secret: TEST_JWT_SECRET,
          signOptions: { expiresIn: 3600 },
        }),
      ],
      controllers: [AppRegistrationController],
      providers: [
        AppRegistrationService,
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
      {
        userId: TEST_ADMIN_USER_ID,
        organizationId: TEST_OTHER_ORG_ID,
        role: 'OWNER',
      },
    ];
    registrations = [];
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  function signToken(userId: string, email: string): string {
    return jwtService.sign({ sub: userId, email });
  }

  describe('Authentication & Authorization', () => {
    it('rejects unauthenticated requests and enforces membership/admin roles', async () => {
      const outsiderToken = signToken(TEST_OUTSIDER_USER_ID, 'outsider@acme.io');
      const viewerToken = signToken(TEST_VIEWER_USER_ID, 'viewer@acme.io');

      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .expect(401);

      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${outsiderToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({
          cloudProvider: 'AZURE',
          displayName: 'Unauthorized Azure App',
          azureTenantId: 'tenant-1',
          azureClientId: 'client-1',
        })
        .expect(403);
    });
  });

  describe('PUT, GET, TEST & DELETE /api/v1/organizations/:orgId/app-registrations', () => {
    it('creates Azure, AWS, and GCP app registrations with encrypted secrets and tenant isolation', async () => {
      const adminToken = signToken(TEST_ADMIN_USER_ID, 'admin@acme.io');
      const viewerToken = signToken(TEST_VIEWER_USER_ID, 'viewer@acme.io');

      // 1. Create Azure App Registration
      const azureRes = await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          cloudProvider: 'AZURE',
          displayName: 'Fabric & Power BI Entra App',
          environment: 'PRODUCTION',
          azureTenantId: '11111111-2222-3333-4444-555555555555',
          azureClientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          clientSecret: 'azure-super-secret-9988',
          scopes: ['https://analysis.windows.net/powerbi/api/.default'],
        })
        .expect(200);

      expect(azureRes.body).toMatchObject({
        organizationId: TEST_ORG_ID,
        cloudProvider: 'AZURE',
        displayName: 'Fabric & Power BI Entra App',
        azureTenantId: '11111111-2222-3333-4444-555555555555',
        azureClientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        hasClientSecret: true,
        clientSecretHint: '••••9988',
        isActive: true,
      });

      // Confirm secret is encrypted at rest (iv.tag.ciphertext)
      expect(registrations[0].clientSecret).not.toBe('azure-super-secret-9988');
      expect(registrations[0].clientSecret?.split('.')).toHaveLength(3);

      // 2. Create AWS App Registration
      const awsRes = await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          cloudProvider: 'AWS',
          displayName: 'Data Lake IAM Role App',
          environment: 'PRODUCTION',
          awsAccountId: '123456789012',
          awsRegion: 'us-east-1',
          awsRoleArn: 'arn:aws:iam::123456789012:role/GovernanceRole',
          clientSecret: 'aws-oidc-secret-4411',
        })
        .expect(200);

      expect(awsRes.body).toMatchObject({
        organizationId: TEST_ORG_ID,
        cloudProvider: 'AWS',
        displayName: 'Data Lake IAM Role App',
        awsAccountId: '123456789012',
        awsRoleArn: 'arn:aws:iam::123456789012:role/GovernanceRole',
        clientSecretHint: '••••4411',
      });

      // 3. Create GCP App Registration
      const gcpRes = await request(app.getHttpServer())
        .put(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          cloudProvider: 'GCP',
          displayName: 'BigQuery & Vertex OAuth App',
          environment: 'STAGING',
          gcpProjectId: 'acme-data-platform-prod',
          gcpClientId: '9876543210-abc.apps.googleusercontent.com',
          gcpServiceAccountEmail:
            'gov-agent@acme-data-platform-prod.iam.gserviceaccount.com',
          clientSecret: 'gcp-client-secret-7722',
        })
        .expect(200);

      expect(gcpRes.body).toMatchObject({
        organizationId: TEST_ORG_ID,
        cloudProvider: 'GCP',
        displayName: 'BigQuery & Vertex OAuth App',
        gcpProjectId: 'acme-data-platform-prod',
        gcpServiceAccountEmail:
          'gov-agent@acme-data-platform-prod.iam.gserviceaccount.com',
        clientSecretHint: '••••7722',
      });

      // 4. Viewer can list all and filter by cloudProvider
      const listAllRes = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(200);

      expect(listAllRes.body.items).toHaveLength(3);

      const listGcpRes = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .query({ provider: 'GCP' })
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(200);

      expect(listGcpRes.body.items).toHaveLength(1);
      expect(listGcpRes.body.items[0].cloudProvider).toBe('GCP');

      // 5. Cross-organization isolation check
      await request(app.getHttpServer())
        .get(
          `/api/v1/organizations/${TEST_OTHER_ORG_ID}/app-registrations/${azureRes.body.id}`,
        )
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);

      // 6. Test registration validity
      const testRes = await request(app.getHttpServer())
        .post(
          `/api/v1/organizations/${TEST_ORG_ID}/app-registrations/${azureRes.body.id}/test`,
        )
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ probeDiscovery: false })
        .expect(201);

      expect(testRes.body).toMatchObject({
        id: azureRes.body.id,
        organizationId: TEST_ORG_ID,
        cloudProvider: 'AZURE',
        healthy: true,
        status: 'VALID',
        issues: [],
      });

      // 7. Delete registration
      const delRes = await request(app.getHttpServer())
        .delete(
          `/api/v1/organizations/${TEST_ORG_ID}/app-registrations/${gcpRes.body.id}`,
        )
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(delRes.body).toEqual({
        deleted: true,
        id: gcpRes.body.id,
      });

      const afterDeleteRes = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${TEST_ORG_ID}/app-registrations`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(200);

      expect(afterDeleteRes.body.items).toHaveLength(2);
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */