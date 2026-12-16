import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

async function obtainBearerToken(
  app: INestApplication,
  prisma: PrismaService,
  orgId: string,
): Promise<string> {
  const email = `e2e-dax-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'TestPassword123!';

  // Try standard registration/login endpoints used in NestJS auth modules
  const registerRes = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({
      email,
      password,
      name: 'DAX E2E Tester',
      organizationId: orgId,
    });

  if (registerRes.body?.accessToken) {
    return registerRes.body.accessToken as string;
  }
  if (registerRes.body?.token) {
    return registerRes.body.token as string;
  }

  // Ensure user & membership exist if register route differs
  await prisma.user
    .upsert({
      where: { email },
      update: {},
      create: {
        email,
        name: 'DAX E2E Tester',
        isActive: true,
      },
    })
    .catch(() => undefined);

  const loginRes = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password });

  const token =
    loginRes.body?.accessToken ??
    loginRes.body?.token ??
    loginRes.body?.data?.accessToken;

  if (!token) {
    throw new Error(
      `Unable to obtain Bearer token for e2e tests. Last login status: ${loginRes.status} body: ${JSON.stringify(loginRes.body)}`,
    );
  }

  return token as string;
}

describe('MeasuresImprovedAi & DAX MCP (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let authToken: string;

  let orgId: string;
  let semanticModelId: string;
  let sourceMeasureId: string;
  let createdRecordId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: false,
        transform: true,
      }),
    );
    await app.init();

    prisma = moduleFixture.get<PrismaService>(PrismaService);
    await prisma.$connect();

    const suffix = randomUUID().slice(0, 8);
    const org = await prisma.organization.create({
      data: {
        name: `DAX E2E Org ${suffix}`,
        slug: `dax-e2e-org-${suffix}`,
      },
    });
    orgId = org.id;

    const model = await prisma.semanticModel.create({
      data: {
        organizationId: orgId,
        name: `Sales Semantic Model ${suffix}`,
        description: 'Semantic model for DAX best practices e2e testing',
      },
    });
    semanticModelId = model.id;

    const measure = await prisma.measure.create({
      data: {
        organizationId: orgId,
        semanticModelId,
        name: 'Gross Margin Ratio',
        expression: 'Sales[GrossProfit] / Sales[TotalRevenue]',
        description: 'Ratio of gross profit to revenue',
        businessDefinition: 'Measures gross profitability margin',
        synonyms: ['GM %', 'Profit Margin'],
        approved: true,
      },
    });
    sourceMeasureId = measure.id;

    authToken = await obtainBearerToken(app, prisma, orgId);
  });

  afterAll(async () => {
    if (orgId) {
      await prisma.organization
        .delete({ where: { id: orgId } })
        .catch(() => undefined);
    }
    if (app) {
      await app.close();
    }
  });

  /* ------------------------------------------------------------------------ */
  /* MCP Endpoints                                                            */
  /* ------------------------------------------------------------------------ */

  it('GET /api/v1/measures-improved-ai/mcp/manifest returns MCP server manifest', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/measures-improved-ai/mcp/manifest')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(res.body).toMatchObject({
      name: 'dax-best-practices-mcp',
      protocolVersion: '2024-11-05',
    });
    expect(Array.isArray(res.body.tools)).toBe(true);
    expect(
      res.body.tools.some(
        (t: { name: string }) => t.name === 'improve_organization_measures',
      ),
    ).toBe(true);
  });

  it('GET /api/v1/measures-improved-ai/mcp/tools lists available DAX tools', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/measures-improved-ai/mcp/tools')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(Array.isArray(res.body.tools)).toBe(true);
    expect(res.body.tools.length).toBeGreaterThanOrEqual(2);
  });

  it('POST /api/v1/measures-improved-ai/mcp/rpc handles initialize and analyze_dax_measure', async () => {
    const initRes = await request(app.getHttpServer())
      .post('/api/v1/measures-improved-ai/mcp/rpc')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
      })
      .expect(200);

    expect(initRes.body.jsonrpc).toBe('2.0');
    expect(initRes.body.id).toBe(1);
    expect(initRes.body.result?.serverInfo?.name).toBe('dax-best-practices-mcp');

    const toolRes = await request(app.getHttpServer())
      .post('/api/v1/measures-improved-ai/mcp/rpc')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'analyze_dax_measure',
          arguments: {
            name: 'Net Margin %',
            expression: 'Sales[Profit] / Sales[Revenue]',
          },
        },
      })
      .expect(200);

    const contentText = toolRes.body.result?.content?.[0]?.text;
    expect(typeof contentText).toBe('string');
    const parsed = JSON.parse(contentText);
    expect(parsed.improvedExpression).toContain('DIVIDE(');
    expect(parsed.improvedExpression).toContain('VAR');
    expect(parsed.improvementPercentage).toBeGreaterThan(0);
    expect(parsed.improvementComparison).toContain('--- BEFORE ---');
    expect(parsed.improvementComparison).toContain('--- AFTER');
  });

  it('POST /api/v1/measures-improved-ai/mcp/optimize-measures improves existing Measure records and persists comparison & percentage', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/measures-improved-ai/mcp/optimize-measures')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        organizationId: orgId,
        semanticModelId,
        measureIds: [sourceMeasureId],
        overwriteExisting: true,
      })
      .expect(200);

    expect(res.body.organizationId).toBe(orgId);
    expect(res.body.processedCount).toBe(1);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.items[0]).toMatchObject({
      sourceMeasureId,
      name: 'Gross Margin Ratio',
    });
    expect(res.body.items[0].improvementPercentage).toBeGreaterThan(0);
    expect(res.body.items[0].improvementComparison).toContain(
      'Gross Margin Ratio',
    );
    expect(res.body.items[0].description).toContain('DAX-');
  });

  /* ------------------------------------------------------------------------ */
  /* CRUD Endpoints                                                           */
  /* ------------------------------------------------------------------------ */

  it('POST /api/v1/measures-improved-ai creates a new improved measure record', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/measures-improved-ai')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        organizationId: orgId,
        semanticModelId,
        sourceMeasureId,
        name: 'Custom Optimized Margin',
        expression:
          'VAR _Profit = SUM(Sales[GrossProfit])\nVAR _Rev = SUM(Sales[TotalRevenue])\nRETURN\n    DIVIDE(_Profit, _Rev, 0)',
        description:
          'Replaced division operator with DIVIDE() and added VAR/RETURN.',
        businessDefinition: 'Optimized margin calculation',
        synonyms: ['Opt Margin'],
        approved: false,
        improvementComparison: 'Before: a / b -> After: DIVIDE(a, b, 0)',
        improvementPercentage: 35,
      })
      .expect(201);

    expect(res.body.id).toBeDefined();
    expect(res.body.name).toBe('Custom Optimized Margin');
    expect(res.body.improvementPercentage).toBe(35);
    createdRecordId = res.body.id;
  });

  it('GET /api/v1/measures-improved-ai lists improved measures for the organization', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/measures-improved-ai')
      .set('Authorization', `Bearer ${authToken}`)
      .query({ organizationId: orgId, semanticModelId })
      .expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(2);
  });

  it('GET /api/v1/measures-improved-ai/:id retrieves a single improved measure', async () => {
    expect(createdRecordId).toBeDefined();
    const res = await request(app.getHttpServer())
      .get(`/api/v1/measures-improved-ai/${createdRecordId}`)
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(res.body.id).toBe(createdRecordId);
    expect(res.body.name).toBe('Custom Optimized Margin');
  });

  it('PATCH /api/v1/measures-improved-ai/:id updates an improved measure', async () => {
    expect(createdRecordId).toBeDefined();
    const res = await request(app.getHttpServer())
      .patch(`/api/v1/measures-improved-ai/${createdRecordId}`)
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        approved: true,
        improvementPercentage: 42,
        description: 'Approved after DAX performance review.',
      })
      .expect(200);

    expect(res.body.id).toBe(createdRecordId);
    expect(res.body.approved).toBe(true);
    expect(res.body.improvementPercentage).toBe(42);
    expect(res.body.description).toBe('Approved after DAX performance review.');
  });

  it('DELETE /api/v1/measures-improved-ai/:id deletes an improved measure and returns 404 on subsequent fetch', async () => {
    expect(createdRecordId).toBeDefined();
    await request(app.getHttpServer())
      .delete(`/api/v1/measures-improved-ai/${createdRecordId}`)
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/measures-improved-ai/${createdRecordId}`)
      .set('Authorization', `Bearer ${authToken}`)
      .expect(404);
  });
});

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */