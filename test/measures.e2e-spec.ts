// test/measures.e2e-spec.ts
import * as request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Measures (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;
  let modelId: string;
  let measuresUrl: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDb(ctx.prisma);
    user = await registerUser(ctx.app);

    const modelRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .send({ name: 'Measure Host' })
      .expect(201);

    modelId = modelRes.body.id;
    measuresUrl = `/api/v1/organizations/${user.organizationId}/semantic-models/${modelId}/measures`;
  });

  afterAll(async () => {
    await closeTestApp(ctx);
  });

  async function createMeasure(overrides: Record<string, unknown> = {}) {
    const res = await request(ctx.app.getHttpServer())
      .post(measuresUrl)
      .set(bearer(user.accessToken))
      .send({
        name: 'Total Revenue',
        expression: 'SUM(Sales[Amount])',
        ...overrides,
      })
      .expect(201);
    return res.body;
  }

  it('POST creates an unapproved measure', async () => {
    const m = await createMeasure();
    expect(m).toMatchObject({ name: 'Total Revenue', approved: false });
  });

  it('POST rejects duplicate name in the same model (409)', async () => {
    await createMeasure({ name: 'Duplicate' });
    await request(ctx.app.getHttpServer())
      .post(measuresUrl)
      .set(bearer(user.accessToken))
      .send({ name: 'Duplicate', expression: 'X' })
      .expect(409);
  });

  it('POST /:id/approve marks the measure approved', async () => {
    const m = await createMeasure();

    const res = await request(ctx.app.getHttpServer())
      .post(`${measuresUrl}/${m.id}/approve`)
      .set(bearer(user.accessToken))
      .expect(201);

    expect(res.body.approved).toBe(true);
  });

  it('PATCH on an approved measure revokes approval (business rule)', async () => {
    const m = await createMeasure();

    await request(ctx.app.getHttpServer())
      .post(`${measuresUrl}/${m.id}/approve`)
      .set(bearer(user.accessToken))
      .expect(201);

    const patched = await request(ctx.app.getHttpServer())
      .patch(`${measuresUrl}/${m.id}`)
      .set(bearer(user.accessToken))
      .send({ expression: 'SUM(Sales[Amount]) * 1.1' })
      .expect(200);

    expect(patched.body.approved).toBe(false);
    expect(patched.body.expression).toBe('SUM(Sales[Amount]) * 1.1');
  });

  it('POST /:id/revoke clears approval', async () => {
    const m = await createMeasure();
    await request(ctx.app.getHttpServer())
      .post(`${measuresUrl}/${m.id}/approve`)
      .set(bearer(user.accessToken))
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .post(`${measuresUrl}/${m.id}/revoke`)
      .set(bearer(user.accessToken))
      .expect(201);

    expect(res.body.approved).toBe(false);
  });

  it('DELETE removes the measure', async () => {
    const m = await createMeasure();

    await request(ctx.app.getHttpServer())
      .delete(`${measuresUrl}/${m.id}`)
      .set(bearer(user.accessToken))
      .expect(200);

    const list = await request(ctx.app.getHttpServer())
      .get(measuresUrl)
      .set(bearer(user.accessToken))
      .expect(200);

    const items = Array.isArray(list.body) ? list.body : list.body.items;
    expect(items).toHaveLength(0);
  });
});