// test/auth.e2e-spec.ts
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser } from './utils/auth';

describe('Auth (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDb(ctx.prisma);
  });

  afterAll(async () => {
    await closeTestApp(ctx);
  });

  describe('POST /api/v1/auth/register', () => {
    it('creates a user + organization and returns an access token', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          name: 'Alice',
          email: 'alice@test.com',
          password: 'Test1234!@#$',
          organizationName: 'Alice Corp',
        })
        .expect(201);

      // The API returns the token and the new organization id.
      // The user profile lives behind /auth/me.
      expect(res.body.accessToken).toEqual(expect.any(String));
      expect(res.body.organizationId).toEqual(expect.any(String));

      // User + org + membership persisted
      const [users, orgs, memberships] = await Promise.all([
        ctx.prisma.user.count(),
        ctx.prisma.organization.count(),
        ctx.prisma.membership.count(),
      ]);
      expect(users).toBe(1);
      expect(orgs).toBe(1);
      expect(memberships).toBe(1);

      // The returned token authenticates on /auth/me
      const meRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .expect(200);
      expect(meRes.body).toMatchObject({
        email: 'alice@test.com',
        name: 'Alice',
      });
    });

    it('rejects duplicate email with 409', async () => {
      const body = {
        name: 'Duplicate User',
        email: 'dup@test.com',
        password: 'Test1234!@#$',
        organizationName: 'Dup Org',
      };
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send(body)
        .expect(201);

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ ...body, organizationName: 'Other Org' })
        .expect(409);
    });

    it('rejects short passwords with 400', async () => {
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
    it('returns a token for valid credentials', async () => {
      const { user } = await registerUser(ctx.app, {
        email: 'login@test.com',
        password: 'Test1234!@#$',
      });

      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'Test1234!@#$' })
        .expect(201);

      expect(res.body.accessToken).toEqual(expect.any(String));
    });

    it('rejects wrong password with 401', async () => {
      const { user } = await registerUser(ctx.app, { email: 'wrong@test.com' });

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'totally-wrong' })
        .expect(401);
    });

    it('rejects unknown email with 401', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@test.com', password: 'whatever' })
        .expect(401);
    });
  });

  describe('GET /api/v1/auth/me', () => {
    it('returns the authenticated user with memberships', async () => {
      const { accessToken, user, organizationId } = await registerUser(ctx.app, {
        email: 'me@test.com',
      });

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
            organization: expect.objectContaining({ id: organizationId }),
          }),
        ]),
      );
    });

    it('rejects requests without a token', async () => {
      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .expect(401);
    });

    it('rejects requests with an invalid token', async () => {
      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer not-a-real-token')
        .expect(401);
    });
  });
});