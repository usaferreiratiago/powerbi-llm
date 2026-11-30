
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser } from './utils/auth';

describe('Auth (e2e)', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
    await cleanDb(ctx.prisma);
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  describe('POST /api/v1/auth/register', () => {
    it('creates a user, organization, membership, and returns an access token', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          name: 'Alice',
          email: 'alice@test.com',
          password: 'Test1234!@#$',
          organizationName: 'Alice Corp',
        })
        .expect(201);

      expect(res.body.accessToken).toEqual(expect.any(String));
      expect(res.body.organizationId).toEqual(expect.any(String));

      const [users, organizations, memberships] = await Promise.all([
        ctx.prisma.user.count(),
        ctx.prisma.organization.count(),
        ctx.prisma.membership.count(),
      ]);

      expect(users).toBe(1);
      expect(organizations).toBe(1);
      expect(memberships).toBe(1);

      const meRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .expect(200);

      expect(meRes.body).toMatchObject({
        email: 'alice@test.com',
        name: 'Alice',
      });
    });

    it('rejects duplicate email addresses with 409 Conflict', async () => {
      const body = {
        name: 'Duplicate User',
        email: 'duplicate@test.com',
        password: 'Test1234!@#$',
        organizationName: 'Duplicate Org',
      };

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send(body)
        .expect(201);

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          ...body,
          organizationName: 'Another Org',
        })
        .expect(409);
    });

    it('rejects passwords that do not meet the validation requirements with 400 Bad Request', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          name: 'Short Password',
          email: 'short@test.com',
          password: 'short',
          organizationName: 'Test Org',
        })
        .expect(400);
    });
  });

  describe('POST /api/v1/auth/login', () => {
    it('returns an access token for valid credentials', async () => {
      const { user } = await registerUser(ctx.app, {
        email: 'login@test.com',
        password: 'Test1234!@#$',
      });

      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: user.email,
          password: 'Test1234!@#$',
        })
        .expect(201);

      expect(res.body.accessToken).toEqual(expect.any(String));
    });

    it('rejects incorrect passwords with 401 Unauthorized', async () => {
      const { user } = await registerUser(ctx.app, {
        email: 'wrong-password@test.com',
        password: 'Test1234!@#$',
      });

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: user.email,
          password: 'WrongPassword123!',
        })
        .expect(401);
    });

    it('rejects login attempts for unknown email addresses with 401 Unauthorized', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: 'unknown@test.com',
          password: 'Test1234!@#$',
        })
        .expect(401);
    });
  });

  describe('GET /api/v1/auth/me', () => {
    it('returns the authenticated user and their organization memberships', async () => {
      const { accessToken, user, organizationId } = await registerUser(
        ctx.app,
        {
          email: 'me@test.com',
          password: 'Test1234!@#$',
        },
      );

      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.id).toBe(user.id);
      expect(res.body.email).toBe(user.email);

      expect(res.body.memberships).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'OWNER',
            organization: expect.objectContaining({
              id: organizationId,
            }),
          }),
        ]),
      );
    });

    it('rejects requests without an access token with 401 Unauthorized', async () => {
      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .expect(401);
    });

    it('rejects requests with an invalid access token with 401 Unauthorized', async () => {
      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer invalid-token')
        .expect(401);
    });
  });
});
