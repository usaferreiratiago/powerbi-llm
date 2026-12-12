import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import request from 'supertest';
import { TestContext, closeTestApp, createTestApp } from './utils/app';
import { bearer, registerUser } from './utils/auth';
import { cleanDb } from './utils/db';

describe('GoldenQuestionsController (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDb(ctx.prisma);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await closeTestApp(ctx);
  });

  it('seeds golden questions from CSV on first list, supports create/edit/delete, and persists in database', async () => {
    const user = await registerUser(ctx.app);
    const baseUrl = `/api/v1/organizations/${user.organizationId}/golden-questions`;

    const initialListRes = await request(ctx.app.getHttpServer())
      .get(baseUrl)
      .set(bearer(user.accessToken))
      .expect(200);

    expect(initialListRes.body).toHaveLength(5);
    expect(initialListRes.body[0]).toMatchObject({
      category: 'KPIs & Metrics',
      question: 'What is the total Net Revenue for the current fiscal year?',
      priority: 'MEDIUM',
      targetTables: ['FactSales'],
      targetMeasures: ['NetRevenue'],
    });

    const createRes = await request(ctx.app.getHttpServer())
      .post(baseUrl)
      .set(bearer(user.accessToken))
      .send({
        category: 'Retention',
        question: 'What is the monthly net dollar retention rate?',
        expectedAnswerHint:
          'Compare ending recurring revenue plus expansion minus churn.',
        targetTables: ['FactSubscriptions'],
        targetMeasures: ['NetDollarRetention'],
        tags: ['retention', 'nrr'],
        priority: 'CRITICAL',
      })
      .expect(201);

    const createdId = createRes.body.id as string;
    expect(createdId).toBeTruthy();
    expect(createRes.body.priority).toBe('CRITICAL');

    const patchRes = await request(ctx.app.getHttpServer())
      .patch(`${baseUrl}/${createdId}`)
      .set(bearer(user.accessToken))
      .send({
        question: 'What is the quarterly net dollar retention rate?',
        priority: 'HIGH',
      })
      .expect(200);

    expect(patchRes.body.question).toBe(
      'What is the quarterly net dollar retention rate?',
    );
    expect(patchRes.body.priority).toBe('HIGH');

    const persisted = await ctx.prisma.goldenQuestion.findUnique({
      where: { id: createdId },
    });
    expect(persisted?.question).toBe(
      'What is the quarterly net dollar retention rate?',
    );

    await request(ctx.app.getHttpServer())
      .delete(`${baseUrl}/${createdId}`)
      .set(bearer(user.accessToken))
      .expect(204);

    await request(ctx.app.getHttpServer())
      .get(`${baseUrl}/${createdId}`)
      .set(bearer(user.accessToken))
      .expect(404);
  });

  it('evaluates a golden question with AI context and persists the evaluation result', async () => {
    const user = await registerUser(ctx.app);
    const baseUrl = `/api/v1/organizations/${user.organizationId}/golden-questions`;

    const listRes = await request(ctx.app.getHttpServer())
      .get(baseUrl)
      .set(bearer(user.accessToken))
      .expect(200);

    const targetQuestion = listRes.body[0] as { id: string };

    const evalRes = await request(ctx.app.getHttpServer())
      .post(`${baseUrl}/${targetQuestion.id}/evaluate`)
      .set(bearer(user.accessToken))
      .send({
        useAi: false,
        additionalContext: 'Validate against FiscalYear table in Fabric.',
      })
      .expect(200);

    expect(evalRes.body.lastAiAnswer).toContain('NetRevenue');
    expect(evalRes.body.lastAiProvider).toBeTruthy();
    expect(evalRes.body.lastAiEvaluatedAt).toBeTruthy();
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
