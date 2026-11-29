// test/audit.e2e-spec.ts
import * as request from 'supertest';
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

  it('registering a user produces at least one audit entry', async () => {
    const user = await registerUser(ctx.app);

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/audit-logs`)
      .set(bearer(user.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0]).toHaveProperty('action');
    expect(items[0]).toHaveProperty('entity');
  });

  it('creating a semantic model adds an audit entry', async () => {
    const user = await registerUser(ctx.app);
    const before = await ctx.prisma.auditLog.count();

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .send({ name: 'Audited Model' })
      .expect(201);

    const after = await ctx.prisma.auditLog.count();
    expect(after).toBeGreaterThan(before);
  });
});