// test/health.e2e-spec.ts
import * as request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';

describe('Health (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await closeTestApp(ctx);
  });

  it('GET /health/live → 200 ok', async () => {
    const res = await request(ctx.app.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(res.body).toMatchObject({ status: 'ok' });
  });

  it('GET /health/ready → 200 with database up', async () => {
    const res = await request(ctx.app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'up' });
  });
});