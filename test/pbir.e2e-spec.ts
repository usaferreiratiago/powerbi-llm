import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { PbirModule } from '../src/pbir/pbir.module';
import { PbirSourceMode } from '../src/pbir/dto/pbir.dto';

describe('PBIR + TMDL to report-layout.json (e2e)', () => {
  let app: INestApplication;
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pbir-e2e-'));

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PbirModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('GET /pbir/health returns healthy status', async () => {
    const res = await request(app.getHttpServer()).get('/pbir/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.module).toBe('pbir');
  });

  it('POST /pbir/convert converts inline PBIR + TMDL into report-layout.json', async () => {
    const payload = {
      mode: PbirSourceMode.INLINE,
      reportId: 'sales-analytics-01',
      reportName: 'Sales Executive Report',
      inline: {
        definitionPbir: {
          version: '4.0',
          datasetReference: {
            byPath: { path: '../SalesModel.SemanticModel' },
          },
        },
        reportJson: {
          width: 1280,
          height: 720,
          themeCollection: {
            customTheme: { name: 'CorporateTheme' },
          },
        },
        pagesMetadata: {
          activePageName: 'PageOverview',
          pageOrder: ['PageOverview', 'PageDetails'],
        },
        pages: {
          PageOverview: {
            pageJson: {
              name: 'PageOverview',
              displayName: 'Executive Overview',
              ordinal: 0,
            },
            visuals: {
              vis_kpi_1: {
                name: 'vis_kpi_1',
                visualName: 'Total Revenue KPI',
                position: { x: 24, y: 24, z: 0, width: 320, height: 140 },
                visual: {
                  visualType: 'card',
                  query: {
                    Commands: [
                      {
                        SemanticQueryDataShapeCommand: {
                          Query: {
                            Select: [
                              {
                                Measure: {
                                  Expression: { SourceRef: { Entity: 'Sales' } },
                                  Property: 'Total Revenue',
                                },
                              },
                            ],
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
          PageDetails: {
            pageJson: {
              name: 'PageDetails',
              displayName: 'Regional Breakdown',
              ordinal: 1,
            },
            visuals: {},
          },
        },
        tmdlFiles: [
          {
            fileName: 'tables/Sales.tmdl',
            content: [
              'table Sales',
              '\tcolumn RevenueAmount',
              '\t\tdataType: double',
              '\t\tsourceColumn: revenue_amount',
              '\tcolumn RegionCode',
              '\t\tdataType: string',
              '\t\tsourceColumn: region_code',
              '\tmeasure \'Total Revenue\' = SUM(Sales[RevenueAmount])',
              '\t\tformatString: $#,0.00',
              '\tmeasure \'Unused Margin %\' = DIVIDE(SUM(Sales[RevenueAmount]) - 100, SUM(Sales[RevenueAmount]))',
            ].join('\n'),
          },
        ],
      },
    };

    const res = await request(app.getHttpServer())
      .post('/pbir/convert')
      .send(payload)
      .expect(200);

    expect(res.body.schemaVersion).toBe('1.0.0');
    expect(res.body.report.id).toBe('sales-analytics-01');
    expect(res.body.report.pageOrder).toEqual(['PageOverview', 'PageDetails']);
    expect(res.body.pages).toHaveLength(2);
    expect(res.body.pages[0].visuals).toHaveLength(1);
    expect(res.body.pages[0].visuals[0].bindings[0]).toMatchObject({
      entity: 'Sales',
      property: 'Total Revenue',
      fieldType: 'measure',
      resolvedInModel: true,
    });
    expect(res.body.semanticModel.totalMeasures).toBe(2);
    expect(res.body.governanceIndex.unreferencedMeasures).toContain('Sales.Unused Margin %');
  });

  it('POST /pbir/convert reads PBIR folder and sibling .SemanticModel TMDL from filesystem', async () => {
    const projectDir = path.join(tempRoot, 'SampleProject');
    const reportDir = path.join(projectDir, 'Sales.Report');
    const modelDir = path.join(projectDir, 'Sales.SemanticModel', 'definition', 'tables');
    const pageDir = path.join(reportDir, 'definition', 'pages', 'ReportSection1');
    const visualDir = path.join(pageDir, 'visuals', 'Visual1');

    await fs.mkdir(modelDir, { recursive: true });
    await fs.mkdir(visualDir, { recursive: true });

    await fs.writeFile(
      path.join(reportDir, 'definition.pbir'),
      JSON.stringify({ version: '4.0' }, null, 2),
      'utf8',
    );
    await fs.writeFile(
      path.join(reportDir, 'definition', 'report.json'),
      JSON.stringify({ width: 1280, height: 720 }, null, 2),
      'utf8',
    );
    await fs.writeFile(
      path.join(pageDir, 'page.json'),
      JSON.stringify({ name: 'ReportSection1', displayName: 'Main Page', ordinal: 0 }, null, 2),
      'utf8',
    );
    await fs.writeFile(
      path.join(visualDir, 'visual.json'),
      JSON.stringify(
        {
          name: 'Visual1',
          position: { x: 10, y: 10, z: 0, width: 400, height: 250 },
          visual: {
            visualType: 'barChart',
            query: {
              Category: {
                Column: {
                  Expression: { SourceRef: { Entity: 'Customers' } },
                  Property: 'Country',
                },
              },
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.writeFile(
      path.join(modelDir, 'Customers.tmdl'),
      ['table Customers', '\tcolumn Country', '\t\tdataType: string'].join('\n'),
      'utf8',
    );

    const res = await request(app.getHttpServer())
      .post('/pbir/convert')
      .send({
        mode: PbirSourceMode.FILESYSTEM,
        reportPath: reportDir,
      })
      .expect(200);

    expect(res.body.report.name).toBe('Sales.Report');
    expect(res.body.pages[0].displayName).toBe('Main Page');
    expect(res.body.pages[0].visuals[0].visualType).toBe('barChart');
    expect(res.body.pages[0].visuals[0].bindings[0].resolvedInModel).toBe(true);

    const layoutRes = await request(app.getHttpServer())
      .get('/pbir/layout')
      .query({ pageName: 'ReportSection1' })
      .expect(200);

    expect(layoutRes.body.available).toBe(true);
    expect(layoutRes.body.layout.pages).toHaveLength(1);
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
