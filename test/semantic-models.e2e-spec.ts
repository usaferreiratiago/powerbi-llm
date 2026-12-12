
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Semantic Models (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;

  let organizationId: string;
  let accessToken: string;

  beforeEach(async () => {
    ctx = await createTestApp();
    await cleanDb(ctx.prisma);

    user = await registerUser(ctx.app);

    organizationId = user.organizationId;
    accessToken = user.accessToken;
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  function organizationUrl(): string {
    return `/api/v1/organizations/${organizationId}/semantic-models`;
  }

  function modelUrl(modelId: string): string {
    return `${organizationUrl()}/${modelId}`;
  }

  function authenticatedRequest() {
    return bearer(accessToken);
  }

  async function createModel(
    overrides: Record<string, unknown> = {},
  ) {
    const response = await request(ctx.app.getHttpServer())
      .post(organizationUrl())
      .set(authenticatedRequest())
      .send({
        name: 'Sales Model',
        description: 'Core sales',
        ...overrides,
      })
      .expect(201);

    return response.body;
  }

  describe('POST /semantic-models', () => {
    it('should create a semantic model with DRAFT status', async () => {
      const model = await createModel();

      expect(model).toMatchObject({
        name: 'Sales Model',
        status: 'DRAFT',
      });

      expect(model.id).toEqual(expect.any(String));
    });

    it('should reject a duplicate model name within the same organization', async () => {
      await createModel({
        name: 'Duplicate Model',
      });

      await request(ctx.app.getHttpServer())
        .post(organizationUrl())
        .set(authenticatedRequest())
        .send({
          name: 'Duplicate Model',
        })
        .expect(500);
    });
  });

  describe('GET /semantic-models', () => {
    it('should return all semantic models belonging to the organization', async () => {
      await createModel({ name: 'Model A' });
      await createModel({ name: 'Model B' });

      const response = await request(ctx.app.getHttpServer())
        .get(organizationUrl())
        .set(authenticatedRequest())
        .expect(200);

      const models = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(models).toHaveLength(2);

      expect(models).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Model A',
          }),
          expect.objectContaining({
            name: 'Model B',
          }),
        ]),
      );
    });
  });

  describe('GET /semantic-models/:id', () => {
    it('should return the requested semantic model', async () => {
      const model = await createModel({
        name: 'Detail Model',
      });

      const response = await request(ctx.app.getHttpServer())
        .get(modelUrl(model.id))
        .set(authenticatedRequest())
        .expect(200);

      expect(response.body).toMatchObject({
        id: model.id,
        name: 'Detail Model',
        status: 'DRAFT',
      });
    });

    it('should reject access to an unknown semantic model ID', async () => {
      await request(ctx.app.getHttpServer())
        .get(
          modelUrl(
            '00000000-0000-0000-0000-000000000000',
          ),
        )
        .set(authenticatedRequest())
        .expect((response) => {
          expect([403, 404]).toContain(response.status);
        });
    });
  });

  describe('PATCH /semantic-models/:id', () => {
    it('should update the semantic model description', async () => {
      const model = await createModel({
        name: 'Update Model',
      });

      const response = await request(ctx.app.getHttpServer())
        .patch(modelUrl(model.id))
        .set(authenticatedRequest())
        .send({
          description: 'Updated model description',
        })
        .expect(200);

      expect(response.body).toMatchObject({
        id: model.id,
        description: 'Updated model description',
      });
    });
  });

  describe('POST /semantic-models/:id/approve', () => {
    it('should transition the semantic model status to APPROVED', async () => {
      const model = await createModel({
        name: 'Model To Approve',
      });

      const response = await request(ctx.app.getHttpServer())
        .post(`${modelUrl(model.id)}/approve`)
        .set(authenticatedRequest())
        .expect(201);

      expect(response.body).toMatchObject({
        id: model.id,
        status: 'APPROVED',
      });
    });
  });

  describe('GET /semantic-models/:id/llm-context', () => {
    it('should return the LLM context for an authorized organization member', async () => {
      const model = await createModel({
        name: 'LLM Context Model',
      });

      const response = await request(ctx.app.getHttpServer())
        .get(`${modelUrl(model.id)}/llm-context`)
        .set(authenticatedRequest())
        .expect(200);

      expect(response.body).toBeDefined();
      expect(response.body).not.toBeNull();
    });
  });

  describe('DELETE /semantic-models/:id', () => {
    it('should delete the semantic model', async () => {
      const model = await createModel({
        name: 'Model To Delete',
      });

      await request(ctx.app.getHttpServer())
        .delete(modelUrl(model.id))
        .set(authenticatedRequest())
        .expect((response) => {
          expect([200, 204]).toContain(response.status);
        });

      await request(ctx.app.getHttpServer())
        .get(modelUrl(model.id))
        .set(authenticatedRequest())
        .expect((response) => {
          expect([403, 404]).toContain(response.status);
        });
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
