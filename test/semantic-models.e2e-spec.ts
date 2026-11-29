// test/semantic-models.e2e-spec.ts
import * as request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Semantic Models (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDb(ctx.prisma);
    user = await registerUser(ctx.app);
  });

  afterAll(async () => {
    await closeTestApp(ctx);
  });

  async function createModel(overrides: Record<string, unknown> = {}) {
    const res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .send({ name: 'Sales Model', description: 'Core sales', ...overrides })
      .expect(201);
    return res.body;
  }

  it('POST creates a semantic model in DRAFT', async () => {
    const model = await createModel();
    expect(model).toMatchObject({ name: 'Sales Model', status: 'DRAFT' });
    expect(model.id).toEqual(expect.any(String));
  });

  it('POST rejects duplicate name within the same org (409)', async () => {
    await createModel({ name: 'Duplicate' });

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .send({ name: 'Duplicate' })
      .expect(409);
  });

  it('GET list returns items', async () => {
    await createModel({ name: 'A' });
    await createModel({ name: 'B' });

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items).toHaveLength(2);
  });

  it('GET /:id returns the model', async () => {
    const model = await createModel({ name: 'Detail' });

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/semantic-models/${model.id}`)
      .set(bearer(user.accessToken))
      .expect(200);

    expect(res.body.id).toBe(model.id);
  });

  it('GET /:id returns 404 for unknown id', async () => {
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/semantic-models/00000000-0000-0000-0000-000000000000`)
      .set(bearer(user.accessToken))
      .expect(404);
  });

  it('PATCH updates fields', async () => {
    const model = await createModel({ name: 'Old' });

    const res = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/organizations/${user.organizationId}/semantic-models/${model.id}`)
      .set(bearer(user.accessToken))
      .send({ description: 'New description' })
      .expect(200);

    expect(res.body.description).toBe('New description');
  });

  it('POST /:id/approve transitions status to APPROVED', async () => {
    const model = await createModel({ name: 'Approve Me' });

    const res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models/${model.id}/approve`)
      .set(bearer(user.accessToken))
      .expect(201);

    expect(res.body.status).toBe('APPROVED');
  });

  it('GET /:id/llm-context is reachable for members', async () => {
    const model = await createModel({ name: 'LLM' });

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/semantic-models/${model.id}/llm-context`)
      .set(bearer(user.accessToken))
      .expect(200);

    expect(res.body).toBeDefined();
  });

  it('DELETE removes the model', async () => {
    const model = await createModel({ name: 'To Delete' });

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/organizations/${user.organizationId}/semantic-models/${model.id}`)
      .set(bearer(user.accessToken))
      .expect(200);

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/semantic-models/${model.id}`)
      .set(bearer(user.accessToken))
      .expect(404);
  });
});