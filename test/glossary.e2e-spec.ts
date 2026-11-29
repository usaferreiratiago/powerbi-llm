// test/glossary.e2e-spec.ts
import * as request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Glossary (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;
  let url: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDb(ctx.prisma);
    user = await registerUser(ctx.app);
    url = `/api/v1/organizations/${user.organizationId}/glossary`;
  });

  afterAll(async () => {
    await closeTestApp(ctx);
  });

  it('POST creates a glossary term', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post(url)
      .set(bearer(user.accessToken))
      .send({ term: 'Revenue', definition: 'Money earned' })
      .expect(201);

    expect(res.body).toMatchObject({ term: 'Revenue' });
  });

  it('POST rejects duplicate term within the same org (409)', async () => {
    await request(ctx.app.getHttpServer())
      .post(url)
      .set(bearer(user.accessToken))
      .send({ term: 'Revenue', definition: 'A' })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post(url)
      .set(bearer(user.accessToken))
      .send({ term: 'Revenue', definition: 'B' })
      .expect(409);
  });

  it('PATCH updates the definition', async () => {
    const created = await request(ctx.app.getHttpServer())
      .post(url)
      .set(bearer(user.accessToken))
      .send({ term: 'Gross Margin', definition: 'Old' })
      .expect(201);

    const updated = await request(ctx.app.getHttpServer())
      .patch(`${url}/${created.body.id}`)
      .set(bearer(user.accessToken))
      .send({ definition: 'New' })
      .expect(200);

    expect(updated.body.definition).toBe('New');
  });

  it('DELETE removes the term', async () => {
    const created = await request(ctx.app.getHttpServer())
      .post(url)
      .set(bearer(user.accessToken))
      .send({ term: 'Temp', definition: 'X' })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .delete(`${url}/${created.body.id}`)
      .set(bearer(user.accessToken))
      .expect(200);
  });
});