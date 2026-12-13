
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('SQL Injection Security (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;

  let organizationId: string;
  let accessToken: string;

  const sqlInjectionPayloads = [
    "' OR '1'='1",
    "' OR 1=1 --",
    "'; DROP TABLE SemanticModel; --",
    "' UNION SELECT NULL --",
    "admin'--",
  ];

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

  function semanticModelsUrl(): string {
    return `/api/v1/organizations/${organizationId}/semantic-models`;
  }

  function semanticModelUrl(modelId: string): string {
    return `${semanticModelsUrl()}/${modelId}`;
  }

  function authHeader() {
    return bearer(accessToken);
  }

  async function createModel(
    name: string,
    description?: string,
  ) {
    return request(ctx.app.getHttpServer())
      .post(semanticModelsUrl())
      .set(authHeader())
      .send({
        name,
        description,
      });
  }

  describe('POST /semantic-models', () => {
    it('should treat SQL injection payloads in model names as plain text', async () => {
      for (const [index, payload] of sqlInjectionPayloads.entries()) {
        const response = await createModel(
          `SQL Injection Test ${index} ${payload}`,
          'Security test',
        );

        expect(response.status).toBe(201);

        expect(response.body.name).toBe(
          `SQL Injection Test ${index} ${payload}`,
        );

        expect(response.body.id).toEqual(expect.any(String));
      }
    });

    it('should treat SQL injection payloads in descriptions as plain text', async () => {
      for (const [index, payload] of sqlInjectionPayloads.entries()) {
        const description = `Security test ${index}: ${payload}`;

        const response = await createModel(
          `Safe Model ${index}`,
          description,
        );

        expect(response.status).toBe(201);

        expect(response.body.description).toBe(description);
      }
    });
  });

  describe('GET /semantic-models', () => {
    it('should not execute SQL injection payloads stored in model names', async () => {
      const payload = "' OR '1'='1";

      const createdModel = await createModel(
        `Injection Test ${payload}`,
        'Testing SQL injection protection',
      );

      expect(createdModel.status).toBe(201);

      const response = await request(ctx.app.getHttpServer())
        .get(semanticModelsUrl())
        .set(authHeader())
        .expect(200);

      const models = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(models).toHaveLength(1);

      expect(models[0]).toMatchObject({
        id: createdModel.body.id,
        name: `Injection Test ${payload}`,
      });
    });

    it('should not expose additional records through SQL injection-like input', async () => {
      await createModel('First Safe Model', 'First model');
      await createModel('Second Safe Model', 'Second model');

      const response = await request(ctx.app.getHttpServer())
        .get(semanticModelsUrl())
        .query({
          name: "' OR 1=1 --",
        })
        .set(authHeader())
        .expect(200);

      const models = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(models).toHaveLength(2);

      expect(models.map((model: { name: string }) => model.name))
        .toEqual(
          expect.arrayContaining([
            'First Safe Model',
            'Second Safe Model',
          ]),
        );
    });
  });

  describe('GET /semantic-models/:id', () => {
    it('should not execute SQL injection payloads supplied as model IDs', async () => {
      const model = await createModel(
        'Safe Model',
        'Testing model ID injection',
      );

      expect(model.status).toBe(201);

      const maliciousId = `${model.body.id}' OR '1'='1`;

      const response = await request(ctx.app.getHttpServer())
        .get(semanticModelUrl(maliciousId))
        .set(authHeader());

      expect([400, 403, 404]).toContain(response.status);

      expect(response.body).not.toHaveProperty('name', 'Safe Model');
    });
  });

  describe('Database integrity', () => {
    it('should keep the semantic models endpoint functional after injection attempts', async () => {
      for (const [index, payload] of sqlInjectionPayloads.entries()) {
        const response = await createModel(
          `Integrity Test ${index} ${payload}`,
          'Database integrity validation',
        );

        expect(response.status).toBe(201);
      }

      const response = await request(ctx.app.getHttpServer())
        .get(semanticModelsUrl())
        .set(authHeader())
        .expect(200);

      const models = Array.isArray(response.body)
        ? response.body
        : response.body.items ?? response.body.data ?? [];

      expect(models).toHaveLength(sqlInjectionPayloads.length);

      expect(
        models.every(
          (model: { id?: string; name?: string }) =>
            typeof model.id === 'string' &&
            typeof model.name === 'string',
        ),
      ).toBe(true);
    });
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
