// test/health.e2e-spec.ts

import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';

describe('Health (e2e)', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  describe('GET /health/live', () => {
    it('should return 200 when the application is running', async () => {
      const res = await request(ctx.app.getHttpServer())
        .get('/health/live')
        .expect(200);

      expect(res.body).toMatchObject({
        status: 'ok',
      });
    });
  });

  describe('GET /health/ready', () => {
    it('should return 200 when the application and database are ready', async () => {
      const res = await request(ctx.app.getHttpServer())
        .get('/health/ready')
        .expect(200);

      expect(res.body).toMatchObject({
        status: 'ok',
        database: 'up',
      });
    });
  });
});