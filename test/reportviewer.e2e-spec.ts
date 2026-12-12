import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from '@jest/globals';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { ReportViewerModule } from '../src/reportviewer/reportviewer.module';

const PRODUCT_REPORT_LAYOUT = {
  generatedAt: '2026-12-10T22:40:58.145Z',
  artifactType: 'report' as const,
  reportName: 'PRODUCT Report',
  organizationId: '01a22d81-58b8-73e8-a8dd-3c8512efd4e4',
  semanticModelId: null,
  aiUsed: false,
  summary:
    'Generated report layout "PRODUCT Report" with 1 page(s) and 4 visual container(s) from 1 TMDL table(s).',
  extractedMetadata: {
    tables: ['PRODUCT'],
    measures: [
      {
        name: '__superprova Hi ticket',
        table: 'PRODUCT',
        expression:
          'CALCULATE(SUMX(SCONTRINI, SCONTRINI[INCASSATO_VAL]))\nisHidden\nchangedProperty = IsHidden',
        description: null,
      },
    ],
    columns: [
      {
        name: 'ANNO_COD',
        table: 'PRODUCT',
        dataType: 'string',
        description: null,
      },
      {
        name: 'MESE_COD',
        table: 'PRODUCT',
        dataType: 'string',
        description: null,
      },
      {
        name: 'YEAR_CUST_TYPE_DES',
        table: 'PRODUCT',
        dataType: 'string',
        description: null,
      },
      {
        name: 'CLI_DWH_KEY',
        table: 'PRODUCT',
        dataType: 'double',
        description: null,
      },
      {
        name: 'TIER_YTD_COD',
        table: 'PRODUCT',
        dataType: 'string',
        description: null,
      },
      {
        name: 'Tier Label ',
        table: 'PRODUCT',
        dataType: 'string',
        description: null,
      },
    ],
  },
  definitionProperties: {
    $schema:
      'https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json',
    version: '2.0.0',
    reportName: 'PRODUCT Report',
    artifactType: 'report',
    semanticModel: {
      $schema:
        'https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json',
      semanticModelId: null,
      tablesReferenced: ['PRODUCT'],
      measuresReferenced: ['PRODUCT[__superprova Hi ticket]'],
      columnsReferenced: [
        'PRODUCT[ANNO_COD]',
        'PRODUCT[MESE_COD]',
        'PRODUCT[YEAR_CUST_TYPE_DES]',
        'PRODUCT[CLI_DWH_KEY]',
        'PRODUCT[TIER_YTD_COD]',
        'PRODUCT[Tier Label ]',
      ],
    },
    generatedByAi: false,
  },
  pagesMetadata: {
    $schema:
      'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.1.0/schema.json',
    pageOrder: ['ReportSection1'],
    activePageName: 'ReportSection1',
    defaultDisplayOption: 'FitToPage' as const,
  },
  pages: [
    {
      $schema:
        'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.1.0/schema.json',
      name: 'ReportSection1',
      displayName: 'Overview',
      width: 1280,
      height: 720,
      displayOption: 'FitToPage' as const,
      visualContainers: [
        {
          $schema:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.11.0/schema.json',
          name: 'visual_kpi_1',
          position: {
            x: 40,
            y: 32,
            z: 0,
            width: 1144,
            height: 150,
            tabOrder: 1,
          },
          visual: {
            visualType: 'card' as const,
            title: '__superprova Hi ticket',
            queryBindings: {
              measures: [
                {
                  table: 'PRODUCT',
                  field: '__superprova Hi ticket',
                  role: 'value' as const,
                },
              ],
              categories: [],
            },
          },
          howCreated: 'AI-TMDL-Layout-Generator',
        },
        {
          $schema:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.11.0/schema.json',
          name: 'visual_main_chart',
          position: {
            x: 40,
            y: 204,
            z: 1,
            width: 680,
            height: 270,
            tabOrder: 2,
          },
          visual: {
            visualType: 'clusteredColumnChart' as const,
            title: '__superprova Hi ticket by YEAR_CUST_TYPE_DES',
            queryBindings: {
              measures: [
                {
                  table: 'PRODUCT',
                  field: '__superprova Hi ticket',
                  role: 'value' as const,
                },
              ],
              categories: [
                {
                  table: 'PRODUCT',
                  field: 'YEAR_CUST_TYPE_DES',
                  role: 'axis' as const,
                },
              ],
            },
          },
          howCreated: 'AI-TMDL-Layout-Generator',
        },
        {
          $schema:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.11.0/schema.json',
          name: 'visual_breakdown_chart',
          position: {
            x: 736,
            y: 204,
            z: 2,
            width: 504,
            height: 270,
            tabOrder: 3,
          },
          visual: {
            visualType: 'clusteredBarChart' as const,
            title: '__superprova Hi ticket by TIER_YTD_COD',
            queryBindings: {
              measures: [
                {
                  table: 'PRODUCT',
                  field: '__superprova Hi ticket',
                  role: 'value' as const,
                },
              ],
              categories: [
                {
                  table: 'PRODUCT',
                  field: 'TIER_YTD_COD',
                  role: 'axis' as const,
                },
              ],
            },
          },
          howCreated: 'AI-TMDL-Layout-Generator',
        },
        {
          $schema:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.11.0/schema.json',
          name: 'visual_detail_table',
          position: {
            x: 40,
            y: 492,
            z: 3,
            width: 1200,
            height: 200,
            tabOrder: 4,
          },
          visual: {
            visualType: 'tableEx' as const,
            title: 'PRODUCT Breakdown',
            queryBindings: {
              measures: [
                {
                  table: 'PRODUCT',
                  field: '__superprova Hi ticket',
                  role: 'column' as const,
                },
              ],
              categories: [
                {
                  table: 'PRODUCT',
                  field: 'YEAR_CUST_TYPE_DES',
                  role: 'row' as const,
                },
                {
                  table: 'PRODUCT',
                  field: 'TIER_YTD_COD',
                  role: 'row' as const,
                },
                {
                  table: 'PRODUCT',
                  field: 'Tier Label ',
                  role: 'row' as const,
                },
              ],
            },
          },
          howCreated: 'AI-TMDL-Layout-Generator',
        },
      ],
    },
  ],
  bookmarks: [
    {
      $schema:
        'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/bookmark/2.1.0/schema.json',
      name: 'Bookmark_473ce74f',
      displayName: 'Report Default View',
      explorationState: {
        activeSection: 'ReportSection1',
        sections: {
          ReportSection1: {
            visualContainers: {
              visual_kpi_1: { singleVisual: { display: { mode: 'visible' as const } } },
              visual_main_chart: {
                singleVisual: { display: { mode: 'visible' as const } },
              },
              visual_breakdown_chart: {
                singleVisual: { display: { mode: 'visible' as const } },
              },
              visual_detail_table: {
                singleVisual: { display: { mode: 'visible' as const } },
              },
            },
          },
        },
      },
    },
  ],
};

