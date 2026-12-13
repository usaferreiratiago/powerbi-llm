import {
  BadRequestException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { TmdlCompareModule } from '../src/tmdlcompare/tmdlcompare.module';

describe('TmdlCompareController (e2e)', () => {
  let app: INestApplication;
  const basePath = '/api/v1/tmdl-compare';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [TmdlCompareModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  const postCompare = (payload: Record<string, unknown>) =>
    request(app.getHttpServer()).post(basePath).send(payload);

  it('compares original vs. AI-enriched TMDL files and detects description, annotation, and glossary improvements', async () => {
    const originalTmdl = [
      'table FactOrders',
      '\tcolumn OrderAmount',
      '\t\tdataType: double',
      '\tmeasure OrderSum = SUM(FactOrders[OrderAmount])',
      '\t\tformatString: #,0.00',
    ].join('\n');

    const enrichedTmdl = [
      'table FactOrders',
      '\tdescription: "Fact table containing completed customer sales transactions and net revenue."',
      '\tannotation GovernanceTier = "Certified"',
      '\tcolumn OrderAmount',
      '\t\tdataType: double',
      '\t\tdescription: "Gross transaction amount in reporting currency before discounts."',
      '\tmeasure OrderSum = SUM(FactOrders[OrderAmount])',
      '\t\tdescription: "Total recognized Net Revenue across active orders."',
      '\t\tformatString: #,0.00',
      '\t\tannotation GlossaryTerm = "Net Revenue"',
    ].join('\n');

    const response = await postCompare({
      organizationId: 'org-123',
      semanticModelId: 'model-456',
      includeUnchanged: false,
      originalFiles: [
        {
          fileName: 'tables/FactOrders.tmdl',
          content: originalTmdl,
        },
      ],
      enrichedFiles: [
        {
          fileName: 'tables/FactOrders.tmdl',
          content: enrichedTmdl,
        },
      ],
      glossaryTerms: [
        {
          id: 'term-net-revenue',
          term: 'Net Revenue',
          definition: 'Total revenue after returns, allowances, and discounts.',
          synonyms: ['Net Sales'],
        },
        {
          id: 'term-churn',
          term: 'Customer Churn',
          definition: 'Percentage of customers lost over a given period.',
          synonyms: ['Churn Rate'],
        },
      ],
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      organizationId: 'org-123',
      semanticModelId: 'model-456',
      totals: {
        filesCompared: 1,
        objectsEvaluated: 3,
        objectsImproved: 3,
        objectsAdded: 0,
        objectsRemoved: 0,
        descriptionsAddedOrImproved: 3,
        glossaryTermsEvaluated: 2,
        glossaryTermsMatched: 1,
        glossaryTermsNewlyCovered: 1,
      },
    });

    expect(Array.isArray(response.body.overallHighlights)).toBe(true);
    expect(response.body.overallHighlights.length).toBeGreaterThan(0);

    expect(response.body.glossarySummary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          term: 'Net Revenue',
          presentInOriginal: false,
          presentInEnriched: true,
          newlyCoveredByEnrichment: true,
        }),
        expect.objectContaining({
          term: 'Customer Churn',
          presentInOriginal: false,
          presentInEnriched: false,
          newlyCoveredByEnrichment: false,
        }),
      ]),
    );

    expect(response.body.files).toHaveLength(1);
    const fileResult = response.body.files[0];
    expect(fileResult.fileName).toBe('tables/FactOrders.tmdl');
    expect(fileResult.status).toBe('compared');
    expect(fileResult.summary).toMatchObject({
      totalObjects: 3,
      improvedObjects: 3,
      objectsWithNewDescription: 3,
      glossaryTermsMatched: 1,
      glossaryTermsNewlyCovered: 1,
    });
    expect(fileResult.unifiedDiff).toContain('--- tables/FactOrders.tmdl');
    expect(fileResult.unifiedDiff).toContain('+++ tables/FactOrders.tmdl');
    expect(fileResult.unifiedDiff).toContain('+ \tdescription:');

    const measureImprovement = fileResult.objects.find(
      (obj: { kind: string; name: string }) =>
        obj.kind === 'measure' && obj.name === 'OrderSum',
    );
    expect(measureImprovement).toBeDefined();
    expect(measureImprovement).toMatchObject({
      status: 'improved',
      originalDescription: null,
      descriptionImproved: true,
      matchedGlossaryTerms: ['Net Revenue'],
    });
    expect(measureImprovement.enrichedDescription).toContain('Net Revenue');
    expect(measureImprovement.addedAnnotations).toMatchObject({
      GlossaryTerm: 'Net Revenue',
    });
  });

  it('filters out unchanged objects by default and includes them when includeUnchanged is true', async () => {
    const baseTmdl = [
      'table Calendar',
      '\tdescription: "Standard date dimension."',
      '\tcolumn Date',
      '\t\tdataType: dateTime',
      '\t\tdescription: "Calendar day."',
    ].join('\n');

    const unchangedDefaultRes = await postCompare({
      originalFiles: [{ fileName: 'tables/Calendar.tmdl', content: baseTmdl }],
      enrichedFiles: [{ fileName: 'tables/Calendar.tmdl', content: baseTmdl }],
    });

    expect(unchangedDefaultRes.status).toBe(200);
    expect(unchangedDefaultRes.body.totals.objectsUnchanged).toBe(2);
    expect(unchangedDefaultRes.body.files[0].objects).toEqual([]);

    const includedRes = await postCompare({
      includeUnchanged: true,
      originalFiles: [{ fileName: 'tables/Calendar.tmdl', content: baseTmdl }],
      enrichedFiles: [{ fileName: 'tables/Calendar.tmdl', content: baseTmdl }],
    });

    expect(includedRes.status).toBe(200);
    expect(includedRes.body.files[0].objects).toHaveLength(2);
    expect(
      includedRes.body.files[0].objects.every(
        (o: { status: string }) => o.status === 'unchanged',
      ),
    ).toBe(true);
  });

  it('handles added and removed TMDL files across original and enriched sets', async () => {
    const res = await postCompare({
      originalFiles: [
        {
          fileName: 'tables/LegacyTable.tmdl',
          content: 'table LegacyTable\n\tcolumn Id\n\t\tdataType: int64',
        },
      ],
      enrichedFiles: [
        {
          fileName: 'tables/NewEnrichedTable.tmdl',
          content:
            'table NewEnrichedTable\n\tdescription: "Newly added table with business context."',
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body.totals.filesCompared).toBe(2);
    expect(res.body.totals.objectsAdded).toBe(1);
    expect(res.body.totals.objectsRemoved).toBe(2);

    const statuses = res.body.files.map(
      (f: { fileName: string; status: string }) => [f.fileName, f.status],
    );
    expect(statuses).toEqual(
      expect.arrayContaining([
        ['tables/LegacyTable.tmdl', 'removed'],
        ['tables/NewEnrichedTable.tmdl', 'added'],
      ]),
    );
  });

  it('rejects invalid payloads when required file arrays are missing or malformed', async () => {
    const emptyFilesRes = await postCompare({
      originalFiles: [],
      enrichedFiles: [],
    });

    expect(emptyFilesRes.status).toBe(400);

    const missingRequiredFieldsRes = await postCompare({
      originalFiles: [{ fileName: '' }],
      enrichedFiles: [],
    });

    expect(missingRequiredFieldsRes.status).toBe(400);
  });

  it('exposes BadRequestException class cleanly for test assertions', () => {
    expect(new BadRequestException('Invalid').getStatus()).toBe(400);
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
