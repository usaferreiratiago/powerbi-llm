
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Organizations (e2e)', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
    await cleanDb(ctx.prisma);
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  describe('GET /organizations', () => {
    it('should list only the authenticated user organizations', async () => {
      const alice = await registerUser(ctx.app, {
        email: 'alice@test.com',
      });

      const bob = await registerUser(ctx.app, {
        email: 'bob@test.com',
      });

      const response = await request(ctx.app.getHttpServer())
        .get('/api/v1/organizations')
        .set(bearer(alice.accessToken))
        .expect(200);

      const organizations = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(organizations).toHaveLength(1);

      expect(organizations[0]).toMatchObject({
        organization: {
          id: alice.organizationId,
        },
        role: 'OWNER',
      });

      expect(
        organizations.some(
          (item: { organization?: { id?: string } }) =>
            item.organization?.id === bob.organizationId,
        ),
      ).toBe(false);
    });
  });

  describe('GET /organizations/:id', () => {
    it('should return the organization for an authorized member', async () => {
      const alice = await registerUser(ctx.app);

      const response = await request(ctx.app.getHttpServer())
        .get(`/api/v1/organizations/${alice.organizationId}`)
        .set(bearer(alice.accessToken))
        .expect(200);

      expect(response.body).toMatchObject({
        id: alice.organizationId,
      });
    });

    it('should reject access from a non-member', async () => {
      const alice = await registerUser(ctx.app, {
        email: 'alice@test.com',
      });

      const bob = await registerUser(ctx.app, {
        email: 'bob@test.com',
      });

      await request(ctx.app.getHttpServer())
        .get(`/api/v1/organizations/${alice.organizationId}`)
        .set(bearer(bob.accessToken))
        .expect(403);
    });

    it('should return 403 for an unknown organization ID', async () => {
      const alice = await registerUser(ctx.app);

      await request(ctx.app.getHttpServer())
        .get(
          '/api/v1/organizations/00000000-0000-0000-0000-000000000000',
        )
        .set(bearer(alice.accessToken))
        .expect(403);
    });
  });

  describe('GET /organizations/:id/members', () => {
    it('should list the organization members, including the owner', async () => {
      const alice = await registerUser(ctx.app);

      const response = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/organizations/${alice.organizationId}/members`,
        )
        .set(bearer(alice.accessToken))
        .expect(200);

      const members = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(members.length).toBeGreaterThanOrEqual(1);

      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'OWNER',
          }),
        ]),
      );
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
