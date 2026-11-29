// test/organizations.e2e-spec.ts
import * as request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Organizations (e2e)', () => {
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

  it('GET /organizations lists only the caller\'s organizations', async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    await registerUser(ctx.app, { email: 'bob@test.com' });

    const res = await request(ctx.app.getHttpServer())
      .get('/api/v1/organizations')
      .set(bearer(alice.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(alice.organizationId);
  });

  it('GET /organizations/:id returns the org for a member', async () => {
    const alice = await registerUser(ctx.app);

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}`)
      .set(bearer(alice.accessToken))
      .expect(200);

    expect(res.body.id).toBe(alice.organizationId);
  });

  it('GET /organizations/:id rejects non-members (403 or 404)', async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' });

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}`)
      .set(bearer(bob.accessToken));

    expect([403, 404]).toContain(res.status);
  });

  it('GET /organizations/:id returns 404 for unknown id', async () => {
    const alice = await registerUser(ctx.app);

    await request(ctx.app.getHttpServer())
      .get('/api/v1/organizations/00000000-0000-0000-0000-000000000000')
      .set(bearer(alice.accessToken))
      .expect(404);
  });

  it('GET /organizations/:id/members lists at least the owner', async () => {
    const alice = await registerUser(ctx.app);

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}/members`)
      .set(bearer(alice.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0].role).toBe('OWNER');
  });
});