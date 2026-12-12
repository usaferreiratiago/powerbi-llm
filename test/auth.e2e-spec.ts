import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser } from './utils/auth';

type LogCalls = Array<unknown[]>;

function extractResetTokenFromCalls(calls: LogCalls): string {
  for (const call of calls) {
    const combined = call.map((arg) => String(arg)).join(' ');
    const match = combined.match(/[?&]resetToken=([^&\s]+)/);
    if (match?.[1]) {
      return decodeURIComponent(match[1]);
    }
  }
  throw new Error('Could not find resetToken in Logger calls');
}

describe('Auth (e2e)', () => {
  let ctx: TestContext;
  let prototypeLogSpy: jest.SpiedFunction<typeof Logger.prototype.log>;
  let staticLogSpy: jest.SpiedFunction<typeof Logger.log>;

  beforeEach(async () => {
    prototypeLogSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    staticLogSpy = jest
      .spyOn(Logger, 'log')
      .mockImplementation(() => undefined);

    ctx = await createTestApp();
    await cleanDb(ctx.prisma);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await closeTestApp(ctx);
  });

  function getCapturedResetToken(): string {
    const allCalls: LogCalls = [
      ...prototypeLogSpy.mock.calls,
      ...staticLogSpy.mock.calls,
    ];
    return extractResetTokenFromCalls(allCalls);
  }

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

  describe('POST /api/v1/auth/forgot-password', () => {
    it('returns a generic success message for existing users and creates a hashed reset token', async () => {
      const { user } = await registerUser(ctx.app, {
        email: 'forgot@test.com',
        password: 'Test1234!@#$',
      });

      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: user.email })
        .expect(201);

      expect(res.body).toEqual({
        message:
          'If an account exists for that email address, a password reset link has been sent.',
      });

      const tokens = await ctx.prisma.passwordResetToken.findMany({
        where: { userId: user.id },
      });
      expect(tokens).toHaveLength(1);
      expect(tokens[0].usedAt).toBeNull();
      expect(tokens[0].tokenHash).toMatch(/^[a-f0-9]{64}$/);
      expect(getCapturedResetToken()).toEqual(expect.any(String));
    });

    it('returns the same generic success message for unknown email addresses without creating tokens', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'nonexistent@test.com' })
        .expect(201);

      expect(res.body).toEqual({
        message:
          'If an account exists for that email address, a password reset link has been sent.',
      });

      const tokenCount = await ctx.prisma.passwordResetToken.count();
      expect(tokenCount).toBe(0);
    });

    it('rejects invalid email addresses with 400 Bad Request', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'not-an-email' })
        .expect(400);
    });
  });

  describe('POST /api/v1/auth/reset-password', () => {
    it('updates the password with a valid token, marks the token used, and allows login with the new password', async () => {
      const oldPassword = 'OldPassword123!';
      const newPassword = 'NewPassword456!';

      const { user } = await registerUser(ctx.app, {
        email: 'reset@test.com',
        password: oldPassword,
      });

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: user.email })
        .expect(201);

      const rawToken = getCapturedResetToken();

      const resetRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({
          token: rawToken,
          newPassword,
        })
        .expect(201);

      expect(resetRes.body).toEqual({
        message: 'Password has been reset successfully. You can now sign in.',
      });

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: user.email,
          password: oldPassword,
        })
        .expect(401);

      const loginRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: user.email,
          password: newPassword,
        })
        .expect(201);

      expect(loginRes.body.accessToken).toEqual(expect.any(String));

      // Reusing the same reset token must fail.
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({
          token: rawToken,
          newPassword: 'AnotherPassword789!',
        })
        .expect(400);
    });

    it('rejects expired reset tokens with 400 Bad Request', async () => {
      const { user } = await registerUser(ctx.app, {
        email: 'expired@test.com',
        password: 'Test1234!@#$',
      });

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: user.email })
        .expect(201);

      const rawToken = getCapturedResetToken();

      await ctx.prisma.passwordResetToken.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({
          token: rawToken,
          newPassword: 'NewPassword456!',
        })
        .expect(400);
    });

    it('rejects invalid payload fields with 400 Bad Request', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({
          token: 'short-token',
          newPassword: 'short',
        })
        .expect(400);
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
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */