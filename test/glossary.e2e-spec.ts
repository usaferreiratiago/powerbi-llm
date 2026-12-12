
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Glossary (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;
  let url: string;

  beforeEach(async () => {
    ctx = await createTestApp();

    await cleanDb(ctx.prisma);

    user = await registerUser(ctx.app);

    url = `/api/v1/organizations/${user.organizationId}/glossary`;
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  describe('POST /api/v1/organizations/:organizationId/glossary', () => {
    it('creates a glossary term successfully', async () => {
      const response = await request(ctx.app.getHttpServer())
        .post(url)
        .set(bearer(user.accessToken))
        .send({
          term: 'Revenue',
          definition: 'Money earned',
        })
        .expect(201);

      expect(response.body).toMatchObject({
        term: 'Revenue',
        definition: 'Money earned',
      });

      expect(response.body.id).toEqual(expect.any(String));
      expect(response.body.organizationId).toBe(user.organizationId);

      const savedTerm = await ctx.prisma.glossaryTerm.findUnique({
        where: {
          id: response.body.id,
        },
      });

      expect(savedTerm).not.toBeNull();
      expect(savedTerm).toMatchObject({
        term: 'Revenue',
        definition: 'Money earned',
        organizationId: user.organizationId,
      });
    });

    it('returns 409 Conflict when creating a duplicate term within the same organization', async () => {
      const term = {
        term: 'Revenue',
        definition: 'Money earned',
      };

      await request(ctx.app.getHttpServer())
        .post(url)
        .set(bearer(user.accessToken))
        .send(term)
        .expect(201);

      const response = await request(ctx.app.getHttpServer())
        .post(url)
        .set(bearer(user.accessToken))
        .send({
          ...term,
          definition: 'Another definition',
        })
        .expect(409);

      expect(response.body).toBeDefined();
    });
  });

  describe('PATCH /api/v1/organizations/:organizationId/glossary/:id', () => {
    it('updates an existing glossary term definition', async () => {
      const created = await request(ctx.app.getHttpServer())
        .post(url)
        .set(bearer(user.accessToken))
        .send({
          term: 'Gross Margin',
          definition: 'Old definition',
        })
        .expect(201);

      const updated = await request(ctx.app.getHttpServer())
        .patch(`${url}/${created.body.id}`)
        .set(bearer(user.accessToken))
        .send({
          definition: 'New definition',
        })
        .expect(200);

      expect(updated.body).toMatchObject({
        id: created.body.id,
        term: 'Gross Margin',
        definition: 'New definition',
        organizationId: user.organizationId,
      });

      const savedTerm = await ctx.prisma.glossaryTerm.findUnique({
        where: {
          id: created.body.id,
        },
      });

      expect(savedTerm).toMatchObject({
        term: 'Gross Margin',
        definition: 'New definition',
      });
    });
  });

  describe('DELETE /api/v1/organizations/:organizationId/glossary/:id', () => {
    it('deletes an existing glossary term and returns 204 No Content', async () => {
      const created = await request(ctx.app.getHttpServer())
        .post(url)
        .set(bearer(user.accessToken))
        .send({
          term: 'Temporary Term',
          definition: 'Temporary definition',
        })
        .expect(201);

      await request(ctx.app.getHttpServer())
        .delete(`${url}/${created.body.id}`)
        .set(bearer(user.accessToken))
        .expect(204);

      const deletedTerm = await ctx.prisma.glossaryTerm.findUnique({
        where: {
          id: created.body.id,
        },
      });

      expect(deletedTerm).toBeNull();

      const remainingTerms = await ctx.prisma.glossaryTerm.findMany({
        where: {
          organizationId: user.organizationId,
        },
      });

      expect(remainingTerms).toHaveLength(0);
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
