import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './utils/app';
import { cleanDb } from './utils/db';
import { registerUser, bearer } from './utils/auth';

describe('Measures (e2e)', () => {
  let ctx: TestContext;
  let user: Awaited<ReturnType<typeof registerUser>>;
  let modelId: string;
  let measuresUrl: string;

  beforeEach(async () => {
    ctx = await createTestApp();

    await cleanDb(ctx.prisma);

    user = await registerUser(ctx.app);

    const modelResponse = await request(ctx.app.getHttpServer())
      .post(
        `/api/v1/organizations/${user.organizationId}/semantic-models`,
      )
      .set(bearer(user.accessToken))
      .send({
        name: 'Measure Host',
      })
      .expect(201);

    expect(modelResponse.body.id).toEqual(expect.any(String));

    modelId = modelResponse.body.id;

    measuresUrl =
      `/api/v1/organizations/${user.organizationId}` +
      `/semantic-models/${modelId}/measures`;
  });

  afterEach(async () => {
    await closeTestApp(ctx);
  });

  async function createMeasure(
    overrides: Record<string, unknown> = {},
  ) {
    const response = await request(ctx.app.getHttpServer())
      .post(measuresUrl)
      .set(bearer(user.accessToken))
      .send({
        name: 'Total Revenue',
        expression: 'SUM(Sales[Amount])',
        ...overrides,
      })
      .expect(201);

    expect(response.body.id).toEqual(expect.any(String));

    return response.body;
  }

  describe('POST /measures', () => {
    it('should create a measure with approval disabled by default', async () => {
      const measure = await createMeasure();

      expect(measure).toMatchObject({
        name: 'Total Revenue',
        expression: 'SUM(Sales[Amount])',
        approved: false,
      });
    });

    it('should return 500 when creating a duplicate measure name', async () => {
      await createMeasure({
        name: 'Duplicate',
      });

      await request(ctx.app.getHttpServer())
        .post(measuresUrl)
        .set(bearer(user.accessToken))
        .send({
          name: 'Duplicate',
          expression: 'X',
        })
        .expect(500);
    });
  });

  describe('POST /measures/import-tmdl', () => {
    const sampleTmdl = `table _measure
\tmeasure 'Gross Margin %' =
\t\t\tDIVIDE(
\t\t\t\t[Gross Margin],
\t\t\t\t[Total Revenue]
\t\t\t)
\t\tformatString: 0.0%
\t\tdisplayFolder: Profitability
\t\tlineageTag: 11111111-2222-3333-4444-555555555555
\t\tannotation Description = "Gross margin ratio over total revenue"
\t\tannotation Synonyms = "GM %, Margin Ratio, Gross Profitability"
\t\tannotation Unit = "percentage"
\t\tannotation Family = "Margin"

\tmeasure 'Net Sales' = SUM(Sales[NetAmount])
\t\tformatString: "$#,0.00"
\t\tannotation Description = "Net sales amount"
\t\tannotation Synonyms = "Net Revenue, Top Line"
`;

    it('should import measures from a multipart _measure.tmdl file upload', async () => {
      const response = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/import-tmdl`)
        .set(bearer(user.accessToken))
        .field('targetTable', '_measure')
        .field('overwriteExisting', 'true')
        .attach('file', Buffer.from(sampleTmdl, 'utf8'), '_measure.tmdl')
        .expect(201);

      expect(response.body).toMatchObject({
        tableName: '_measure',
        totalParsed: 2,
        createdCount: 2,
        updatedCount: 0,
        skippedCount: 0,
      });
      expect(response.body.items).toHaveLength(2);

      const listResponse = await request(ctx.app.getHttpServer())
        .get(measuresUrl)
        .set(bearer(user.accessToken))
        .expect(200);

      const items = Array.isArray(listResponse.body)
        ? listResponse.body
        : listResponse.body.items;

      const grossMargin = items.find(
        (m: { name: string }) => m.name === 'Gross Margin %',
      );
      expect(grossMargin).toBeDefined();
      expect(grossMargin.expression).toContain('DIVIDE(');
      expect(grossMargin.description).toContain(
        'Gross margin ratio over total revenue',
      );
      expect(grossMargin.description).toContain('Format: 0.0%');
      expect(grossMargin.description).toContain('Folder: Profitability');
      expect(grossMargin.synonyms).toEqual([
        'GM %',
        'Margin Ratio',
        'Gross Profitability',
      ]);
      expect(grossMargin.approved).toBe(false);
    });

    it('should import via JSON payload and respect overwriteExisting false', async () => {
      await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/import-tmdl`)
        .set(bearer(user.accessToken))
        .send({
          tmdlContent: sampleTmdl,
          targetTable: '_measure',
          overwriteExisting: true,
        })
        .expect(201);

      const modifiedTmdl = `table _measure
\tmeasure 'Net Sales' = SUM(Sales[NetAmount]) * 2
\t\tannotation Description = "Updated net sales"
\tmeasure 'New Measure' = COUNTROWS(Sales)
`;

      const secondResponse = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/import-tmdl`)
        .set(bearer(user.accessToken))
        .send({
          tmdlContent: modifiedTmdl,
          targetTable: '_measure',
          overwriteExisting: false,
        })
        .expect(201);

      expect(secondResponse.body).toMatchObject({
        totalParsed: 2,
        createdCount: 1,
        updatedCount: 0,
        skippedCount: 1,
      });
    });

    it('should return 400 when neither file nor tmdlContent is provided', async () => {
      await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/import-tmdl`)
        .set(bearer(user.accessToken))
        .send({})
        .expect(400);
    });
  });

  describe('POST /measures/:id/approve', () => {
    it('should approve an existing measure', async () => {
      const measure = await createMeasure();

      const response = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/approve`)
        .set(bearer(user.accessToken))
        .expect(201);

      expect(response.body).toMatchObject({
        id: measure.id,
        approved: true,
      });
    });
  });

  describe('PATCH /measures/:id', () => {
    it('should update an approved measure and revoke its approval', async () => {
      const measure = await createMeasure();

      await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/approve`)
        .set(bearer(user.accessToken))
        .expect(201);

      const updatedExpression = 'SUM(Sales[Amount]) * 1.1';

      const response = await request(ctx.app.getHttpServer())
        .patch(`${measuresUrl}/${measure.id}`)
        .set(bearer(user.accessToken))
        .send({
          expression: updatedExpression,
        })
        .expect(200);

      expect(response.body).toMatchObject({
        id: measure.id,
        expression: updatedExpression,
        approved: false,
      });
    });
  });

  describe('POST /measures/:id/revoke', () => {
    it('should revoke approval from an approved measure', async () => {
      const measure = await createMeasure();

      await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/approve`)
        .set(bearer(user.accessToken))
        .expect(201);

      const response = await request(ctx.app.getHttpServer())
        .post(`${measuresUrl}/${measure.id}/revoke`)
        .set(bearer(user.accessToken))
        .expect(201);

      expect(response.body).toMatchObject({
        id: measure.id,
        approved: false,
      });
    });
  });

  describe('DELETE /measures/:id', () => {
    it('should delete an existing measure and return 204 No Content', async () => {
      const measure = await createMeasure();

      await request(ctx.app.getHttpServer())
        .delete(`${measuresUrl}/${measure.id}`)
        .set(bearer(user.accessToken))
        .expect(204);

      const response = await request(ctx.app.getHttpServer())
        .get(measuresUrl)
        .set(bearer(user.accessToken))
        .expect(200);

      const items = Array.isArray(response.body)
        ? response.body
        : response.body.items;

      expect(items).toHaveLength(0);
    });
  });
});

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