describe('ReportViewerController (e2e)', () => {
  let app: INestApplication;
  const endpoint = '/api/v1/report-viewer/render';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ReportViewerModule],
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

  const postRender = (payload: Record<string, unknown>) =>
    request(app.getHttpServer()).post(endpoint).send(payload);

  it('renders product-report-layout.json with visual containers, normalized bounds, and semantic metadata', async () => {
    const response = await postRender({
      layout: PRODUCT_REPORT_LAYOUT,
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      reportName: 'PRODUCT Report',
      artifactType: 'report',
      organizationId: '01a22d81-58b8-73e8-a8dd-3c8512efd4e4',
      aiUsed: false,
      activePageName: 'ReportSection1',
      semanticBindings: {
        tables: ['PRODUCT'],
        measures: [
          {
            name: '__superprova Hi ticket',
            table: 'PRODUCT',
          },
        ],
      },
    });

    expect(response.body.semanticBindings.columns).toHaveLength(6);
    expect(response.body.activePage.visualCount).toBe(4);
    expect(response.body.activePage.visibleVisualCount).toBe(4);

    const kpiVisual = response.body.activePage.visuals.find(
      (v: { name: string }) => v.name === 'visual_kpi_1',
    );
    expect(kpiVisual).toBeDefined();
    expect(kpiVisual).toMatchObject({
      name: 'visual_kpi_1',
      title: '__superprova Hi ticket',
      visualType: 'card',
      visibility: 'visible',
      normalizedBounds: {
        leftPct: 3.13,
        topPct: 4.44,
        widthPct: 89.38,
        heightPct: 20.83,
      },
    });
  });

  it('applies bookmark visibility overrides when rendering a layout', async () => {
    const customBookmarkLayout = {
      ...PRODUCT_REPORT_LAYOUT,
      bookmarks: [
        {
          ...PRODUCT_REPORT_LAYOUT.bookmarks[0],
          name: 'Bookmark_Hide_Table',
          displayName: 'Hide Detail Table',
          explorationState: {
            activeSection: 'ReportSection1',
            sections: {
              ReportSection1: {
                visualContainers: {
                  visual_detail_table: {
                    singleVisual: { display: { mode: 'hidden' } },
                  },
                },
              },
            },
          },
        },
      ],
    };

    const response = await postRender({
      layout: customBookmarkLayout,
      bookmarkName: 'Bookmark_Hide_Table',
    });

    expect(response.status).toBe(200);
    expect(response.body.activeBookmarkName).toBe('Bookmark_Hide_Table');
    expect(response.body.activePage.visualCount).toBe(4);
    expect(response.body.activePage.visibleVisualCount).toBe(3);

    const hiddenTable = response.body.activePage.visuals.find(
      (v: { name: string }) => v.name === 'visual_detail_table',
    );
    expect(hiddenTable?.visibility).toBe('hidden');
  });

  it('rejects layouts with empty pages or invalid structures', async () => {
    const emptyPagesRes = await postRender({
      layout: {
        reportName: 'Empty Report',
        pages: [],
      },
    });
    expect(emptyPagesRes.status).toBe(400);

    const missingLayoutRes = await postRender({});
    expect(missingLayoutRes.status).toBe(400);
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
