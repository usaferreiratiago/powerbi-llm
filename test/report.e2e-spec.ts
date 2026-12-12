import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { FABRIC_SCHEMA_URLS } from '../src/report/dto/report.dto';
import { ReportModule } from '../src/report/report.module';

describe('ReportController (e2e)', () => {
  let app: INestApplication;
  const endpoint = '/api/v1/reports/generate';
  const originalOpenAiKey = process.env.OPENAI_API_KEY;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ReportModule],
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

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalOpenAiKey === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = originalOpenAiKey;
    }
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  const postGenerate = (payload: Record<string, unknown>) =>
    request(app.getHttpServer()).post(endpoint).send(payload);

  it('generates a Microsoft Fabric dashboard layout from TMDL metadata with KPI visuals and bookmarks', async () => {
    const sampleTmdl = [
      'table FactSales',
      '\tdescription: "Customer order transactions and recognized revenue."',
      '\tcolumn OrderDate',
      '\t\tdataType: dateTime',
      '\tcolumn Region',
      '\t\tdataType: string',
      '\tmeasure NetRevenue = SUM(FactSales[NetAmount])',
      '\t\tdescription: "Total net revenue after discounts."',
      '\tmeasure OrderCount = COUNT(FactSales[OrderId])',
      '\t\tdescription: "Total number of orders."',
    ].join('\n');

    const response = await postGenerate({
      prompt:
        'Build an executive dashboard showing NetRevenue and OrderCount trend over OrderDate and by Region.',
      organizationId: 'org-001',
      semanticModelId: 'model-001',
      useAi: false,
      includeBookmarks: true,
      tmdlFiles: [
        {
          fileName: 'tables/FactSales.tmdl',
          content: sampleTmdl,
        },
      ],
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      artifactType: 'dashboard',
      reportName: 'FactSales Dashboard',
      organizationId: 'org-001',
      semanticModelId: 'model-001',
      aiUsed: false,
      definitionProperties: {
        $schema: FABRIC_SCHEMA_URLS.reportDefinitionProperties,
        version: '2.0.0',
        reportName: 'FactSales Dashboard',
        artifactType: 'dashboard',
        generatedByAi: false,
        semanticModel: {
          $schema: FABRIC_SCHEMA_URLS.semanticModelDefinitionProperties,
          semanticModelId: 'model-001',
          tablesReferenced: ['FactSales'],
          measuresReferenced: [
            'FactSales[NetRevenue]',
            'FactSales[OrderCount]',
          ],
          columnsReferenced: ['FactSales[OrderDate]', 'FactSales[Region]'],
        },
      },
      pagesMetadata: {
        $schema: FABRIC_SCHEMA_URLS.pagesMetadata,
        pageOrder: ['ReportSection1'],
        activePageName: 'ReportSection1',
        defaultDisplayOption: 'FitToPage',
      },
    });

    expect(response.body.pages).toHaveLength(1);
    const overviewPage = response.body.pages[0];
    expect(overviewPage).toMatchObject({
      $schema: FABRIC_SCHEMA_URLS.page,
      name: 'ReportSection1',
      displayName: 'Executive Overview',
      width: 1280,
      height: 720,
      displayOption: 'FitToPage',
    });

    expect(overviewPage.visualContainers.length).toBe(5);
    expect(overviewPage.visualContainers[0]).toMatchObject({
      $schema: FABRIC_SCHEMA_URLS.visualContainer,
      name: 'visual_kpi_1',
      visual: {
        visualType: 'kpi',
        title: 'NetRevenue',
      },
    });

    const mainChart = overviewPage.visualContainers.find(
      (vc: { name: string }) => vc.name === 'visual_main_chart',
    );
    expect(mainChart).toBeDefined();
    expect(mainChart.visual.visualType).toBe('lineChart');

    expect(response.body.bookmarks).toHaveLength(1);
    expect(response.body.bookmarks[0]).toMatchObject({
      $schema: FABRIC_SCHEMA_URLS.bookmark,
      displayName: 'Dashboard Default View',
      explorationState: {
        activeSection: 'ReportSection1',
      },
    });
  });

  it('generates a multi-page analytical report layout and omits bookmarks when includeBookmarks is false', async () => {
    const sampleTmdl = [
      'table ProductMetrics',
      '\tcolumn Category',
      '\t\tdataType: string',
      '\tmeasure GrossMargin = SUM(ProductMetrics[Margin])',
      '\tmeasure ReturnRate = AVERAGE(ProductMetrics[Returns])',
    ].join('\n');

    const response = await postGenerate({
      prompt: 'Generate an analytical breakdown of product margins and returns.',
      artifactType: 'report',
      reportName: 'Product Margin Analysis',
      useAi: false,
      includeBookmarks: false,
      tmdlFiles: [
        {
          fileName: 'tables/ProductMetrics.tmdl',
          content: sampleTmdl,
        },
      ],
    });

    expect(response.status).toBe(200);
    expect(response.body.artifactType).toBe('report');
    expect(response.body.reportName).toBe('Product Margin Analysis');
    expect(response.body.bookmarks).toEqual([]);
    expect(response.body.pages).toHaveLength(2);
    expect(response.body.pagesMetadata.pageOrder).toEqual([
      'ReportSection1',
      'ReportSection2',
    ]);
    expect(response.body.pages[0].visualContainers[0].visual.visualType).toBe(
      'card',
    );
  });

  it('uses AI layout planner output when useAi is true and OPENAI_API_KEY is configured', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-report-generator-key';

    const aiPlanPayload = {
      reportName: 'AI Sales Executive View',
      summary: 'AI-planned two-visual executive layout.',
      pages: [
        {
          displayName: 'Revenue Pulse',
          visuals: [
            {
              title: 'Total Revenue KPI',
              visualType: 'kpi',
              table: 'Sales',
              measures: ['TotalRevenue'],
              categories: [],
            },
            {
              title: 'Revenue by Channel',
              visualType: 'clusteredColumnChart',
              table: 'Sales',
              measures: ['TotalRevenue'],
              categories: ['Channel'],
            },
          ],
        },
      ],
    };

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(aiPlanPayload) } }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await postGenerate({
      prompt: 'Create a revenue dashboard by channel.',
      artifactType: 'dashboard',
      useAi: true,
      tmdlFiles: [
        {
          fileName: 'tables/Sales.tmdl',
          content:
            'table Sales\n\tcolumn Channel\n\t\tdataType: string\n\tmeasure TotalRevenue = SUM(Sales[Amount])',
        },
      ],
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      aiUsed: true,
      reportName: 'AI Sales Executive View',
      summary: 'AI-planned two-visual executive layout.',
      definitionProperties: {
        generatedByAi: true,
      },
    });
    expect(response.body.pages).toHaveLength(1);
    expect(response.body.pages[0].displayName).toBe('Revenue Pulse');
    expect(response.body.pages[0].visualContainers).toHaveLength(2);
    expect(response.body.pages[0].visualContainers[1].visual).toMatchObject({
      title: 'Revenue by Channel',
      visualType: 'clusteredColumnChart',
      queryBindings: {
        measures: [{ table: 'Sales', field: 'TotalRevenue', role: 'value' }],
        categories: [{ table: 'Sales', field: 'Channel', role: 'axis' }],
      },
    });
  });

  it('rejects invalid payloads when prompt is missing, empty, or contains unknown fields', async () => {
    const missingPromptRes = await postGenerate({
      artifactType: 'dashboard',
    });
    expect(missingPromptRes.status).toBe(400);

    const blankPromptRes = await postGenerate({
      prompt: '   ',
    });
    expect(blankPromptRes.status).toBe(400);

    const unknownFieldRes = await postGenerate({
      prompt: 'Create sales report',
      unsupportedProperty: true,
    });
    expect(unknownFieldRes.status).toBe(400);
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
