// test/multi-tenancy.e2e-spec.ts
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';

describe('Multi-tenancy isolation (e2e)', () => {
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

  it("user B cannot access user A's semantic models", async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' });

    const created = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/semantic-models`)
      .set(bearer(alice.accessToken))
      .send({ name: 'Alice Secret' })
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}/semantic-models/${created.body.id}`)
      .set(bearer(bob.accessToken));

    expect([403, 404]).toContain(res.status);
  });

  it("user B cannot list user A's glossary", async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' });

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}/glossary`)
      .set(bearer(bob.accessToken));

    expect([403, 404]).toContain(res.status);
  });

  it("user B cannot approve user A's measures", async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' });

    const model = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/semantic-models`)
      .set(bearer(alice.accessToken))
      .send({ name: 'Host' })
      .expect(201);

    const measure = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/semantic-models/${model.body.id}/measures`)
      .set(bearer(alice.accessToken))
      .send({ name: 'M1', expression: 'SUM(X)' })
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .post(
        `/api/v1/organizations/${alice.organizationId}/semantic-models/${model.body.id}/measures/${measure.body.id}/approve`,
      )
      .set(bearer(bob.accessToken));

    expect([403, 404]).toContain(res.status);
  });

  it("user B's list of organizations does not include user A's", async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' });
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' });

    const res = await request(ctx.app.getHttpServer())
      .get('/api/v1/organizations')
      .set(bearer(bob.accessToken))
      .expect(200);

    const items = Array.isArray(res.body) ? res.body : res.body.items;
    const ids = items.map((o: { id: string }) => o.id);
    expect(ids).not.toContain(alice.organizationId);
  });
});
