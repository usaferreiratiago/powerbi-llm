// test/audit.e2e-spec.ts
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Audit logs (e2e)', () => {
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

  it('GET /audit-logs returns an empty list for a freshly registered organization', async () => {
    // Registration is not an audited action in this API.
    // This test documents that behavior and verifies the endpoint's empty payload.
    const user = await registerUser(ctx.app);

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/audit-logs`)
      .set(bearer(user.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items).toEqual([]);
  });

  it('creating a semantic model adds an audit entry with action and entity', async () => {
    const user = await registerUser(ctx.app);

    const modelRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .send({ name: 'Audited Model' })
      .expect(201);

    const modelId = modelRes.body.id as string;

    // Direct DB verification, scoped to the model that was just created
    const entries = await ctx.prisma.auditLog.findMany({
      where: { organizationId: user.organizationId, entityId: modelId },
    });
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0]).toHaveProperty('action');
    expect(entries[0]).toHaveProperty('entity');

    // API verification — the entry must be visible through the endpoint
    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/audit-logs`)
      .set(bearer(user.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items.length).toBeGreaterThanOrEqual(1);
  });

  it("audit entries are scoped to the caller's organization", async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' });

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/semantic-models`)
      .set(bearer(alice.accessToken))
      .send({ name: 'Alice Model' })
      .expect(201);

    // Bob's organization must not see Alice's audit trail
    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${bob.organizationId}/audit-logs`)
      .set(bearer(bob.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items).toHaveLength(0);
  });
});