
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Multi-tenancy isolation (e2e)', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
    await cleanDb(ctx.prisma);
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  describe('Semantic models', () => {
    it("should prevent user B from accessing user A's semantic models", async () => {
      const alice = await registerUser(ctx.app, {
        email: 'alice@test.com',
      });

      const bob = await registerUser(ctx.app, {
        email: 'bob@test.com',
      });

      const created = await request(ctx.app.getHttpServer())
        .post(
          `/api/v1/organizations/${alice.organizationId}/semantic-models`,
        )
        .set(bearer(alice.accessToken))
        .send({
          name: 'Alice Secret',
        })
        .expect(201);

      expect(created.body.id).toEqual(expect.any(String));

      const response = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/organizations/${alice.organizationId}/semantic-models/${created.body.id}`,
        )
        .set(bearer(bob.accessToken));

      expect([403, 404]).toContain(response.status);
    });
  });

  describe('Glossary', () => {
    it("should prevent user B from listing user A's glossary", async () => {
      const alice = await registerUser(ctx.app, {
        email: 'alice@test.com',
      });

      const bob = await registerUser(ctx.app, {
        email: 'bob@test.com',
      });

      const response = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/organizations/${alice.organizationId}/glossary`,
        )
        .set(bearer(bob.accessToken));

      expect([403, 404]).toContain(response.status);
    });
  });

  describe('Measures', () => {
    it("should prevent user B from approving user A's measures", async () => {
      const alice = await registerUser(ctx.app, {
        email: 'alice@test.com',
      });

      const bob = await registerUser(ctx.app, {
        email: 'bob@test.com',
      });

      const model = await request(ctx.app.getHttpServer())
        .post(
          `/api/v1/organizations/${alice.organizationId}/semantic-models`,
        )
        .set(bearer(alice.accessToken))
        .send({
          name: 'Alice Host',
        })
        .expect(201);

      expect(model.body.id).toEqual(expect.any(String));

      const measuresUrl =
        `/api/v1/organizations/${alice.organizationId}` +
        `/semantic-models/${model.body.id}/measures`;

      const measure = await request(ctx.app.getHttpServer())
        .post(measuresUrl)
        .set(bearer(alice.accessToken))
        .send({
          name: 'Total Revenue',
          expression: 'SUM(X)',
        })
        .expect(201);

      expect(measure.body.id).toEqual(expect.any(String));

      const response = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.body.id}/approve`)
        .set(bearer(bob.accessToken));

      expect([403, 404]).toContain(response.status);

      const listResponse = await request(ctx.app.getHttpServer())
        .get(measuresUrl)
        .set(bearer(alice.accessToken))
        .expect(200);

      const items = Array.isArray(listResponse.body)
        ? listResponse.body
        : listResponse.body.items;

      const storedMeasure = items.find(
        (item: { id: string }) => item.id === measure.body.id,
      );

      expect(storedMeasure).toBeDefined();
      expect(storedMeasure.approved).toBe(false);
    });
  });

  describe('Organization listing', () => {
    it("should return only organizations accessible to user B", async () => {
      const alice = await registerUser(ctx.app, {
        email: 'alice@test.com',
      });

      const bob = await registerUser(ctx.app, {
        email: 'bob@test.com',
      });

      const response = await request(ctx.app.getHttpServer())
        .get('/api/v1/organizations')
        .set(bearer(bob.accessToken))
        .expect(200);

      expect(response.body).toBeDefined();

      // Preserve the API response structure for inspection.
      const organizations = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(Array.isArray(organizations)).toBe(true);
      expect(organizations.length).toBeGreaterThan(0);

      // The response must not expose Alice's organization.
      const serializedOrganizations = JSON.stringify(organizations);

      expect(serializedOrganizations).not.toContain(
        alice.organizationId,
      );

      // Ensure the response contains only valid organization objects.
      for (const organization of organizations) {
        expect(organization).toEqual(expect.any(Object));
      }
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
