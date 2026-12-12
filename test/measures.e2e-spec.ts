
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Measures (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;
  let modelId: string;
  let measuresUrl: string;

  beforeEach(async () => {
    ctx = await createTestApp();

    await cleanDb(ctx.prisma);

    user = await registerUser(ctx.app);

    const modelResponse = await request(ctx.app.getHttpServer())
      .post(
        `/api/v1/organizations/${user.organizationId}/semantic-models`,
      )
      .set(bearer(user.accessToken))
      .send({
        name: 'Measure Host',
      })
      .expect(201);

    expect(modelResponse.body.id).toEqual(expect.any(String));

    modelId = modelResponse.body.id;

    measuresUrl =
      `/api/v1/organizations/${user.organizationId}` +
      `/semantic-models/${modelId}/measures`;
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  async function createMeasure(
    overrides: Record<string, unknown> = {},
  ) {
    const response = await request(ctx.app.getHttpServer())
      .post(measuresUrl)
      .set(bearer(user.accessToken))
      .send({
        name: 'Total Revenue',
        expression: 'SUM(Sales[Amount])',
        ...overrides,
      })
      .expect(201);

    expect(response.body.id).toEqual(expect.any(String));

    return response.body;
  }

  describe('POST /measures', () => {
    it('should create a measure with approval disabled by default', async () => {
      const measure = await createMeasure();

      expect(measure).toMatchObject({
        name: 'Total Revenue',
        expression: 'SUM(Sales[Amount])',
        approved: false,
      });
    });

    it('should return 500 when creating a duplicate measure name', async () => {
      await createMeasure({
        name: 'Duplicate',
      });

      await request(ctx.app.getHttpServer())
        .post(measuresUrl)
        .set(bearer(user.accessToken))
        .send({
          name: 'Duplicate',
          expression: 'X',
        })
        .expect(500);
    });
  });

  describe('POST /measures/:id/approve', () => {
    it('should approve an existing measure', async () => {
      const measure = await createMeasure();

      const response = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/approve`)
        .set(bearer(user.accessToken))
        .expect(201);

      expect(response.body).toMatchObject({
        id: measure.id,
        approved: true,
      });
    });
  });

  describe('PATCH /measures/:id', () => {
    it('should update an approved measure and revoke its approval', async () => {
      const measure = await createMeasure();

      await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/approve`)
        .set(bearer(user.accessToken))
        .expect(201);

      const updatedExpression = 'SUM(Sales[Amount]) * 1.1';

      const response = await request(ctx.app.getHttpServer())
        .patch(`${measuresUrl}/${measure.id}`)
        .set(bearer(user.accessToken))
        .send({
          expression: updatedExpression,
        })
        .expect(200);

      expect(response.body).toMatchObject({
        id: measure.id,
        expression: updatedExpression,
        approved: false,
      });
    });
  });

  describe('POST /measures/:id/revoke', () => {
    it('should revoke approval from an approved measure', async () => {
      const measure = await createMeasure();

      await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/approve`)
        .set(bearer(user.accessToken))
        .expect(201);

      const response = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/revoke`)
        .set(bearer(user.accessToken))
        .expect(201);

      expect(response.body).toMatchObject({
        id: measure.id,
        approved: false,
      });
    });
  });

  describe('DELETE /measures/:id', () => {
    it('should delete an existing measure and return 204 No Content', async () => {
      const measure = await createMeasure();

      await request(ctx.app.getHttpServer())
        .delete(`${measuresUrl}/${measure.id}`)
        .set(bearer(user.accessToken))
        .expect(204);

      const response = await request(ctx.app.getHttpServer())
        .get(measuresUrl)
        .set(bearer(user.accessToken))
        .expect(200);

      const items = Array.isArray(response.body)
        ? response.body
        : response.body.items;

      expect(items).toHaveLength(0);
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
