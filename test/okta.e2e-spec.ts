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
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { OktaController } from '../src/okta/okta.controller';
import { OktaService } from '../src/okta/okta.service';

const TEST_JWT_SECRET = 'test-okta-jwt-secret-key-for-e2e-testing';
const TEST_STATE_SECRET = 'test-okta-state-secret-key-for-e2e-testing';
const TEST_ISSUER = 'https://acme.okta.com/oauth2/default';
const TEST_CLIENT_ID = '0oa1234567890abcdef';
const TEST_CLIENT_SECRET = 'okta-super-secret-value';
const TEST_REDIRECT_URI = 'http://localhost:3000/api/v1/auth/okta/callback';

interface StoredUser {
  id: string;
  email: string;
  name: string;
}

interface StoredOktaIdentity {
  id: string;
  userId: string;
  issuer: string;
  oktaSubjectId: string;
  email: string | null;
  displayName: string | null;
}

function encodeBase64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function buildUnsignedJwt(payload: Record<string, unknown>): string {
  const header = encodeBase64UrlJson({ alg: 'RS256', typ: 'JWT' });
  const body = encodeBase64UrlJson(payload);
  return `${header}.${body}.signature`;
}

function signStateForTest(payload: Record<string, unknown>): string {
  const encoded = encodeBase64UrlJson(payload);
  const sig = createHmac('sha256', TEST_STATE_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function extractStateFromAuthorizeUrl(authorizationUrl: string): string {
  const parsed = new URL(authorizationUrl);
  const state = parsed.searchParams.get('state');
  if (!state) {
    throw new Error('Missing state parameter in Okta authorization URL');
  }
  return state;
}

function decodeStatePayload(state: string): {
  nonce: string;
  codeVerifier: string;
  issuer: string;
  mode: 'login' | 'link';
  userId?: string;
} {
  const [encoded] = state.split('.');
  return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
}

describe('Okta Authentication (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let fetchMock: jest.Mock<(...args: any[]) => Promise<any>>;

  let users: StoredUser[];
  let oktaIdentities: StoredOktaIdentity[];
  let idCounter: number;

  const prismaMock = {
    organization: {
      findUnique: jest.fn(async () => null),
    },
    user: {
      findUnique: jest.fn(
        async ({ where }: { where: { id?: string; email?: string } }) => {
          if (where.id) {
            return users.find((u) => u.id === where.id) ?? null;
          }
          if (where.email) {
            return users.find((u) => u.email === where.email) ?? null;
          }
          return null;
        },
      ),
    },
    oktaIdentity: {
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: {
            issuer_oktaSubjectId?: { issuer: string; oktaSubjectId: string };
          };
        }) => {
          const key = where.issuer_oktaSubjectId;
          if (!key) return null;
          const found = oktaIdentities.find(
            (item) =>
              item.issuer === key.issuer &&
              item.oktaSubjectId === key.oktaSubjectId,
          );
          if (!found) return null;
          const user = users.find((u) => u.id === found.userId) ?? null;
          return { ...found, user };
        },
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: {
            issuer_oktaSubjectId: { issuer: string; oktaSubjectId: string };
          };
          create: Omit<StoredOktaIdentity, 'id'>;
          update: Partial<StoredOktaIdentity>;
        }) => {
          const existingIdx = oktaIdentities.findIndex(
            (item) =>
              item.issuer === where.issuer_oktaSubjectId.issuer &&
              item.oktaSubjectId === where.issuer_oktaSubjectId.oktaSubjectId,
          );

          if (existingIdx >= 0) {
            const updated: StoredOktaIdentity = {
              ...oktaIdentities[existingIdx],
              ...update,
            };
            oktaIdentities[existingIdx] = updated;
            return updated;
          }

          const created: StoredOktaIdentity = {
            id: `okta-id-${++idCounter}`,
            ...create,
          };
          oktaIdentities.push(created);
          return created;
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
              OKTA_ISSUER: TEST_ISSUER,
              OKTA_CLIENT_ID: TEST_CLIENT_ID,
              OKTA_CLIENT_SECRET: TEST_CLIENT_SECRET,
              OKTA_REDIRECT_URI: TEST_REDIRECT_URI,
              OKTA_SCOPES: 'openid profile email',
              OAUTH_STATE_SECRET: TEST_STATE_SECRET,
              JWT_SECRET: TEST_JWT_SECRET,
              JWT_TTL_SECONDS: '3600',
            }),
          ],
        }),
        JwtModule.register({
          secret: TEST_JWT_SECRET,
          signOptions: { expiresIn: 3600 },
        }),
      ],
      controllers: [OktaController],
      providers: [
        OktaService,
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
    users = [
      {
        id: 'user-1',
        email: 'engineer@acme.io',
        name: 'Alex Engineer',
      },
    ];
    oktaIdentities = [];
    jest.clearAllMocks();

    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(async () => {
    await app.close();
  });

  function signUserToken(user: StoredUser): string {
    return jwtService.sign({ sub: user.id, email: user.email });
  }

  describe('GET /api/v1/auth/okta/login', () => {
    it('creates an Okta OIDC authorization URL with PKCE, nonce, and signed state', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/login')
        .expect(200);

      expect(typeof res.body.authorizationUrl).toBe('string');
      const authUrl = new URL(res.body.authorizationUrl);

      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(
        `${TEST_ISSUER}/v1/authorize`,
      );
      expect(authUrl.searchParams.get('client_id')).toBe(TEST_CLIENT_ID);
      expect(authUrl.searchParams.get('response_type')).toBe('code');
      expect(authUrl.searchParams.get('redirect_uri')).toBe(TEST_REDIRECT_URI);
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();
      expect(authUrl.searchParams.get('nonce')).toBeTruthy();
      expect(authUrl.searchParams.get('state')).toBeTruthy();
      expect(authUrl.searchParams.get('scope')).toContain('openid');
    });
  });

  describe('GET /api/v1/auth/okta/link', () => {
    it('rejects unauthenticated requests', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/auth/okta/link')
        .expect(401);
    });

    it('returns a link authorization URL for an authenticated user', async () => {
      const token = signUserToken(users[0]);

      const res = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/link')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(typeof res.body.authorizationUrl).toBe('string');
      const state = extractStateFromAuthorizeUrl(res.body.authorizationUrl);
      const decoded = decodeStatePayload(state);

      expect(decoded.mode).toBe('link');
      expect(decoded.userId).toBe(users[0].id);
      expect(decoded.issuer).toBe(TEST_ISSUER);
    });
  });

  describe('GET /api/v1/auth/okta/callback', () => {
    it('links an Okta identity to the authenticated user and allows subsequent SSO login', async () => {
      const userToken = signUserToken(users[0]);

      const linkInitRes = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/link')
        .set('Authorization', `Bearer ${userToken}`)
        .expect(200);

      const linkState = extractStateFromAuthorizeUrl(
        linkInitRes.body.authorizationUrl,
      );
      const linkStatePayload = decodeStatePayload(linkState);

      const idToken = buildUnsignedJwt({
        iss: TEST_ISSUER,
        sub: '00u-okta-subject-42',
        nonce: linkStatePayload.nonce,
        email: users[0].email,
        name: users[0].name,
      });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'okta-access-token-1',
          id_token: idToken,
          token_type: 'Bearer',
        }),
      });

      const linkCallbackRes = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/callback')
        .query({ code: 'auth-code-link', state: linkState })
        .expect(200);

      expect(linkCallbackRes.body).toEqual({
        linked: true,
        organizationId: null,
        message: 'Okta account successfully linked.',
      });
      expect(oktaIdentities).toHaveLength(1);
      expect(oktaIdentities[0]).toMatchObject({
        userId: users[0].id,
        issuer: TEST_ISSUER,
        oktaSubjectId: '00u-okta-subject-42',
        email: users[0].email,
        displayName: users[0].name,
      });

      const loginInitRes = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/login')
        .expect(200);

      const loginState = extractStateFromAuthorizeUrl(
        loginInitRes.body.authorizationUrl,
      );
      const loginStatePayload = decodeStatePayload(loginState);

      const loginIdToken = buildUnsignedJwt({
        iss: TEST_ISSUER,
        sub: '00u-okta-subject-42',
        nonce: loginStatePayload.nonce,
        email: users[0].email,
        name: users[0].name,
      });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'okta-access-token-2',
          id_token: loginIdToken,
          token_type: 'Bearer',
        }),
      });

      const loginCallbackRes = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/callback')
        .query({ code: 'auth-code-login', state: loginState })
        .expect(200);

      expect(loginCallbackRes.body.tokenType).toBe('Bearer');
      expect(typeof loginCallbackRes.body.accessToken).toBe('string');
      expect(loginCallbackRes.body.user).toEqual({
        id: users[0].id,
        email: users[0].email,
        name: users[0].name,
      });

      const verified = await jwtService.verifyAsync<{
        sub: string;
        email: string;
      }>(loginCallbackRes.body.accessToken);
      expect(verified.sub).toBe(users[0].id);
      expect(verified.email).toBe(users[0].email);
    });

    it('returns 401 when logging in with an unlinked Okta account', async () => {
      const loginInitRes = await request(app.getHttpServer())
        .get('/api/v1/auth/okta/login')
        .expect(200);

      const state = extractStateFromAuthorizeUrl(
        loginInitRes.body.authorizationUrl,
      );
      const payload = decodeStatePayload(state);

      const idToken = buildUnsignedJwt({
        iss: TEST_ISSUER,
        sub: '00u-unlinked-subject',
        nonce: payload.nonce,
        email: 'unlinked@acme.io',
        name: 'Unlinked User',
      });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'okta-access-token',
          id_token: idToken,
          token_type: 'Bearer',
        }),
      });

      await request(app.getHttpServer())
        .get('/api/v1/auth/okta/callback')
        .query({ code: 'auth-code-unlinked', state })
        .expect(401);
    });

    it('returns 401 when state signature is tampered or expired', async () => {
      const expiredState = signStateForTest({
        purpose: 'okta-oauth',
        mode: 'login',
        issuer: TEST_ISSUER,
        nonce: 'nonce-1',
        codeVerifier: 'verifier-1',
        expiresAt: Date.now() - 10_000,
      });

      await request(app.getHttpServer())
        .get('/api/v1/auth/okta/callback')
        .query({ code: 'any-code', state: expiredState })
        .expect(401);
    });

    it('returns 400 when code or state is missing', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/auth/okta/callback')
        .expect(400);
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */